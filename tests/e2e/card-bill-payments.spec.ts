import { test, expect, type Page } from '@playwright/test';
import { z } from 'zod';
import { cardBillPreviewSchema } from '../../src/domain/card-bills';
import { reviewPreviewSchema } from '../../src/domain/transaction-review';
import { transferPreviewSchema } from '../../src/domain/transfers';
import { parseResult } from '../../src/server/commands/result';
import { privateSession, clearFixtureMfa } from './local-auth';

const created = z.object({ id: z.uuid() });
const reason = 'Conferência da fatura sintética';
const command = (version = 0) => ({
  p_version: version,
  p_key: crypto.randomUUID(),
  p_reason: reason,
});

function data<T extends z.ZodType>(response: { data: unknown; error: unknown }, schema: T) {
  expect(response.error).toBeNull();
  const result = parseResult(response.data, schema);
  if (!result.ok) throw new Error(`${result.code} · ${result.message}`);
  return result.data;
}

async function importStatement(page: Page, accountId: string, rows: string[]) {
  await page.goto('/app/importacoes/nova?periodo=2067-01');
  const form = page.getByRole('form', { name: 'Preparar importação de extrato' });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  await form.getByLabel('Formato do arquivo').selectOption('CSV');
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'pagamento-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Data;Descrição;Valor\n${rows.join('\n')}\n`),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page.getByLabel('Motivo da importação').fill(reason);
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Resumo da importação' })).toBeVisible();
}

