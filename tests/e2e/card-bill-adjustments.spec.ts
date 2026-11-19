import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  cardBillAdjustmentPreviewSchema,
  type CardBillAdjustmentPayload,
} from '../../src/domain/card-bill-adjustments';
import { cardBillPreviewSchema, type CardBillPayload } from '../../src/domain/card-bills';
import { reviewPreviewSchema } from '../../src/domain/transaction-review';
import { parseResult } from '../../src/server/commands/result';
import type { Database } from '../../src/server/db/database.types';
import { privateSession, clearFixtureMfa } from './local-auth';

const created = z.object({ id: z.uuid() });
const movementIdentity = created.extend({ version: z.number().int().positive() });
const reason = 'Conferência sintética de ajustes da fatura';
const command = () => ({ p_version: 0, p_key: crypto.randomUUID(), p_reason: reason });
const path = (billId: string) => `/app/contas/faturas/${billId}?periodo=2068-02`;

function read<T>(response: { data: T; error: unknown }): NonNullable<T> {
  expect(response.error).toBeNull();
  if (response.data === null || response.data === undefined)
    throw new Error('A leitura não retornou o registro esperado.');
  return response.data;
}

function result<T extends z.ZodType>(response: { data: unknown; error: unknown }, schema: T) {
  const outcome = parseResult(read(response), schema);
  if (!outcome.ok) throw new Error(`${outcome.code} · ${outcome.message}`);
  return outcome.data;
}

async function importCard(page: Page, accountId: string, rows: string[]) {
  await page.goto('/app/importacoes/nova?periodo=2068-01');
  const form = page.getByRole('form', { name: 'Preparar importação de extrato' });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  await form.getByLabel('Formato do arquivo').selectOption('CSV');
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'ajustes-sinteticos.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Data;Descrição;Valor\n${rows.join('\n')}\n`),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page.getByLabel('Motivo da importação').fill(reason);
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Resumo da importação' })).toBeVisible();
}

