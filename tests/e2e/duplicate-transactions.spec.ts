import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { parseResult } from '../../src/server/commands/result';
import { privateSession, clearFixtureMfa } from './local-auth';
type Client = Awaited<ReturnType<typeof privateSession>>;
const saved = z.object({ id: z.uuid() });
async function account(client: Client, name: string, type: 'BANK' | 'CASH' = 'BANK') {
  const result = parseResult(
    (
      await client.rpc('create_manual_account', {
        p_payload: { name, type, ownership: 'JOINT', ownerId: null },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Conta conjunta sintética para identidade de movimentos',
      })
    ).data,
    saved,
  );
  if (!result.ok) throw new Error('Conta sintética indisponível.');
  return result.data.id;
}
async function manual(
  client: Client,
  accountId: string,
  description: string,
  direction: 'IN' | 'OUT' = 'OUT',
) {
  const result = parseResult(
    (
      await client.rpc('record_manual_entry', {
        p_payload: {
          accountId,
          description,
          date: '2050-11-10',
          direction,
          cents: '10001',
          economicType: 'UNCLASSIFIED',
          payerId: null,
          operatorId: null,
          categoryId: null,
          obligationId: null,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Registro manual sintético originalmente sem pagador relatado',
      })
    ).data,
    saved,
  );
  if (!result.ok) throw new Error('Movimento sintético indisponível.');
  return result.data.id;
}
async function importCsv(
  page: Page,
  accountId: string,
  description: string,
  count = 1,
  options: { replay?: boolean; direction?: 'IN' | 'OUT'; lineEnding?: '\n' | '\r\n' } = {},
) {
  await page.goto('/app/importacoes/nova');
  const form = page
    .getByRole('form', { name: 'Preparar importação de extrato' })
    .filter({ visible: true });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  const lineEnding = options.lineEnding ?? '\n';
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'identidades-sinteticas.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      `Data;Descrição;Valor${lineEnding}${Array.from({ length: count }, () => `10/11/2050;${description};${options.direction === 'IN' ? '' : '-'}100,01`).join(lineEnding)}${lineEnding}`,
    ),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  if (options.replay) {
    await page.getByRole('link', { name: 'Ver resumo da importação', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
    ).toBeVisible();
    return new URL(page.url()).pathname.split('/').pop()!;
  }
  await page
    .getByLabel('Motivo da importação')
    .filter({ visible: true })
    .fill('Importação sintética para revisão de identidade');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
  return new URL(page.url()).pathname.split('/').pop()!;
}
async function classifyAndPay(page: Page, client: Client, id: string, type: 'BANK' | 'CASH') {
  await page.goto(`/app/lancamentos/${id}?periodo=2050-11`);
  await page
    .getByRole('combobox', { name: 'Tipo econômico da classificação', exact: true })
    .selectOption('EXPENSE');
  await page
    .getByRole('combobox', { name: 'Responsabilidade do componente 1', exact: true })
    .selectOption('HALF');
  await page
    .getByRole('textbox', { name: 'Motivo da classificação', exact: true })
    .fill('Classificar origem manual sintética sem inventar pagador');
  await page.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', {
      name: type === 'CASH' ? 'Confirmar pagamento em espécie' : 'Informar pagamento provisório',
      exact: true,
    }),
  ).toBeVisible();
  const contributions = page.getByRole('textbox', { name: /^Contribuição de / });
  await expect(contributions).toHaveCount(2);
  await expect(contributions.nth(0)).toHaveValue('0,00');
  await expect(contributions.nth(1)).toHaveValue('0,00');
  await contributions.nth(0).fill('100,01');
  await contributions.nth(1).fill('0,00');
  await page
    .getByRole('textbox', { name: 'Motivo do pagamento', exact: true })
    .fill('Contribuições próprias declaradas explicitamente na conta conjunta');
  await page.getByRole('button', { name: 'Revisar pagamento', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(
    type === 'CASH' ? 'Confirmado' : 'Provisório',
  );
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Detalhe do pagamento', exact: true }),
  ).toBeVisible();
  const payment = (
    await client.from('payments_read').select('id,status,version').eq('transaction_id', id).single()
  ).data!;
  expect(payment.status).toBe(type === 'CASH' ? 'CONFIRMED' : 'PROVISIONAL');
  expect(
    (await client.from('review_transactions_history_read').select('payer_id').eq('id', id).single())
      .data?.payer_id,
  ).toBeNull();
  const declared = await client
    .from('payment_contributions_read')
    .select('cents')
    .eq('payment_id', payment.id)
    .eq('payment_version', payment.version);
  expect(declared.data?.map((row) => row.cents).sort()).toEqual(['0', '10001']);
  return payment;
}
async function candidateFor(client: Client, accountId: string, firstId: string, secondId: string) {
  const result = await client
    .from('duplicate_candidates_read')
    .select('id,first_transaction_id,second_transaction_id,effective_state,state,version,merge_id')
    .eq('account_id', accountId);
  expect(result.error).toBeNull();
  const row = result.data?.find(
    (row) =>
      [row.first_transaction_id, row.second_transaction_id].includes(firstId) &&
      [row.first_transaction_id, row.second_transaction_id].includes(secondId),
  );
  if (!row) throw new Error('Coincidência sintética indisponível.');
  return row;
}
async function chooseCanonical(page: Page, id: string) {
  const ids = await page
    .getByRole('radio')
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).value));
  expect(ids).toContain(id);
  await page.getByRole('radio').nth(ids.indexOf(id)).check();
}
async function mergeReview(page: Page, canonicalId: string, reason: string) {
  await page
    .getByRole('combobox', { name: 'Decisão sobre os registros', exact: true })
    .selectOption('MERGE');
  await chooseCanonical(page, canonicalId);
  await page.getByRole('textbox', { name: 'Motivo da decisão', exact: true }).fill(reason);
  await page.getByRole('button', { name: 'Revisar decisão', exact: true }).click();
}