test('US-06-03 / CT-25, CT-26 e CT-28: paga a fatura mista e resolve a pendência no mesmo pagamento', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const member = await client.from('my_membership').select('member_id').single();
    expect(member.error).toBeNull();
    const account = async (type: 'BANK' | 'CREDIT_CARD') =>
      data(
        await client.rpc('create_manual_account', {
          p_payload: {
            name: `${type} ${suffix}`,
            type,
            ownership: 'INDIVIDUAL',
            ownerId: member.data!.member_id,
          },
          ...command(),
        }),
        created,
      ).id;
    const [bank, card, category] = await Promise.all([
      account('BANK'),
      account('CREDIT_CARD'),
      client
        .rpc('create_category', {
          p_payload: { name: `Consumo ${suffix}`, kind: 'CONSUMPTION' },
          ...command(),
        })
        .then((result) => data(result, created).id),
    ]);

    const names = {
      a: `Compra A ${suffix}`,
      b: `Compra B ${suffix}`,
      out: `Saída A ${suffix}`,
      entry: `Crédito em fatura ${suffix}`,
    };
    await importStatement(page, bank, [`20/01/2067;${names.out};-100,00`]);
    await importStatement(page, card, [
      `10/01/2067;${names.a};-100,00`,
      `12/01/2067;${names.b};-100,00`,
      `20/01/2067;${names.entry};100,00`,
    ]);
    const movement = async (accountId: string, description: string) => {
      const row = await client
        .from('review_transactions_read')
        .select('id,version,description')
        .eq('account_id', accountId)
        .eq('description', description)
        .single();
      expect(row.error).toBeNull();
      return row.data!;
    };
    const [a, b, outgoing, incoming] = await Promise.all([
      movement(card, names.a),
      movement(card, names.b),
      movement(bank, names.out),
      movement(card, names.entry),
    ]);

    const classify = async (item: typeof a, mode: 'PERSONAL_A' | 'PERSONAL_B') => {
      const payload = {
        economicType: 'EXPENSE',
        categoryId: category,
        operatorId: null,
        records: [
          {
            id: item.id,
            version: item.version,
            obligationId: null,
            obligationVersion: null,
            purchase: {
              description: item.description,
              period: '2067-01-01',
              dueDate: '2067-01-25',
              total: '10000',
              components: [{ kind: 'BASE', description: 'Base', cents: '10000', policy: { mode } }],
            },
          },
        ],
      };
      const preview = data(
        await client.rpc('preview_transaction_classification', { p_payload: payload }),
        reviewPreviewSchema,
      );
      const result = await client.rpc('classify_transactions', {
        p_payload: payload,
        p_preview: preview,
        ...command(),
      });
      expect(result.error).toBeNull();
      expect(result.data).toMatchObject({ ok: true });
    };
    await classify(a, 'PERSONAL_A');
    const bill = {
      id: null,
      accountId: card,
      importedBillId: null,
      closingDate: '2067-01-18',
      dueDate: '2067-01-25',
      totalCents: '20000',
      addItems: [await movement(card, names.a), b].map((row) => ({
        kind: 'TRANSACTION',
        transactionId: row.id,
        transactionVersion: row.version,
      })),
      removeItemIds: [],
    };
    const billPreview = data(
      await client.rpc('preview_card_bill', { p_payload: bill }),
      cardBillPreviewSchema,
    );
    const billId = data(
      await client.rpc('save_card_bill', { p_payload: bill, p_preview: billPreview, ...command() }),
      created,
    ).id;
    const transfer = {
      id: null,
      kind: 'CARD_PAYMENT',
      fromMemberId: null,
      toMemberId: null,
      outgoing: { id: outgoing.id, version: outgoing.version },
      incoming: { id: incoming.id, version: incoming.version },
    };
    const transferPreview = data(
      await client.rpc('preview_transfer_link', { p_payload: transfer }),
      transferPreviewSchema,
    );
    const transferId = data(
      await client.rpc('save_transfer_link', {
        p_payload: transfer,
        p_preview: transferPreview,
        ...command(),
      }),
      created,
    ).id;
    const itemB = await client
      .from('card_bill_items_read')
      .select('id')
      .eq('bill_id', billId)
      .eq('transaction_id', b.id)
      .single();
    expect(itemB.error).toBeNull();

    const path = `/app/contas/faturas/${billId}?periodo=2067-01`;
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(path);
    const editor = page.getByRole('region', { name: 'Pagamento da fatura', exact: true });
    await editor.getByLabel('Origem do pagamento').selectOption(transferId);
    await editor.getByLabel('Confirmar desembolso com evidência').check();
    await editor.getByLabel('Data do lançamento no acerto').fill('20/01/2067');
    await editor.getByLabel('Contribuição de Integrante A').fill('100,00');
    await editor.getByLabel('Contribuição de Integrante B').fill('0,00');
    await editor.getByLabel('Motivo do registro').fill(reason);
    const review = editor.getByRole('button', { name: 'Revisar pagamento da fatura' });
    await review.click();
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar pagamento da fatura' }),
    ).toBeFocused();
    await expect(dialog).toContainText(/R\$\s50,00/);
    await expect(dialog).toContainText(names.b);
    await page.keyboard.press('Escape');
    await expect(review).toBeFocused();
    await review.click();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Pagamento registrado.', { exact: true })).toBeFocused();
    const initial = await client
      .from('payments_read')
      .select('id,transaction_id,version,status')
      .eq('card_bill_id', billId)
      .single();
    expect(initial.error).toBeNull();
    const paymentId = initial.data!.id;
    expect(initial.data).toMatchObject({
      transaction_id: outgoing.id,
      version: 1,
      status: 'CONFIRMED',
    });
    const pending = await client
      .from('card_bill_payment_states_read')
      .select('paid_cents,open_cents,pending_cents')
      .eq('bill_id', billId)
      .single();
    expect(pending.data).toEqual({
      paid_cents: '10000',
      open_cents: '10000',
      pending_cents: '5000',
    });
    await classify(b, 'PERSONAL_B');
    await page.goto(path);
    await editor.getByLabel('Operação do pagamento').selectOption(paymentId);
    await editor.getByLabel('Alvo 1').selectOption(itemB.data!.id);
    await editor.getByLabel('Valor alocado 1').fill('50,00');
    await editor
      .getByLabel('Motivo do registro')
      .fill('Resolver classificação sintética posterior');
    await review.click();
    await expect(
      dialog.getByRole('heading', { name: 'Revisar pendência do pagamento' }),
    ).toBeFocused();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByText('Pendência revisada no mesmo pagamento.', { exact: true }),
    ).toBeFocused();
    await page.getByRole('link', { name: 'Ver pagamento registrado' }).click();
    await expect(page.getByRole('heading', { name: 'Detalhe do pagamento' })).toBeVisible();
    await expect(page.getByTestId('payment-summary')).toContainText(/R\$\s50,00/);
    await expect(page.getByText('Histórico de aplicações', { exact: true })).toBeVisible();
    const payments = await client
      .from('payments_read')
      .select('id,version')
      .in('transaction_id', [outgoing.id, incoming.id]);
    expect(payments.data).toEqual([{ id: paymentId, version: 3 }]);
    await page.goto(`/app/lancamentos/${incoming.id}?periodo=2067-01`);
    await expect(page.getByRole('link', { name: 'Ver pagamento', exact: true })).toHaveAttribute(
      'href',
      new RegExp(`/app/acerto/pagamentos/${paymentId}\\?`),
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await clearFixtureMfa();
  }
});