test('US-06-04: estorna a compra, confirma um encargo e transporta o saldo sem novo desembolso', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const client: SupabaseClient<Database> = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const originalDescription = `Compra original ${suffix}`;
    const creditDescription = `Crédito de estorno ${suffix}`;
    const refundLineDescription = `Estorno no demonstrativo ${suffix}`;
    const feeDescription = `Tarifa informada ${suffix}`;
    const member = read(
      await client.from('my_membership').select('member_id,household_id').single(),
    );
    const card = result(
      await client.rpc('create_manual_account', {
        p_payload: {
          name: `Cartão de ajuste ${suffix}`,
          type: 'CREDIT_CARD',
          ownership: 'INDIVIDUAL',
          ownerId: member.member_id,
        },
        ...command(),
      }),
      created,
    ).id;
    const category = result(
      await client.rpc('create_category', {
        p_payload: { name: `Categoria de ajuste ${suffix}`, kind: 'CONSUMPTION' },
        ...command(),
      }),
      created,
    ).id;
    await importCard(page, card, [
      `07/01/2068;${originalDescription};-100,00`,
      `18/01/2068;${creditDescription};20,00`,
    ]);
    const movement = async (description: string) =>
      movementIdentity.parse(
        read(
          await client
            .from('review_transactions_read')
            .select('id,version')
            .eq('account_id', card)
            .eq('description', description)
            .single(),
        ),
      );
    const purchase = await movement(originalDescription);
    const credit = await movement(creditDescription);
    const classification = {
      economicType: 'EXPENSE',
      categoryId: category,
      operatorId: null,
      records: [
        {
          id: purchase.id,
          version: purchase.version,
          obligationId: null,
          obligationVersion: null,
          purchase: {
            description: originalDescription,
            period: '2068-01-01',
            dueDate: '2068-01-25',
            total: '10000',
            components: [
              {
                kind: 'BASE',
                description: originalDescription,
                cents: '10000',
                policy: { mode: 'PERSONAL_A' },
              },
            ],
          },
        },
      ],
    };
    const classifiedPreview = result(
      await client.rpc('preview_transaction_classification', { p_payload: classification }),
      reviewPreviewSchema,
    );
    const classified = await client.rpc('classify_transactions', {
      p_payload: classification,
      p_preview: classifiedPreview,
      ...command(),
    });
    expect(read(classified)).toMatchObject({ ok: true });
    const grouped = await movement(originalDescription);
    const billBase = { id: null, accountId: card, importedBillId: null, removeItemIds: [] };
    async function createBill(payload: CardBillPayload) {
      const preview = result(
        await client.rpc('preview_card_bill', { p_payload: payload }),
        cardBillPreviewSchema,
      );
      return result(
        await client.rpc('save_card_bill', {
          p_payload: payload,
          p_preview: preview,
          ...command(),
        }),
        created,
      ).id;
    }
    const prior = await createBill({
      ...billBase,
      closingDate: '2068-01-20',
      dueDate: '2068-01-25',
      totalCents: '8000',
      addItems: [
        { kind: 'TRANSACTION', transactionId: grouped.id, transactionVersion: grouped.version },
        {
          kind: 'ADJUSTMENT',
          description: refundLineDescription,
          cents: '-2000',
          importedChargeId: null,
        },
      ],
    });
    const next = await createBill({
      ...billBase,
      closingDate: '2068-02-20',
      dueDate: '2068-02-25',
      totalCents: '9000',
      addItems: [
        { kind: 'ADJUSTMENT', description: feeDescription, cents: '1000', importedChargeId: null },
      ],
    });
    const item = async (billId: string, description: string) =>
      read(
        await client
          .from('card_bill_items_read')
          .select('id,obligation_id')
          .eq('bill_id', billId)
          .eq('description', description)
          .single(),
      );
    const originalItem = await item(prior, originalDescription);
    const originalObligation = z.uuid().parse(originalItem.obligation_id);
    const refundLine = await item(prior, refundLineDescription);
    const feeItem = await item(next, feeDescription);

    async function obligations() {
      return read(
        await client
          .from('obligations_read')
          .select('id,version,period,due_date,total,snapshot')
          .eq('household_id', member.household_id)
          .gte('period', '2068-01-01')
          .lt('period', '2068-03-01')
          .order('id'),
      );
    }
    async function cash() {
      return {
        account: read(
          await client
            .from('accounts_read')
            .select('balance_cents,balance_date,version')
            .eq('id', card)
            .single(),
        ),
        movements: read(
          await client
            .from('review_transactions_read')
            .select('id,version,description,civil_date,cents,direction,economic_type,status')
            .eq('account_id', card)
            .order('id'),
        ),
        payments: read(
          await client
            .from('payments_read')
            .select('id,transaction_id,version,status')
            .in('card_bill_id', [prior, next])
            .order('id'),
        ),
        postings: read(
          await client
            .from('settlement_postings_read')
            .select('id,payment_id,payment_version,cents,kind,posting_date')
            .eq('household_id', member.household_id)
            .gte('posting_date', '2068-01-01')
            .lt('posting_date', '2068-03-01')
            .order('id'),
        ),
      };
    }
    const before = await obligations();
    expect(before.find((row) => row.id === originalObligation)).toMatchObject({
      total: '10000',
      snapshot: { shares: ['10000', '0'] },
    });
    const cashBefore = await cash();
    expect(cashBefore.movements).toHaveLength(2);
    expect(cashBefore.payments).toEqual([]);

    await page.setViewportSize({ width: 360, height: 800 });
    const editor = page.getByRole('region', { name: 'Ajustes da fatura', exact: true });
    const button = editor.getByRole('button', { name: 'Revisar ajuste da fatura' });
    const dialog = page.getByRole('dialog');
    async function open(billId: string, kind: CardBillAdjustmentPayload['kind']) {
      await page.goto(path(billId));
      await page.getByText('Estornos, encargos e saldo anterior', { exact: true }).click();
      await expect(editor).toBeVisible();
      await editor.getByLabel('Tipo de ajuste').selectOption(kind);
      await editor.getByLabel('Data do ajuste', { exact: true }).fill('04/02/2068');
      await editor.getByLabel('Motivo do registro', { exact: true }).fill(reason);
    }
    async function review() {
      await button.click();
      await expect(
        dialog.getByRole('heading', { name: 'Confirmar ajuste da fatura' }),
      ).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    async function confirm(billId: string, kind: CardBillAdjustmentPayload['kind'], label: string) {
      await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
      const receipt = page.getByRole('region', { name: 'Recibo do ajuste', exact: true });
      await expect(receipt.getByText('Ajuste registrado.', { exact: true })).toBeFocused();
      const event = read(
        await client
          .from('card_bill_adjustments_read')
          .select(
            'id,item_id,kind,posting_date,cents,source_bill_id,source_transaction_id,needs_review,pending_cents,snapshot',
          )
          .eq('bill_id', billId)
          .eq('kind', kind)
          .single(),
      );
      const historyLink = receipt.getByRole('link', { name: 'Consultar histórico', exact: true });
      await expect(historyLink).toHaveAttribute(
        'href',
        new RegExp(`/app/contas/faturas/${billId}\\?.*#ajuste-${event.id}$`),
      );
      await historyLink.click();
      await expect(page).toHaveURL(new RegExp(`#ajuste-${event.id}$`));
      const entry = page
        .getByRole('region', { name: 'Ajustes registrados', exact: true })
        .locator(`[id="ajuste-${event.id}"]`);
      await expect(
        entry.getByRole('heading', { name: `${label} · 04/02/2068`, exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      return { event, preview: cardBillAdjustmentPreviewSchema.parse(event.snapshot), entry };
    }

    await open(prior, 'REFUND');
    await editor.getByLabel('Crédito do estorno', { exact: true }).selectOption(credit.id);
    await editor.getByLabel('Compra original 1', { exact: true }).selectOption(originalItem.id);
    await editor.getByLabel('Valor do estorno 1', { exact: true }).fill('20,00');
    await editor
      .getByLabel('Linha de ajuste existente', { exact: true })
      .selectOption(refundLine.id);
    await review();
    await expect(dialog).toContainText(/Redução do saldo a pagar\s*R\$\s*20,00/);
    await expect(dialog).toContainText(/-R\$\s*20,00/);
    await expect(dialog).toContainText(/Saldo depois R\$\s*80,00/);
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    await review();
    const refund = await confirm(prior, 'REFUND', 'Estorno');
    expect(refund.event).toMatchObject({
      item_id: refundLine.id,
      posting_date: '2068-02-04',
      cents: '-2000',
      source_transaction_id: credit.id,
      needs_review: false,
      pending_cents: '0',
    });
    expect(refund.preview).toMatchObject({
      kind: 'REFUND',
      billId: prior,
      billVersion: 1,
      itemId: refundLine.id,
      transactionId: credit.id,
      transactionVersion: credit.version,
      amountCents: '2000',
      effect: {
        kind: 'REFUND',
        unpaidReductionCents: '2000',
        creditReviewCents: '0',
        originals: [
          {
            itemId: originalItem.id,
            obligationId: originalObligation,
            amountCents: '2000',
            shares: ['-2000', '0'],
            dueBefore: ['10000', '0'],
            dueAfter: ['8000', '0'],
            creditReviewCents: '0',
            funded: ['0', '0'],
            components: [
              {
                kind: 'BASE',
                cents: '-2000',
                shares: ['-2000', '0'],
              },
            ],
          },
        ],
      },
    });
    await expect(refund.entry.getByRole('link', { name: 'Ver compra original' })).toHaveAttribute(
      'href',
      new RegExp(`/app/compromissos/${originalObligation}\\?`),
    );
    expect(await obligations()).toEqual(before);
    const balance = async (billId: string, itemId: string) =>
      read(
        await client
          .from('card_bill_payment_targets_read')
          .select('obligation_id,open_cents')
          .eq('bill_id', billId)
          .eq('item_id', itemId)
          .single(),
      );
    expect(await balance(prior, originalItem.id)).toEqual({
      obligation_id: originalObligation,
      open_cents: '8000',
    });

    await open(next, 'FEE');
    await editor.getByLabel('Encargo da fatura', { exact: true }).selectOption(feeItem.id);
    await editor.getByLabel('Categoria do encargo', { exact: true }).selectOption(category);
    await editor.getByLabel('Responsabilidade', { exact: true }).selectOption('PERSONAL_B');
    await review();
    await expect(dialog).toContainText('O valor informado será registrado como encargo.');
    await expect(dialog).toContainText(/R\$\s*10,00/);
    const fee = await confirm(next, 'FEE', 'Encargo');
    expect(fee.event).toMatchObject({ item_id: feeItem.id, cents: '1000', needs_review: false });
    expect(fee.preview).toMatchObject({
      kind: 'FEE',
      billId: next,
      billVersion: 1,
      itemId: feeItem.id,
      categoryId: category,
      responsibility: { mode: 'PERSONAL_B' },
      amountCents: '1000',
      effect: {
        kind: 'FEE',
        itemId: feeItem.id,
        obligationId: null,
        shares: ['0', '1000'],
        reused: false,
      },
    });
    const afterFee = await obligations();
    expect(afterFee).toHaveLength(before.length + 1);
    expect(
      afterFee.find((row) => !before.some((previous) => previous.id === row.id)),
    ).toMatchObject({
      total: '1000',
      period: '2068-02-01',
      snapshot: { shares: ['0', '1000'], components: [{ kind: 'FEE', cents: '1000' }] },
    });

    await open(next, 'CARRY');
    await editor.getByLabel('Fatura anterior', { exact: true }).selectOption(prior);
    await editor.getByLabel('Origem do saldo', { exact: true }).selectOption(originalItem.id);
    await editor.getByLabel('Saldo a carregar', { exact: true }).fill('80,00');
    await review();
    await expect(dialog).toContainText('O saldo continua vinculado à obrigação original');
    await expect(dialog).toContainText(/Saldo carregado R\$\s*80,00/);
    const carry = await confirm(next, 'CARRY', 'Saldo anterior');
    expect(carry.event).toMatchObject({
      cents: '8000',
      source_bill_id: prior,
      needs_review: false,
    });
    expect(carry.preview).toMatchObject({
      kind: 'CARRY',
      billId: next,
      billVersion: 2,
      priorBillId: prior,
      sourceItemId: originalItem.id,
      cents: '8000',
      amountCents: '8000',
      effect: {
        kind: 'CARRY',
        priorBillId: prior,
        sourceItemId: originalItem.id,
        originItemId: originalItem.id,
        obligationId: originalObligation,
        carriedCents: '8000',
        eligibleCents: '8000',
      },
    });
    await expect(carry.entry.getByRole('link', { name: 'Ver fatura de origem' })).toHaveAttribute(
      'href',
      new RegExp(`/app/contas/faturas/${prior}\\?`),
    );
    expect(await balance(prior, originalItem.id)).toEqual({
      obligation_id: originalObligation,
      open_cents: '0',
    });
    expect(await balance(next, z.uuid().parse(carry.event.item_id))).toEqual({
      obligation_id: originalObligation,
      open_cents: '8000',
    });
    expect(
      read(
        await client
          .from('card_bills_read')
          .select('known_items_cents,total_cents')
          .eq('id', next)
          .single(),
      ),
    ).toEqual({ known_items_cents: '9000', total_cents: '9000' });
    expect(await obligations()).toEqual(afterFee);
    expect(await cash()).toEqual(cashBefore);
  } finally {
    await clearFixtureMfa();
  }
});
