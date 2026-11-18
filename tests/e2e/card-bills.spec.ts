import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { privateSession, clearFixtureMfa } from './local-auth';
import { assertLocalDatabase } from '../../scripts/local-database.mjs';
import { parseResult } from '../../src/server/commands/result';
import {
  cardBillPreviewSchema,
  cardBillPayloadSchema,
  type CardBillPayload,
} from '../../src/domain/card-bills';
import {
  normalizeBill,
  normalizeTransaction,
  normalizeAccount,
} from '../../src/domain/provider-data';

type Client = Awaited<ReturnType<typeof privateSession>>;
const savedSchema = z.object({ id: z.uuid() });
function created(value: unknown) {
  const result = parseResult(value, savedSchema);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return result.data.id;
}
async function card(client: Client, name: string) {
  const member = (await client.from('my_membership').select('member_id').single()).data!;
  return created(
    (
      await client.rpc('create_manual_account', {
        p_payload: {
          name,
          type: 'CREDIT_CARD',
          ownership: 'INDIVIDUAL',
          ownerId: member.member_id,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Cartão sintético para conferência de faturas',
      })
    ).data,
  );
}
async function save(client: Client, payload: CardBillPayload, version: number) {
  const preview = parseResult(
    (await client.rpc('preview_card_bill', { p_payload: payload })).data,
    cardBillPreviewSchema,
  );
  if (!preview.ok) throw new Error(preview.message);
  return created(
    (
      await client.rpc('save_card_bill', {
        p_payload: payload,
        p_preview: preview.data,
        p_version: version,
        p_key: crypto.randomUUID(),
        p_reason: 'Conferência sintética para exercício da interface',
      })
    ).data,
  );
}
async function review(page: Page) {
  await page.getByRole('button', { name: 'Revisar fatura', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}
async function confirm(page: Page) {
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('Fatura registrada.', { exact: true })).toBeVisible();
  await expect(page.getByText('Fatura registrada.', { exact: true })).toBeFocused();
}
async function rscPerspective(
  page: Page,
  perspective: string,
  select: () => Promise<unknown> = () =>
    page.getByLabel('Perspectiva', { exact: true }).selectOption(perspective),
) {
  return test.step(`GET RSC com perspectiva ${perspective}`, async () => {
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === 'GET' &&
        r.request().headers()['rsc'] === '1' &&
        r.url().includes(`perspectiva=${perspective}`),
    );
    await select();
    const result = await response;
    expect(result.ok()).toBe(true);
    await result.finished();
    await expect(page).toHaveURL(new RegExp(`perspectiva=${perspective}`));
    await expect(page.getByText('Atualizando visualização…', { exact: true })).not.toBeVisible();
  });
}
async function counts(client: Client) {
  const [payments, postings] = await Promise.all([
    client.from('payments_read').select('id', { count: 'exact', head: true }),
    client.from('settlement_postings_read').select('id', { count: 'exact', head: true }),
  ]);
  expect(payments.error).toBeNull();
  expect(postings.error).toBeNull();
  return [payments.count, postings.count];
}

test('US-06-01: contas → composição incompleta, ajuste assinado, conflito/CAS e recibo após GET RSC real', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8),
    name = `Cartão fatura ${suffix}`;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const accountId = await card(client, name),
      before = await counts(client);
    const transactionId = created(
      (
        await client.rpc('record_manual_entry', {
          p_payload: {
            accountId,
            description: `Compra fatura ${suffix}`,
            date: '2058-03-15',
            direction: 'OUT',
            cents: '8000',
            economicType: 'UNCLASSIFIED',
            payerId: null,
            operatorId: null,
            categoryId: null,
            obligationId: null,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Compra sintética sem pagamento inferido',
        })
      ).data,
    );
    await page.goto('/app/contas?periodo=2058-03');
    await page.getByRole('link', { name: 'Faturas dos cartões', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Faturas dos cartões', exact: true }),
    ).toBeVisible();
    await page.getByRole('combobox', { name: 'Cartão', exact: true }).selectOption(accountId);
    await page.getByRole('button', { name: 'Mostrar faturas do cartão' }).click();
    await page.getByRole('link', { name: 'Nova fatura manual' }).click();
    await page.getByLabel('Total declarado', { exact: true }).fill('100,00');
    await page.getByLabel('Vencimento', { exact: true }).fill('10/04/2058');
    await page
      .getByRole('checkbox', { name: `Selecionar Compra fatura ${suffix}`, exact: true })
      .check();
    await page.getByLabel('Motivo da conferência').fill('Conferir compra sem assumir quitação');
    let dialog = await review(page);
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar composição da fatura' }),
    ).toBeFocused();
    await expect(dialog).toContainText('Diferença não explicada');
    await expect(dialog).toContainText(/R\$\s20,00/);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Revisar fatura', exact: true })).toBeFocused();
    dialog = await review(page);
    await confirm(page);
    await rscPerspective(page, 'b');
    await expect(page).toHaveURL(/\/faturas\/nova\?/);
    await expect(page.getByText('Fatura registrada.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Ver fatura registrada' }).click();
    await expect(page).toHaveURL(/\/faturas\/[0-9a-f-]{36}\?/);
    const billId = new URL(page.url()).pathname.split('/').pop()!;
    await page.getByLabel('Total declarado', { exact: true }).fill('120,00');
    await page
      .getByLabel('Motivo da conferência')
      .fill('Editar mantendo base anterior até revisão explícita');
    const concurrent = cardBillPayloadSchema.parse({
      id: billId,
      accountId,
      importedBillId: null,
      closingDate: null,
      dueDate: '2058-04-10',
      totalCents: '13000',
      addItems: [],
      removeItemIds: [],
    });
    await save(client, concurrent, 1);
    await rscPerspective(page, 'a');
    await expect(page.getByLabel('Total declarado', { exact: true })).toHaveValue('120,00');
    dialog = await review(page);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await page.getByRole('button', { name: 'Revisar com dados atuais' }).click();
    await expect(page.getByLabel('Total declarado', { exact: true })).toHaveValue('120,00');
    await page.locator('summary').filter({ hasText: 'Ajustes e encargos' }).click();
    await page.getByRole('button', { name: 'Adicionar ajuste manual' }).click();
    await page.getByLabel('Descrição do ajuste 1').fill('Crédito conferido');
    await page.getByLabel('Valor do ajuste 1').fill('-2,00');
    dialog = await review(page);
    await expect(dialog).toContainText(/-R\$\s2,00/);
    await confirm(page);
    await rscPerspective(page, 'b');
    await expect(page.getByText('Fatura registrada.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar valores' }).click();
    await expect(page.getByText('Fatura registrada.', { exact: true })).not.toBeVisible();
    await page.getByRole('button', { name: 'Mostrar valores' }).click();
    await expect(page.getByText('Fatura registrada.', { exact: true })).toBeVisible();
    const actual = (await client.from('card_bills_read').select('*').eq('id', billId).single())
      .data!;
    expect(actual).toMatchObject({
      version: 3,
      total_cents: '12000',
      known_items_cents: '7800',
      unexplained_cents: '4200',
      item_count: 2,
      coverage_state: 'INCOMPLETE',
    });
    expect(
      (
        await client
          .from('review_transactions_read')
          .select('cents,economic_type')
          .eq('id', transactionId)
          .single()
      ).data,
    ).toMatchObject({ cents: '8000', economic_type: 'UNCLASSIFIED' });
    expect(await counts(client)).toEqual(before);
    await page.getByRole('button', { name: 'Editar novamente' }).click();
    await page.getByLabel('Total declarado', { exact: true }).fill('119,00');
    await review(page);
    await confirm(page);
    expect(
      (
        await client
          .from('card_bills_read')
          .select('version,item_count,known_items_cents,total_cents')
          .eq('id', billId)
          .single()
      ).data,
    ).toMatchObject({ version: 4, item_count: 2, known_items_cents: '7800', total_cents: '11900' });
    await expect(
      page.getByText('Atualizando dados para revisão…', { exact: true }),
    ).not.toBeVisible();
    await page.screenshot({
      path: join(tmpdir(), 'smart-finance-us0601-ui-desktop.png'),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-06-01: fonte incompleta real, FX explícito, sem encargos automáticos e mobile privado', async ({
  page,
  context,
}) => {
  const client = await privateSession(context),
    suffix = crypto.randomUUID().slice(0, 8);
  try {
    assertLocalDatabase(process.env);
    const accountId = await card(client, `Cartão incompleto ${suffix}`),
      before = await counts(client);
    const member = (await client.from('my_membership').select('member_id,household_id').single())
      .data!;
    const connection = crypto.randomUUID(),
      alias = crypto.randomUUID(),
      external = crypto.randomUUID(),
      item = crypto.randomUUID();
    const sql = `begin; insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status) values('${connection}','${z.uuid().parse(member.household_id)}','${z.uuid().parse(member.member_id)}','B','mock','${item}',0,true,'UPDATED'); insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id) values('${alias}','${member.household_id}','${connection}','${accountId}','${external}'); commit;`;
    execFileSync(
      'docker',
      [
        'exec',
        '-i',
        'supabase_db_smart-finance',
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      { input: sql, encoding: 'utf8' },
    );
    const rawAccount = {
      id: external,
      itemId: item,
      type: 'CREDIT',
      subtype: 'CREDIT_CARD',
      currencyCode: 'BRL',
    };
    const imported = normalizeBill({
      id: `incompleta-${suffix}`,
      totalAmountCurrencyCode: 'USD',
      financeCharges: [{ id: 'fee', type: 'Encargo informado', amount: '1', currencyCode: 'USD' }],
    });
    const transaction = normalizeTransaction(
      {
        id: `compra-${suffix}`,
        accountId: external,
        description: `Compra FX ${suffix}`,
        amount: '10',
        currencyCode: 'USD',
        date: '2058-03-15',
        type: 'DEBIT',
        status: 'POSTED',
        creditCardMetadata: { billId: imported.externalId },
      },
      rawAccount,
    );
    const admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SECRET_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const ingested = await admin.rpc('import_connection_batch', {
      p_actor_user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      p_session_aal: 'aal2',
      p_payload: {
        connectionId: connection,
        aliasId: alias,
        aliasVersion: 1,
        mode: 'mock',
        itemId: item,
        connectorId: 0,
        isSandbox: true,
        account: normalizeAccount(rawAccount),
        transactions: [transaction],
        bills: [imported],
      },
      p_version: 1,
      p_key: crypto.randomUUID(),
      p_reason: 'Ingresso sintético incompleto para teste da interface',
    });
    expect(ingested.error).toBeNull();
    expect(ingested.data).toMatchObject({ ok: true });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/app/contas/faturas?conta=${accountId}&periodo=2058-03`);
    await page
      .getByRole('link', { name: 'Conferir fonte', exact: true })
      .filter({ visible: true })
      .click();
    await expect(page.getByLabel('Total declarado', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Vencimento', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Fechamento', { exact: true })).toHaveValue('');
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await page
      .getByRole('checkbox', { name: `Selecionar Compra FX ${suffix}`, exact: true })
      .filter({ visible: true })
      .check();
    await page
      .getByLabel('Motivo da conferência')
      .fill('Agrupar FX sem inventar total ou conversão');
    const dialog = await review(page);
    await expect(dialog).toContainText('Total desconhecido');
    await expect(dialog).toContainText('sem valor em reais');
    await expect(dialog).toContainText(/USD\s10,00/);
    await confirm(page);
    await rscPerspective(page, 'a');
    await expect(page).toHaveURL(/\/faturas\/nova\?/);
    await expect(page.getByText('Fatura registrada.', { exact: true })).toBeVisible();
    const bill = (
      await client.from('card_bills_read').select('*').eq('account_id', accountId).single()
    ).data!;
    expect(bill).toMatchObject({
      total_cents: null,
      due_date: null,
      closing_date: null,
      item_count: 1,
      unknown_item_count: 1,
      known_items_cents: '0',
      unexplained_cents: null,
      coverage_state: 'UNKNOWN',
    });
    expect(await counts(client)).toEqual(before);
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(
      page.getByText('Atualizando dados para revisão…', { exact: true }),
    ).not.toBeVisible();
    await page.screenshot({
      path: join(tmpdir(), 'smart-finance-us0601-ui-mobile.png'),
      fullPage: true,
    });
    await rscPerspective(page, 'b', async () => {
      // Executa os dois controles antes de o Next publicar a nova query no React.
      await page.getByRole('button', { name: 'Ocultar valores' }).evaluate((button) => {
        const perspective = document.querySelector<HTMLSelectElement>(
          'select[aria-label="Perspectiva"]',
        )!;
        (button as HTMLButtonElement).click();
        perspective.value = 'b';
        perspective.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });
    await expect(page).toHaveURL(/ocultar=1/);
    await expect(page.getByRole('textbox', { name: 'Total declarado' })).not.toBeVisible();
    await page.getByRole('button', { name: 'Mostrar valores' }).click();
    await expect(page.getByText('Fatura registrada.', { exact: true })).toBeVisible();
  } finally {
    await clearFixtureMfa();
  }
});

test('US-06-01: fatura com51 itens conserva outra página e não reapresenta seleção antiga', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const accountId = await card(client, `Cartão páginas ${crypto.randomUUID().slice(0, 8)}`);
    const payload = cardBillPayloadSchema.parse({
      id: null,
      accountId,
      importedBillId: null,
      closingDate: null,
      dueDate: null,
      totalCents: '5100',
      addItems: Array.from({ length: 50 }, (_, i) => ({
        kind: 'ADJUSTMENT',
        description: `Ajuste página ${i + 1}`,
        cents: '100',
        importedChargeId: null,
      })),
      removeItemIds: [],
    });
    const billId = await save(client, payload, 0);
    await save(
      client,
      {
        ...payload,
        id: billId,
        addItems: [
          {
            kind: 'ADJUSTMENT',
            description: 'Item da segunda página',
            cents: '100',
            importedChargeId: null,
          },
        ],
      },
      1,
    );
    await page.goto(`/app/contas/faturas/${billId}?periodo=2058-03`);
    const items = page.getByRole('region', { name: 'Itens da fatura', exact: true });
    await page.getByLabel('Motivo da conferência').fill('Desvincular somente a seleção visível');
    await items.getByRole('table').getByRole('checkbox').first().check();
    await items.getByRole('link', { name: 'Próxima página' }).click();
    await expect(items).toContainText('Página 2 de 2');
    await items.getByRole('link', { name: 'Página anterior' }).click();
    await expect(items).toContainText('Página 1 de 2');
    await expect(items.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await expect(page.getByLabel('Motivo da conferência')).toHaveValue(
      'Desvincular somente a seleção visível',
    );
    await items.getByRole('table').getByRole('checkbox').first().check();
    await review(page);
    await confirm(page);
    expect(
      (
        await client
          .from('card_bills_read')
          .select('item_count,known_items_cents')
          .eq('id', billId)
          .single()
      ).data,
    ).toMatchObject({ item_count: 50, known_items_cents: '5000' });
    expect(
      (
        await client
          .from('card_bill_items_read')
          .select('id')
          .eq('bill_id', billId)
          .eq('description', 'Item da segunda página')
          .is('removed_at', null)
      ).data,
    ).toHaveLength(1);
  } finally {
    await clearFixtureMfa();
  }
});