test('US-05-04 / CT-35: manual sem pagador recebe contribuições BANK explícitas e mantém pagamento ao mesclar extrato', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    description = `Compra manual extrato ${suffix}`;
  try {
    const accountId = await account(client, `Banco conjunto identidade ${suffix}`),
      manualId = await manual(client, accountId, description);
    const payment = await classifyAndPay(page, client, manualId, 'BANK');
    const batchId = await importCsv(page, accountId, description);
    const imported = (
      await client
        .from('import_rows_read')
        .select('origin_transaction_id')
        .eq('batch_id', batchId)
        .single()
    ).data!;
    const candidate = await candidateFor(
      client,
      accountId,
      manualId,
      imported.origin_transaction_id,
    );
    const query = `periodo=2050-11&conta=${accountId}&origem=CSV&perspectiva=b&duplicadosPagina=1`;
    await page.goto(`/app/lancamentos/duplicados/${candidate.id}?${query}`);
    await expect(
      page.getByRole('combobox', { name: 'Decisão sobre os registros', exact: true }),
    ).toHaveValue('');
    await mergeReview(
      page,
      imported.origin_transaction_id,
      'Conferir impedimento antes de escolher o grafo financeiro',
    );
    await expect(
      page
        .locator('main')
        .filter({ visible: true })
        .getByTestId('duplicate-effect')
        .getByRole('alert'),
    ).toContainText('Preserve a classificação manual');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await chooseCanonical(page, manualId);
    await page.getByRole('button', { name: 'Revisar decisão', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Identidades ativas: 2 → 1');
    await expect(page.getByRole('dialog')).toContainText('não confirma pagamento');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect(
      (
        await client
          .from('transactions_read')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
      ).count,
    ).toBe(2);
    await page.getByRole('button', { name: 'Revisar decisão', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/lancamentos/${manualId}\\?`));
    expect(
      (await client.from('transactions_read').select('id').eq('account_id', accountId)).data,
    ).toEqual([{ id: manualId }]);
    expect(
      (
        await client
          .from('payments_read')
          .select('id,status,version')
          .eq('transaction_id', manualId)
      ).data,
    ).toEqual([payment]);
    await page.getByText('Origens associadas a esta identidade (2)', { exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'Ver origem preservada', exact: true }),
    ).toHaveCount(2);
    await page.goto(`/app/lancamentos/${imported.origin_transaction_id}?${query}`);
    await expect(page).toHaveURL(
      new RegExp(`/app/lancamentos/${imported.origin_transaction_id}\\?`),
    );
    await expect(page.getByTestId('identity-history')).toContainText('somente leitura');
    await expect(
      page.getByRole('button', { name: 'Revisar classificação', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Revisar pagamento', exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole('link', { name: 'Criar regra deste lançamento', exact: true }),
    ).toHaveCount(0);
    await page.goto(`/app/importacoes/${batchId}?periodo=2050-11`);
    await expect(
      page.getByRole('link', { name: 'Ver origem física', exact: true }),
    ).toHaveAttribute('href', `/app/lancamentos/${imported.origin_transaction_id}?periodo=2050-11`);
    await expect(
      page.getByRole('link', { name: 'Ver identidade ativa', exact: true }),
    ).toHaveAttribute('href', `/app/lancamentos/${manualId}?periodo=2050-11`);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-04: CASH originalmente sem pagador confirma somente contribuições próprias declaradas', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8);
  try {
    const accountId = await account(client, `Espécie conjunta ${suffix}`, 'CASH'),
      id = await manual(client, accountId, `Espécie sem pagador ${suffix}`);
    await classifyAndPay(page, client, id, 'CASH');
    await expect(page.getByTestId('payment-summary')).toContainText('Confirmado');
    await page.getByRole('link', { name: 'Ver movimento de caixa', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Pagamento confirmado', exact: true }),
    ).toBeVisible();
    for (const label of await page.getByText('Pagador relatado', { exact: true }).all())
      await expect(label.locator('xpath=following-sibling::dd[1]')).toHaveText('Não informado');
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-04 / CT-15: compras iguais ficam distintas em replay e podem ser reavaliadas com mesclagem e reversão auditável', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    description = `https://untrusted.invalid/${suffix}/${'x'.repeat(425)}`,
    errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const accountId = await account(client, `Iguais distintas ${suffix}`),
      batch = await importCsv(page, accountId, description),
      secondBatch = await importCsv(page, accountId, description, 1, { lineEnding: '\r\n' });
    expect(secondBatch).not.toBe(batch);
    const rows = (
      await client
        .from('import_rows_read')
        .select('batch_id,origin_transaction_id')
        .in('batch_id', [batch, secondBatch])
    ).data!;
    expect(rows).toHaveLength(2);
    const first = rows.find((row) => row.batch_id === batch)!.origin_transaction_id,
      second = rows.find((row) => row.batch_id === secondBatch)!.origin_transaction_id,
      candidate = await candidateFor(client, accountId, first, second);
    expect(first).not.toBe(second);
    const query = `periodo=2050-11&conta=${accountId}&estado=OPEN&origem=CSV&perspectiva=b`;
    await page.goto(`/app/lancamentos/duplicados/${candidate.id}?${query}`);
    await page
      .getByRole('combobox', { name: 'Decisão sobre os registros', exact: true })
      .selectOption('DISTINCT');
    await page
      .getByRole('textbox', { name: 'Motivo da decisão', exact: true })
      .fill('Duas compras sintéticas iguais representam operações diferentes');
    await page.getByRole('button', { name: 'Revisar decisão', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Ambos os registros continuarão ativos');
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Possíveis duplicados', exact: true }),
    ).toBeVisible();
    expect((await candidateFor(client, accountId, first, second)).effective_state).toBe('DISTINCT');
    expect(
      (
        await client
          .from('transactions_read')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
      ).count,
    ).toBe(2);
    expect(await importCsv(page, accountId, description, 1, { replay: true })).toBe(batch);
    expect((await candidateFor(client, accountId, first, second)).effective_state).toBe('DISTINCT');
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/app/lancamentos/duplicados/${candidate.id}?${query}`);
    await expect(
      page.getByRole('combobox', { name: 'Decisão sobre os registros', exact: true }),
    ).toHaveValue('');
    await mergeReview(page, first, 'Reavaliar distinção anterior após conferência das origens');
    await expect(page.getByRole('dialog')).toContainText('substitui uma distinção anterior');
    await expect(
      page
        .getByRole('dialog')
        .getByRole('heading', { name: 'Confirmar decisão sobre duplicidade', exact: true }),
    ).toBeFocused();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/lancamentos/${first}\\?`));
    const merged = (
      await client
        .from('transaction_duplicate_merges_read')
        .select('id,version,state')
        .eq('candidate_id', candidate.id)
        .single()
    ).data!;
    expect(merged.state).toBe('ACTIVE');
    await page.goto(`/app/lancamentos/duplicados/${candidate.id}?${query}&mesclagem=${merged.id}`);
    await page
      .getByRole('textbox', { name: 'Motivo para desfazer a mesclagem', exact: true })
      .fill('Desfazer correspondência sintética preservando a decisão anterior');
    await page
      .getByRole('button', { name: 'Revisar desfazimento da mesclagem', exact: true })
      .focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toContainText('Identidades ativas: 1 → 2');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Revisar desfazimento da mesclagem', exact: true }),
    ).toBeFocused();
    await page
      .getByRole('button', { name: 'Revisar desfazimento da mesclagem', exact: true })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Possíveis duplicados', exact: true }),
    ).toBeVisible();
    expect(
      (
        await client
          .from('transaction_duplicate_merges_read')
          .select('state')
          .eq('id', merged.id)
          .single()
      ).data?.state,
    ).toBe('REVERSED');
    expect((await candidateFor(client, accountId, first, second)).effective_state).toBe('DISTINCT');
    const audit = (
      await client
        .from('audit_events')
        .select('id')
        .eq('action', 'transaction.merge_reverse')
        .eq('entity_id', merged.id)
        .single()
    ).data!;
    await page.goto(`/app/configuracoes/historico/${audit.id}`);
    await expect(page.getByTestId('duplicate-audit')).toContainText('Base aprovada anteriormente');
    await expect(page.getByTestId('duplicate-audit')).toContainText(
      'Dados atuais conferidos ao desfazer',
    );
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
    await expect(page.getByTestId('duplicate-audit')).toContainText('100,01');
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await page.reload();
    await expect(page.locator('main').filter({ visible: true })).not.toContainText('100,01');
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-04: evidência física A já associada a C oferece os canônicos efetivos C e B', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    description = `Identidade tripla ${suffix}`;
  try {
    const accountId = await account(client, `Três origens ${suffix}`),
      physicalA = await manual(client, accountId, description),
      batch = await importCsv(page, accountId, description, 2);
    const origins = (
      await client
        .from('import_rows_read')
        .select('origin_transaction_id')
        .eq('batch_id', batch)
        .order('ordinal')
    ).data!;
    const [canonicalC, physicalB] = origins.map((row) => row.origin_transaction_id),
      firstCandidate = await candidateFor(client, accountId, physicalA, canonicalC);
    await page.goto(
      `/app/lancamentos/duplicados/${firstCandidate.id}?periodo=2050-11&conta=${accountId}`,
    );
    await mergeReview(page, canonicalC, 'Associar origem manual ainda sem vínculos à identidade C');
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/lancamentos/${canonicalC}\\?`));
    const secondCandidate = await candidateFor(client, accountId, physicalA, physicalB);
    await page.goto(
      `/app/lancamentos/duplicados/${secondCandidate.id}?periodo=2050-11&conta=${accountId}`,
    );
    await page
      .getByRole('combobox', { name: 'Decisão sobre os registros', exact: true })
      .selectOption('MERGE');
    const radios = page.getByRole('radio');
    await expect(radios).toHaveCount(2);
    const options = await radios.evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLInputElement).value),
    );
    expect(options.sort()).toEqual([canonicalC, physicalB].sort());
    expect(options).not.toContain(physicalA);
    await chooseCanonical(page, canonicalC);
    await page
      .getByRole('textbox', { name: 'Motivo da decisão', exact: true })
      .fill('Associar B diretamente ao canônico efetivo C, preservando A');
    await page.getByRole('button', { name: 'Revisar decisão', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Identidade efetiva');
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/lancamentos/${canonicalC}\\?`));
    expect(
      (await client.from('transactions_read').select('id').eq('account_id', accountId)).data,
    ).toEqual([{ id: canonicalC }]);
    await page.getByText('Origens associadas a esta identidade (3)', { exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'Ver origem preservada', exact: true }),
    ).toHaveCount(3);
    for (const id of [physicalA, physicalB]) {
      await page.goto(`/app/lancamentos/${id}?periodo=2050-11`);
      await expect(
        page.getByRole('link', { name: 'Ver identidade ativa deste movimento', exact: true }),
      ).toHaveAttribute('href', `/app/lancamentos/${canonicalC}?periodo=2050-11`);
      await expect(
        page.getByRole('button', { name: 'Revisar classificação', exact: true }),
      ).toHaveCount(0);
    }
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-04: renda manual confirmada sem grafo exige preservar classificação, categoria e responsável ativos', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    description = `Renda manual preservada ${suffix}`;
  try {
    const accountId = await account(client, `Renda conjunta ${suffix}`),
      id = await manual(client, accountId, description, 'IN');
    const category = parseResult(
      (
        await client.rpc('create_category', {
          p_payload: { name: `Renda sintética ${suffix}`, kind: 'INCOME' },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Categoria sintética para preservar classificação manual',
        })
      ).data,
      saved,
    );
    if (!category.ok) throw new Error('Categoria sintética indisponível.');
    await page.goto(`/app/lancamentos/${id}?periodo=2050-11`);
    await page
      .getByRole('combobox', { name: 'Tipo econômico da classificação', exact: true })
      .selectOption('INCOME');
    await page
      .getByRole('combobox', { name: 'Categoria da classificação', exact: true })
      .selectOption(category.data.id);
    const operator = page.getByRole('combobox', {
      name: 'Responsável operacional da classificação',
      exact: true,
    });
    await operator.selectOption({ index: 1 });
    const operatorId = await operator.inputValue();
    await page
      .getByRole('textbox', { name: 'Motivo da classificação', exact: true })
      .fill('Confirmar classificação manual antes de associar evidência do extrato');
    await page.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await client
              .from('review_transactions_read')
              .select('review_state')
              .eq('id', id)
              .single()
          ).data?.review_state,
      )
      .toBe('CONFIRMED');
    const batch = await importCsv(page, accountId, description, 1, { direction: 'IN' }),
      imported = (
        await client
          .from('import_rows_read')
          .select('origin_transaction_id')
          .eq('batch_id', batch)
          .single()
      ).data!;
    const candidate = await candidateFor(client, accountId, id, imported.origin_transaction_id);
    await page.goto(
      `/app/lancamentos/duplicados/${candidate.id}?periodo=2050-11&conta=${accountId}`,
    );
    await mergeReview(
      page,
      imported.origin_transaction_id,
      'Conferir bloqueio de perda de classificação manual confirmada',
    );
    await expect(page.getByTestId('duplicate-effect').getByRole('alert')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await chooseCanonical(page, id);
    await page.getByRole('button', { name: 'Revisar decisão', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText(
      'Classificação ativa após mesclar: Renda · Classificação confirmada',
    );
    await expect(page.getByRole('dialog')).toContainText(
      `Categoria ativa: Renda sintética ${suffix}`,
    );
    await expect(page.getByRole('dialog')).toContainText('Responsável operacional ativo:');
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/lancamentos/${id}\\?`));
    expect(
      (
        await client
          .from('review_transactions_read')
          .select('economic_type,category_id,operational_member_id,review_state')
          .eq('id', id)
          .single()
      ).data,
    ).toEqual({
      economic_type: 'INCOME',
      category_id: category.data.id,
      operational_member_id: operatorId,
      review_state: 'CONFIRMED',
    });
  } finally {
    await clearFixtureMfa();
  }
});
