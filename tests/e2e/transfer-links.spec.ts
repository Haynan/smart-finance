import { test, expect, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { parseResult } from '../../src/server/commands/result';
import { privateSession, clearFixtureMfa } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const saved = z.object({ id: z.uuid() });
async function familyMembers(client: Client): Promise<[string, string]> {
  const membership = await client.from('my_membership').select('household_id').single();
  if (membership.error || !membership.data) throw new Error('Família sintética indisponível.');
  const members = await client
    .from('household_members')
    .select('id')
    .eq('household_id', membership.data.household_id)
    .eq('active', true)
    .order('member_order');
  const parsed = z
    .tuple([z.object({ id: z.uuid() }), z.object({ id: z.uuid() })])
    .safeParse(members.data);
  if (members.error || !parsed.success) throw new Error('Integrantes sintéticos indisponíveis.');
  return [parsed.data[0].id, parsed.data[1].id];
}
async function account(
  client: Client,
  name: string,
  type: 'BANK' | 'CASH' | 'CREDIT_CARD',
  ownerId: string | null,
) {
  const result = parseResult(
    (
      await client.rpc('create_manual_account', {
        p_payload: { name, type, ownership: ownerId ? 'INDIVIDUAL' : 'JOINT', ownerId },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Conta sintética para vínculos bilaterais',
      })
    ).data,
    saved,
  );
  if (!result.ok) throw new Error('Conta sintética indisponível.');
  return result.data.id;
}
async function movement(
  client: Client,
  accountId: string,
  description: string,
  direction: 'OUT' | 'IN',
  payerId: string | null,
) {
  if (direction === 'OUT' && !payerId) throw new Error('Escolha o pagador sintético da saída.');
  const result = parseResult(
    (
      await client.rpc('record_manual_entry', {
        p_payload: {
          accountId,
          description,
          date: '2049-11-30',
          direction,
          cents: '10001',
          economicType: 'UNCLASSIFIED',
          payerId: direction === 'OUT' ? payerId : null,
          operatorId: null,
          categoryId: null,
          obligationId: null,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Movimento sintético para vínculo bilateral',
      })
    ).data,
    saved,
  );
  if (!result.ok) throw new Error('Movimento sintético indisponível.');
  return result.data.id;
}
async function importCsv(page: Page, accountId: string, rows: string[]) {
  await page.goto('/app/importacoes/nova');
  const form = page
    .getByRole('form', { name: 'Preparar importação de extrato' })
    .filter({ visible: true });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'vinculos-sinteticos.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Data;Descrição;Valor\n${rows.join('\n')}\n`),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page
    .getByLabel('Motivo da importação')
    .filter({ visible: true })
    .fill('Importação sintética das duas pontas');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}
async function review(page: Page, reason: string) {
  await page.getByRole('textbox', { name: 'Motivo do vínculo', exact: true }).fill(reason);
  await page.getByRole('button', { name: 'Revisar vínculo', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Confirmar vínculo entre movimentos', exact: true }),
  ).toBeFocused();
  await expect(dialog).toContainText('não confirma quitação nem baixa o saldo entre integrantes');
  return dialog;
}
async function noPayment(client: Client, ids: string[]) {
  const payments = await client
    .from('payments_read')
    .select('id', { count: 'exact', head: true })
    .in('transaction_id', ids);
  expect(payments.error).toBeNull();
  expect(payments.count).toBe(0);
  const purchases = await client
    .from('transaction_obligation_links_read')
    .select('obligation_id', { count: 'exact', head: true })
    .in('transaction_id', ids);
  expect(purchases.error).toBeNull();
  expect(purchases.count).toBe(0);
}

test('US-05-03: uma ponta importada vira a mesma operação com contraparte de outro mês, busca paginada e reversão auditável', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const [a] = await familyMembers(client);
    const sourceAccount = await account(client, `Origem vínculo ${suffix}`, 'BANK', a),
      targetAccount = await account(client, `Destino conjunto ${suffix}`, 'BANK', null);
    const description = `Saída bilateral ${suffix}`;
    await importCsv(page, sourceAccount, [`30/11/2049;${description};-100,01`]);
    const source = (
      await client
        .from('review_transactions_read')
        .select('id,source,status')
        .eq('account_id', sourceAccount)
        .single()
    ).data!;
    expect(source.source).toBe('CSV');
    const query = `periodo=2049-11&conta=${sourceAccount}&origem=CSV&perspectiva=b`;
    await page.goto(`/app/lancamentos/${source.id}/vinculo?${query}`);
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
      await expect(
        page.getByRole('heading', { name: 'Original preservado', exact: true }),
      ).toBeHidden();
      const headline = page.getByRole('region', { name: description, exact: true });
      await expect(headline.getByText(/R\$\s100,01/)).toBeInViewport();
      await expect(
        headline.getByRole('list', { name: 'Situações independentes do movimento' }),
      ).toBeVisible();
      const original = page
        .locator('summary')
        .filter({ hasText: /^Conferir dados originais do lançamento$/ });
      await original.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText('Data recebida na origem', { exact: true })).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('heading', { name: 'Original preservado', exact: true }),
      ).toBeHidden();
      await page.evaluate(() => scrollTo(0, 0));
    }
    await expect(
      page.getByRole('combobox', { name: 'Finalidade da operação', exact: true }),
    ).toHaveValue('');
    await page
      .getByRole('combobox', { name: 'Finalidade da operação', exact: true })
      .selectOption('OWN_TRANSFER');
    await page
      .getByRole('checkbox', { name: 'Ainda não localizei a contraparte', exact: true })
      .check();
    const dialog = await review(page, 'Identificar ponta sintética ainda sem contraparte');
    await expect(dialog).toContainText('Contraparte pendente');
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do movimento', exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId('transfer-notice').filter({ visible: true })).toContainText(
      'Contraparte pendente',
    );
    const initial = (
      await client
        .from('transfer_links_read')
        .select('id,state,version,outgoing_transaction_id,incoming_transaction_id')
        .eq('outgoing_transaction_id', source.id)
        .single()
    ).data!;
    expect(initial).toMatchObject({
      state: 'PENDING_COUNTERPART',
      version: 1,
      incoming_transaction_id: null,
    });
    await noPayment(client, [source.id]);
    await importCsv(
      page,
      targetAccount,
      Array.from({ length: 52 }, (_, index) => `01/12/2049;Contraparte ${suffix} ${index};100,01`),
    );
    await page.goto(`/app/lancamentos/${source.id}/vinculo?${query}`);
    await expect(
      page.getByRole('combobox', { name: 'Finalidade da operação', exact: true }),
    ).toHaveValue('OWN_TRANSFER');
    await expect(
      page.getByRole('combobox', { name: 'Finalidade da operação', exact: true }),
    ).toBeDisabled();
    await page
      .getByRole('combobox', { name: 'Conta da contraparte', exact: true })
      .selectOption(targetAccount);
    await page
      .getByRole('textbox', { name: 'Buscar descrição da contraparte', exact: true })
      .fill(`Contraparte ${suffix}`);
    await page.getByRole('button', { name: 'Buscar contraparte', exact: true }).click();
    await expect(page.getByRole('radio')).toHaveCount(50);
    await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(page.getByLabel('Mês da contraparte (opcional)', { exact: true })).toHaveValue('');
    await page
      .getByRole('textbox', { name: 'Motivo do vínculo', exact: true })
      .fill('Completar a mesma operação com origem de outro mês');
    await page.getByRole('button', { name: 'Próxima página de contrapartes', exact: true }).click();
    await expect(page.getByRole('radio')).toHaveCount(2);
    await expect(page.getByRole('textbox', { name: 'Motivo do vínculo', exact: true })).toHaveValue(
      'Completar a mesma operação com origem de outro mês',
    );
    await page.getByRole('radio').first().check();
    const chosenDescription = (await page
      .getByRole('radio', { checked: true })
      .getAttribute('aria-label'))!.replace(/^Vincular /, '');
    const chosen = (
      await client
        .from('review_transactions_read')
        .select('id')
        .eq('account_id', targetAccount)
        .eq('description', chosenDescription)
        .single()
    ).data!;
    await page.getByRole('button', { name: 'Revisar vínculo', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Duas pontas vinculadas');
    await expect(page.getByRole('dialog')).toContainText('Titularidade: conjunta da família');
    await expect(page.getByRole('dialog')).toContainText('movimentação patrimonial da família');
    await expect(page.getByRole('dialog')).toContainText('30/11/2049');
    await expect(page.getByRole('dialog')).toContainText('01/12/2049');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect(
      (await client.from('transfer_links_read').select('version').eq('id', initial.id).single())
        .data?.version,
    ).toBe(1);
    await page.getByRole('button', { name: 'Revisar vínculo', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do movimento', exact: true }),
    ).toBeVisible();
    const linked = await client
      .from('transfer_links_read')
      .select('id,state,version,incoming_transaction_id')
      .eq('outgoing_transaction_id', source.id);
    expect(linked.data).toEqual([
      { id: initial.id, state: 'LINKED', version: 2, incoming_transaction_id: chosen.id },
    ]);
    await noPayment(client, [source.id, chosen.id]);
    await page.getByRole('link', { name: 'Voltar aos lançamentos', exact: true }).click();
    await expect(page).toHaveURL(/periodo=2049-11/);
    const moreFilters = page.locator('summary').filter({ hasText: /^Mais filtros/ });
    await expect(moreFilters).toBeVisible();
    await moreFilters.click();
    await expect(page.getByRole('combobox', { name: 'Origem', exact: true })).toHaveValue('CSV');
    await expect(page.getByRole('combobox', { name: 'Conta', exact: true })).toHaveValue(
      sourceAccount,
    );
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/app/lancamentos/${source.id}/vinculo?${query}`);
    await page
      .getByRole('textbox', { name: 'Motivo para desfazer o vínculo', exact: true })
      .fill('Reverter correspondência sintética escolhida');
    await page
      .getByRole('button', { name: 'Revisar desfazimento do vínculo', exact: true })
      .focus();
    await page.keyboard.press('Enter');
    await expect(
      page
        .getByRole('dialog')
        .getByRole('heading', { name: 'Confirmar desfazimento do vínculo', exact: true }),
    ).toBeFocused();
    await expect(page.getByRole('dialog')).toContainText('Vínculo desfeito');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Revisar desfazimento do vínculo', exact: true }),
    ).toBeFocused();
    await page
      .getByRole('button', { name: 'Revisar desfazimento do vínculo', exact: true })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do movimento', exact: true }),
    ).toBeVisible();
    expect(
      (
        await client
          .from('transfer_links_read')
          .select('state,version')
          .eq('id', initial.id)
          .single()
      ).data,
    ).toEqual({ state: 'REVERSED', version: 3 });
    await page.goto(`/app/lancamentos/${source.id}/vinculo?${query}&vinculo=${initial.id}`);
    await expect(page.getByTestId('transfer-summary')).toContainText('Vínculo desfeito');
    await page.getByText('Base aprovada do vínculo', { exact: true }).click();
    await expect(
      page
        .getByTestId('transfer-summary')
        .locator('details')
        .filter({ hasText: 'Base aprovada do vínculo' }),
    ).toContainText('100,01');
    await expect(
      page.getByRole('link', { name: 'Ver original da entrada', exact: true }),
    ).toBeVisible();
    const event = (
      await client
        .from('audit_events')
        .select('id')
        .eq('entity_id', initial.id)
        .eq('action', 'transfer.reverse')
        .single()
    ).data!;
    await page.goto(`/app/configuracoes/historico/${event.id}`);
    await expect(page.getByTestId('transfer-audit')).toContainText('Após o desfazimento');
    await expect(
      page.getByRole('link', { name: 'Ver operação preservada no histórico', exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.goto(`/app/lancamentos/${source.id}/vinculo?${query}&vinculo=${initial.id}`);
    await expect(page.getByTestId('transfer-summary')).toContainText('100,01');
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await page.reload();
    await expect(page.locator('main').filter({ visible: true })).not.toContainText('100,01');
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-03: fatura e acerto têm propósitos explícitos sem criar pagamento ou baixar saldo', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const [a, b] = await familyMembers(client);
    const bankA = await account(client, `Banco A ${suffix}`, 'BANK', a),
      bankB = await account(client, `Banco B ${suffix}`, 'BANK', b),
      card = await account(client, `Cartão B ${suffix}`, 'CREDIT_CARD', b);
    const outCard = await movement(client, bankA, `Débito fatura ${suffix}`, 'OUT', b),
      inCard = await movement(client, card, `Crédito fatura ${suffix}`, 'IN', null);
    const scripts = '**/_next/static/**/*.js';
    let releaseScripts!: () => void;
    const scriptsReady = new Promise<void>((resolve) => {
      releaseScripts = resolve;
    });
    const holdScript = async (route: Route) => {
      await scriptsReady;
      await route.continue();
    };
    await page.route(scripts, holdScript);
    try {
      await page.goto(`/app/lancamentos/${outCard}/vinculo?periodo=2049-11`, {
        waitUntil: 'commit',
      });
      await expect(page.getByRole('combobox', { name: 'Finalidade da operação' })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Buscar contraparte' })).toBeDisabled();
    } finally {
      releaseScripts();
      await page.waitForLoadState('load');
      await page.unroute(scripts, holdScript);
    }
    await page
      .getByRole('combobox', { name: 'Finalidade da operação', exact: true })
      .selectOption('CARD_PAYMENT');
    await page
      .getByRole('combobox', { name: 'Conta da contraparte', exact: true })
      .selectOption(card);
    await page.getByRole('button', { name: 'Buscar contraparte', exact: true }).click();
    await page
      .getByRole('radio', { name: `Vincular Crédito fatura ${suffix}`, exact: true })
      .check();
    const cardDialog = await review(
      page,
      'Identificar as duas faces da fatura sem confirmar quitação',
    );
    await expect(cardDialog).toContainText('a quitação e as alocações permanecem separadas');
    await cardDialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do movimento', exact: true }),
    ).toBeVisible();
    expect(
      (
        await client
          .from('transfer_links_read')
          .select('kind,state,incoming_transaction_id')
          .eq('outgoing_transaction_id', outCard)
          .single()
      ).data,
    ).toEqual({ kind: 'CARD_PAYMENT', state: 'LINKED', incoming_transaction_id: inCard });
    await noPayment(client, [outCard, inCard]);
    const outCouple = await movement(client, bankA, `Acerto informado ${suffix}`, 'OUT', b),
      inCouple = await movement(client, bankB, `Entrada acerto ${suffix}`, 'IN', null);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/app/lancamentos/${outCouple}/vinculo?periodo=2049-11`);
    await expect(
      page.getByRole('combobox', { name: 'Finalidade da operação', exact: true }),
    ).toHaveValue('');
    await page
      .getByRole('combobox', { name: 'Finalidade da operação', exact: true })
      .selectOption('COUPLE_SETTLEMENT');
    await expect(
      page.getByRole('combobox', { name: 'Quem financia o acerto', exact: true }),
    ).toHaveValue('');
    await expect(
      page.getByRole('combobox', { name: 'Quem recebe o acerto', exact: true }),
    ).toHaveValue('');
    await page
      .getByRole('combobox', { name: 'Quem financia o acerto', exact: true })
      .selectOption(b);
    await page.getByRole('combobox', { name: 'Quem recebe o acerto', exact: true }).selectOption(a);
    await page
      .getByRole('combobox', { name: 'Conta da contraparte', exact: true })
      .selectOption(bankB);
    await page.getByRole('button', { name: 'Buscar contraparte', exact: true }).click();
    await page
      .getByRole('radio', { name: `Vincular Entrada acerto ${suffix}`, exact: true })
      .check();
    const coupleDialog = await review(
      page,
      'Integrantes declarados explicitamente, distintos dos titulares das contas sintéticas',
    );
    await expect(coupleDialog).toContainText('titularidade das contas não substitui essa escolha');
    await expect(coupleDialog).toContainText('saldo entre integrantes permanece separado');
    await coupleDialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do movimento', exact: true }),
    ).toBeVisible();
    expect(
      (
        await client
          .from('transfer_links_read')
          .select('kind,state,incoming_transaction_id,from_member_id,to_member_id')
          .eq('outgoing_transaction_id', outCouple)
          .single()
      ).data,
    ).toEqual({
      kind: 'COUPLE_SETTLEMENT',
      state: 'LINKED',
      incoming_transaction_id: inCouple,
      from_member_id: b,
      to_member_id: a,
    });
    await noPayment(client, [outCouple, inCouple]);
    await page.goto(`/app/lancamentos/${outCouple}/vinculo?periodo=2049-11`);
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
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa();
  }
});
