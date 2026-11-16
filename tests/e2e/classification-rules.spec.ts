import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { parseResult } from '../../src/server/commands/result';
import { paymentPreviewSchema, reversalPreviewSchema } from '../../src/domain/money/payments';
import { privateSession, clearFixtureMfa } from './local-auth';
import { rulePayloadSchema } from '../../src/domain/classification-rules';
type Client = Awaited<ReturnType<typeof privateSession>>;
const created = z.object({ id: z.uuid() });
async function account(client: Client, suffix: string) {
  const member = (await client.from('my_membership').select('member_id').single()).data!;
  const result = parseResult(
    (
      await client.rpc('create_manual_account', {
        p_payload: {
          name: `Conta das regras ${suffix}`,
          type: 'BANK',
          ownership: 'INDIVIDUAL',
          ownerId: member.member_id,
        },
        p_key: crypto.randomUUID(),
        p_version: 0,
        p_reason: 'Conta sintética para regras locais',
      })
    ).data,
    created,
  );
  if (!result.ok) throw new Error('Conta sintética indisponível.');
  return result.data.id;
}
async function movement(
  client: Client,
  accountId: string,
  description: string,
  direction: 'IN' | 'OUT' = 'IN',
) {
  const payerId =
    direction === 'OUT'
      ? (await client.from('my_membership').select('member_id').single()).data?.member_id
      : null;
  if (direction === 'OUT' && !payerId) throw new Error('Pagador sintético indisponível.');
  const result = parseResult(
    (
      await client.rpc('record_manual_entry', {
        p_payload: {
          accountId,
          description,
          date: '2048-11-15',
          direction,
          cents: '10001',
          economicType: 'UNCLASSIFIED',
          payerId,
          operatorId: null,
          categoryId: null,
          obligationId: null,
        },
        p_key: crypto.randomUUID(),
        p_version: 0,
        p_reason: 'Lançamento sintético para regras locais',
      })
    ).data,
    created,
  );
  if (!result.ok) throw new Error('Movimento sintético indisponível.');
  return result.data.id;
}
async function createRule(
  page: Page,
  accountId: string,
  name: string,
  description: string,
  source?: string,
  automatic = false,
) {
  await page.goto(
    source
      ? `/app/configuracoes/regras/nova?periodo=2048-11&lancamento=${source}`
      : '/app/configuracoes/regras/nova?periodo=2048-11',
  );
  const main = page.locator('main').filter({ visible: true });
  await main.getByRole('textbox', { name: 'Nome da regra', exact: true }).fill(name);
  await main.getByRole('textbox', { name: 'Descrição contém', exact: true }).fill(description);
  await main.getByRole('textbox', { name: 'Prioridade', exact: true }).fill('10');
  await main.getByRole('combobox', { name: 'Conta da regra', exact: true }).selectOption(accountId);
  await main
    .getByRole('combobox', { name: 'Tipo econômico da regra', exact: true })
    .selectOption(automatic ? 'EXPENSE' : 'INCOME');
  await expect(
    main.getByRole('checkbox', {
      name: 'Classificar automaticamente novos registros',
      exact: true,
    }),
  ).not.toBeChecked();
  if (automatic) {
    await main
      .getByRole('combobox', { name: 'Responsabilidade da regra', exact: true })
      .selectOption('HALF');
    await main
      .getByRole('checkbox', { name: 'Classificar automaticamente novos registros', exact: true })
      .check();
  }
  await main
    .getByRole('textbox', { name: 'Motivo da regra', exact: true })
    .fill('Salvar regra sintética para novos registros');
  if (automatic) {
    await main.getByRole('button', { name: 'Revisar regra', exact: true }).click();
    await expect(main.getByRole('alert')).toContainText('Confirme competência');
    await main
      .getByRole('checkbox', {
        name: 'Confirmo competência pelo mês do movimento e vencimento pela data do movimento',
        exact: true,
      })
      .check();
  }
  await main.getByRole('button', { name: 'Revisar regra', exact: true }).click();
  await expect(
    page
      .getByRole('dialog')
      .getByRole('heading', { name: 'Confirmar regra de classificação', exact: true }),
  ).toBeFocused();
  await expect(page.getByRole('dialog')).toContainText('não altera lançamentos existentes');
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(main.getByRole('heading', { name: 'Detalhe da regra', exact: true })).toBeVisible();
  return new URL(page.url()).pathname.split('/').pop()!;
}

test('US-05-02: edição e ativação conservam rascunho e CAS após outra sessão e refresh RSC', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8);
  try {
    const accountId = await account(client, suffix);
    const ruleId = await createRule(
      page,
      accountId,
      `Concorrência ${suffix}`,
      `critério ${suffix}`,
    );
    const editPath = `/app/configuracoes/regras/${ruleId}/editar`,
      detailPath = `/app/configuracoes/regras/${ruleId}`;
    const main = page.locator('main').filter({ visible: true });
    const read = async () => {
      const result = await client
        .from('classification_rules_read')
        .select('*')
        .eq('id', ruleId)
        .single();
      if (result.error || !result.data || typeof result.data.version !== 'number')
        throw new Error('Regra sintética indisponível.');
      return result.data;
    };
    const externalEdit = async (name: string) => {
      const row = await read();
      const payload = rulePayloadSchema.parse({
        name,
        priority: row.priority,
        mode: row.mode,
        criteria: row.criteria,
        classification: row.classification,
        dateBasisConfirmed: row.date_basis_confirmed,
      });
      const saved = await client.rpc('save_classification_rule', {
        p_id: ruleId,
        p_version: row.version!,
        p_payload: payload,
        p_key: crypto.randomUUID(),
        p_reason: 'Outra sessão sintética alterou a regra',
      });
      const result = parseResult(saved.data, created);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Alteração sintética indisponível.');
      return result.version;
    };
    const rsc = async (path: string, action: () => Promise<unknown>) => {
      const response = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          response.request().headers()['rsc'] === '1' &&
          new URL(response.url()).pathname === path,
      );
      await action();
      await (await response).finished();
      await expect(page.getByText('Atualizando visualização…', { exact: true })).toHaveCount(0);
    };
    await page.goto(`${editPath}?periodo=2048-11`);
    const draftName = `Rascunho preservado ${suffix}`,
      draftCriteria = `critério preservado ${suffix}`,
      draftReason = 'Motivo da edição preservado no refresh';
    await main.getByLabel('Nome da regra', { exact: true }).fill(draftName);
    await main.getByLabel('Descrição contém', { exact: true }).fill(draftCriteria);
    await main.getByLabel('Motivo da regra', { exact: true }).fill(draftReason);
    expect(await externalEdit(`Alteração externa ${suffix}`)).toBe(2);
    await rsc(editPath, async () => {
      await page.getByLabel('Período', { exact: true }).fill('12/2048');
      await page.getByLabel('Período', { exact: true }).press('Tab');
    });
    await expect(main.getByLabel('Nome da regra', { exact: true })).toHaveValue(draftName);
    await expect(main.getByLabel('Descrição contém', { exact: true })).toHaveValue(draftCriteria);
    await expect(main.getByLabel('Motivo da regra', { exact: true })).toHaveValue(draftReason);
    await main.getByRole('button', { name: 'Revisar regra', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText(draftName);
    expect(await externalEdit(`Alteração durante prévia ${suffix}`)).toBe(3);
    await rsc(editPath, () =>
      page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click(),
    );
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('atualize');
    expect((await read()).version).toBe(3);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(main.getByLabel('Nome da regra', { exact: true })).toHaveValue(draftName);
    await expect(main.getByLabel('Motivo da regra', { exact: true })).toHaveValue(draftReason);
    await main
      .getByRole('button', { name: 'Recarregar base sem perder edição', exact: true })
      .click();
    await expect(main.getByLabel('Nome da regra', { exact: true })).toBeFocused();
    await main.getByRole('button', { name: 'Revisar regra', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      main.getByRole('heading', { name: 'Detalhe da regra', exact: true }),
    ).toBeVisible();
    const edited = await read();
    expect(edited).toMatchObject({
      name: draftName,
      version: 4,
      criteria: { description: draftCriteria },
    });
    const reason = main.getByLabel('Motivo da ativação ou pausa', { exact: true });
    await reason.fill('Pausa preservada no refresh');
    const paused = parseResult(
      (
        await client.rpc('set_classification_rule_active', {
          p_id: ruleId,
          p_active: false,
          p_version: 4,
          p_key: crypto.randomUUID(),
          p_reason: 'Pausa de outra sessão sintética',
        })
      ).data,
      created,
    );
    expect(paused).toMatchObject({ ok: true, version: 5 });
    await rsc(detailPath, () => page.getByLabel('Perspectiva', { exact: true }).selectOption('a'));
    await expect(reason).toHaveValue('Pausa preservada no refresh');
    await rsc(detailPath, () =>
      main.getByRole('button', { name: 'Desligar regra', exact: true }).click(),
    );
    await expect(main.getByRole('alert')).toContainText('Atualize a regra');
    expect(await read()).toMatchObject({ active: false, version: 5 });
    await expect(reason).toHaveValue('Pausa preservada no refresh');
    await main
      .getByRole('button', { name: 'Recarregar base sem perder edição', exact: true })
      .click();
    await expect(reason).toBeFocused();
    await expect(main.getByRole('button', { name: 'Ativar regra', exact: true })).toBeVisible();
    await reason.fill('Reativar após conferir a base atual');
    await rsc(detailPath, () =>
      main.getByRole('button', { name: 'Ativar regra', exact: true }).click(),
    );
    await expect(main.getByRole('status').filter({ hasText: 'Regra ativada' })).toBeVisible();
    await expect(reason).toHaveValue('');
    expect(await read()).toMatchObject({ active: true, version: 6 });
    await reason.fill('Desligar novamente com a versão confirmada');
    await rsc(detailPath, () =>
      main.getByRole('button', { name: 'Desligar regra', exact: true }).click(),
    );
    await expect(main.getByRole('status').filter({ hasText: 'Regra desligada' })).toBeVisible();
    await expect(reason).toHaveValue('');
    expect(await read()).toMatchObject({ active: false, version: 7 });
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-02: sugestão, aplicação explícita, empate e prioridade preservam histórico confirmado', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    prefix = `Entrada regra ${suffix}`;
  try {
    const accountId = await account(client, suffix),
      oldId = await movement(client, accountId, `${prefix} anterior`);
    const ruleId = await createRule(page, accountId, `Regra A ${suffix}`, prefix);
    expect(
      (
        await client
          .from('current_classification_rule_applications_read')
          .select('id', { count: 'exact', head: true })
          .eq('transaction_id', oldId)
      ).count,
    ).toBe(0);
    const suggestedId = await movement(client, accountId, `${prefix} sugerida`);
    const suggested = (
      await client
        .from('current_classification_rule_applications_read')
        .select('state,reason_code')
        .eq('transaction_id', suggestedId)
        .single()
    ).data!;
    expect(suggested).toMatchObject({ state: 'SUGGESTED', reason_code: 'SUGGESTION' });
    await page.goto(`/app/lancamentos/${suggestedId}?periodo=2048-11`);
    await expect(page.getByTestId('rule-application')).toContainText(
      `Regra A ${suffix} · versão 1`,
    );
    await expect(page.getByTestId('rule-application')).toContainText(
      'Sugestão aguardando sua revisão',
    );
    await page.goto(`/app/configuracoes/regras/${ruleId}?periodo=2048-11`);
    await page
      .getByRole('link', { name: 'Aplicar explicitamente a lançamentos existentes', exact: true })
      .click();
    const main = page.locator('main').filter({ visible: true });
    await main.getByText(/^Mais filtros/).click();
    await main.getByRole('combobox', { name: 'Conta', exact: true }).selectOption(accountId);
    await main.getByRole('button', { name: 'Aplicar filtros', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`regra=${ruleId}`));
    const oldDescription = `${prefix} anterior`;
    await main.getByRole('checkbox', { name: `Selecionar ${oldDescription}`, exact: true }).check();
    await main
      .getByRole('textbox', { name: 'Motivo da aplicação da regra', exact: true })
      .fill('Aplicar explicitamente somente o movimento anterior');
    await main.getByRole('button', { name: 'Revisar aplicação da regra', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText(oldDescription);
    await expect(page.getByRole('dialog')).toContainText('1 registros');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(
      main.getByRole('textbox', { name: 'Motivo da aplicação da regra', exact: true }),
    ).toHaveValue('Aplicar explicitamente somente o movimento anterior');
    await main.getByRole('button', { name: 'Revisar aplicação da regra', exact: true }).click();
    const refresh = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.request().headers()['rsc'] === '1' &&
        new URL(response.url()).pathname === '/app/lancamentos',
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await (await refresh).finished();
    await expect(
      main.getByText('Regra aplicada aos selecionados. Nenhum pagamento foi confirmado.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await client
              .from('review_transactions_read')
              .select('review_state')
              .eq('id', oldId)
              .single()
          ).data?.review_state,
      )
      .toBe('CONFIRMED');
    expect(
      (
        await client
          .from('review_transactions_read')
          .select('review_state')
          .eq('id', suggestedId)
          .single()
      ).data?.review_state,
    ).toBe('UNREVIEWED');
    const secondRuleId = await createRule(page, accountId, `Regra B ${suffix}`, prefix);
    const tieId = await movement(client, accountId, `${prefix} empate`);
    await page.goto(`/app/lancamentos/${tieId}?periodo=2048-11`);
    await expect(page.getByRole('alert').filter({ hasText: 'Empate entre regras' })).toBeVisible();
    await expect(page.getByTestId('rule-application')).toContainText(`Regra A ${suffix}`);
    await expect(page.getByTestId('rule-application')).toContainText(`Regra B ${suffix}`);
    expect(
      (
        await client
          .from('review_transactions_read')
          .select('review_state')
          .eq('id', tieId)
          .single()
      ).data?.review_state,
    ).toBe('UNREVIEWED');
    await page.goto(`/app/configuracoes/regras/${secondRuleId}/editar?periodo=2048-11`);
    await main.getByRole('textbox', { name: 'Prioridade', exact: true }).fill('20');
    await main
      .getByRole('textbox', { name: 'Motivo da regra', exact: true })
      .fill('Prioridade explícita da regra sintética B');
    await main.getByRole('button', { name: 'Revisar regra', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      main.getByRole('heading', { name: 'Detalhe da regra', exact: true }),
    ).toBeVisible();
    const winnerId = await movement(client, accountId, `${prefix} prioridade`);
    expect(
      (
        await client
          .from('current_classification_rule_applications_read')
          .select('rule_id,rule_version')
          .eq('transaction_id', winnerId)
          .single()
      ).data,
    ).toMatchObject({ rule_id: secondRuleId, rule_version: 2 });
    expect(
      (
        await client
          .from('current_classification_rule_applications_read')
          .select('reason_code')
          .eq('transaction_id', tieId)
          .single()
      ).data?.reason_code,
    ).toBe('TIE');
    expect(
      (
        await client
          .from('review_transactions_read')
          .select('review_state')
          .eq('id', oldId)
          .single()
      ).data?.review_state,
    ).toBe('CONFIRMED');
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-02: AUTO opt-in, desfazer auditável e desligar preservam origem e compra histórica', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    prefix = `Consumo regra ${suffix}`;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const accountId = await account(client, suffix),
      oldId = await movement(client, accountId, `${prefix} anterior`, 'OUT');
    const ruleId = await createRule(page, accountId, `Automática ${suffix}`, prefix, oldId, true);
    expect(
      (
        await client
          .from('review_transactions_read')
          .select('review_state')
          .eq('id', oldId)
          .single()
      ).data?.review_state,
    ).toBe('UNREVIEWED');
    const transactionId = await movement(client, accountId, `${prefix} novo`, 'OUT');
    const application = (
      await client
        .from('current_classification_rule_applications_read')
        .select('id,state,generated_obligation_id,rule_version')
        .eq('transaction_id', transactionId)
        .single()
    ).data!;
    expect(application).toMatchObject({ state: 'APPLIED', rule_version: 1 });
    expect(application.generated_obligation_id).toBeTruthy();
    expect(
      (
        await client
          .from('payments_read')
          .select('id', { count: 'exact', head: true })
          .eq('transaction_id', transactionId)
      ).count,
    ).toBe(0);
    const paymentPayload = {
      transactionId,
      date: '2048-11-15',
      confirmed: false,
      contributions: ['10001', '0'],
    };
    const paymentPreview = parseResult(
      (await client.rpc('preview_payment', { p_payload: paymentPayload })).data,
      paymentPreviewSchema,
    );
    if (!paymentPreview.ok) throw new Error('Prévia de pagamento sintético indisponível.');
    const payment = parseResult(
      (
        await client.rpc('record_payment', {
          p_payload: paymentPayload,
          p_preview: paymentPreview.data,
          p_version: paymentPreview.data.paymentVersion,
          p_key: crypto.randomUUID(),
          p_reason: 'Relato sintético para preservar memória revertida',
        })
      ).data,
      created,
    );
    if (!payment.ok) throw new Error('Pagamento sintético indisponível.');
    const paymentState = (
      await client.from('payments_read').select('version').eq('id', payment.data.id).single()
    ).data!;
    const reversal = parseResult(
      (
        await client.rpc('preview_payment_reversal', {
          p_id: payment.data.id,
          p_date: '2048-11-15',
          p_version: paymentState.version,
        })
      ).data,
      reversalPreviewSchema,
    );
    if (!reversal.ok) throw new Error('Prévia de reversão sintética indisponível.');
    expect(
      (
        await client.rpc('reverse_payment', {
          p_id: payment.data.id,
          p_date: '2048-11-15',
          p_version: paymentState.version,
          p_preview: reversal.data,
          p_key: crypto.randomUUID(),
          p_reason: 'Reverter relato sintético antes de desfazer regra',
        })
      ).data,
    ).toMatchObject({ ok: true });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/app/lancamentos/${transactionId}?periodo=2048-11`);
    await expect(page.getByTestId('rule-application')).toContainText(
      `Automática ${suffix} · versão 1`,
    );
    await page
      .getByRole('textbox', { name: 'Motivo para desfazer a regra', exact: true })
      .fill('Desfazer aplicação sintética sem apagar evidência');
    await page.getByRole('button', { name: 'Revisar desfazimento da regra', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(
      page
        .getByRole('dialog')
        .getByRole('heading', { name: 'Confirmar desfazimento da regra', exact: true }),
    ).toBeFocused();
    await expect(page.getByRole('dialog')).toContainText('ficará inativa');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Revisar desfazimento da regra', exact: true }),
    ).toBeFocused();
    expect(
      (
        await client
          .from('current_classification_rule_applications_read')
          .select('state')
          .eq('transaction_id', transactionId)
          .single()
      ).data?.state,
    ).toBe('APPLIED');
    await page.getByRole('button', { name: 'Revisar desfazimento da regra', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByTestId('rule-application')).toContainText('Aplicação da regra desfeita');
    const history = (
      await client
        .from('obligations_history_read')
        .select('cancelled,total')
        .eq('id', application.generated_obligation_id)
        .single()
    ).data!;
    expect(history).toMatchObject({ cancelled: true, total: '10001' });
    expect(
      (
        await client
          .from('obligations_read')
          .select('id', { count: 'exact', head: true })
          .eq('id', application.generated_obligation_id)
      ).count,
    ).toBe(0);
    await page
      .getByRole('link', { name: 'Ver compra preservada no histórico', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe da compra', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Compra inativa' })).toBeVisible();
    await expect(page.getByTestId('purchase-summary')).toContainText('100,01');
    await expect(
      page.getByRole('link', { name: 'Registrar movimento desta compra', exact: true }),
    ).toHaveCount(0);
    const event = (
      await client
        .from('audit_events')
        .select('id')
        .eq('action', 'classification_rule.undo')
        .eq('entity_id', transactionId)
        .single()
    ).data!;
    await page.goto(`/app/acerto/pagamentos/${payment.data.id}?periodo=2048-11`);
    await expect(
      page.getByRole('heading', { name: 'Detalhe do pagamento', exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId('payment-summary')).toContainText('Revertido');
    await expect(
      page.getByRole('status').filter({ hasText: 'conserva a memória de uma compra' }),
    ).toBeVisible();
    await page.goto(`/app/configuracoes/historico/${event.id}`);
    await expect(page.getByTestId('rule-audit')).toContainText(
      'Classificação desfeita com histórico preservado',
    );
    await expect(
      page.getByRole('link', { name: 'Ver compra preservada no histórico', exact: true }),
    ).toBeVisible();
    await page.goto(`/app/configuracoes/regras/${ruleId}?periodo=2048-11`);
    await page
      .getByRole('textbox', { name: 'Motivo da ativação ou pausa', exact: true })
      .fill('Desligar automação sintética');
    await page.getByRole('button', { name: 'Desligar regra', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Ativar regra', exact: true })).toBeVisible();
    const pausedId = await movement(client, accountId, `${prefix} após pausa`, 'OUT');
    expect(
      (
        await client
          .from('review_transactions_read')
          .select('review_state')
          .eq('id', pausedId)
          .single()
      ).data?.review_state,
    ).toBe('UNREVIEWED');
    expect(
      (
        await client
          .from('current_classification_rule_applications_read')
          .select('id', { count: 'exact', head: true })
          .eq('transaction_id', pausedId)
      ).count,
    ).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    await page.goto(`/app/acerto/pagamentos/${payment.data.id}?periodo=2048-11`);
    await expect(page.getByTestId('payment-summary')).toContainText('100,01');
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await page.reload();
    await expect(page.locator('main').filter({ visible: true })).not.toContainText('100,01');
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa();
  }
});
