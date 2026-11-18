import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import {
  bankReconciliationPreviewSchema,
  type BankReconciliationPayload,
} from '../../src/domain/bank-reconciliation';
import { bankReconciliationReversalPreviewSchema } from '../../src/domain/bank-reconciliation-reversal';
import { formatCivil } from '../../src/domain/dates/civil';
import { monthlyPlanSchema } from '../../src/domain/monthly-plan';
import {
  thirdPartyCardPreviewSchema,
  type ThirdPartyCardPayload,
} from '../../src/domain/third-party-card';
import { reviewPreviewSchema } from '../../src/domain/transaction-review';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const exact = { exact: true };
const cards = '/app/compromissos/terceiros/cartoes';
const idSchema = z.object({ id: z.uuid() });
const version = z.number().int().positive();

function approved<T extends z.ZodType>(raw: { data: unknown; error: unknown }, schema: T) {
  expect(raw.error).toBeNull();
  const result = parseResult(raw.data, schema);
  if (!result.ok) throw new Error('Comando da fixture sintética falhou: ' + result.code);
  return result.data;
}

async function accountFixture(client: Client, type: 'BANK' | 'CASH', suffix: string) {
  const member = await client
    .from('household_members')
    .select('id')
    .eq('member_order', 0)
    .eq('active', true)
    .single();
  expect(member.error).toBeNull();
  const ownerId = z.uuid().parse(member.data?.id);
  const account = approved(
    await client.rpc('create_manual_account', {
      p_payload: { name: 'Conta sintética ' + suffix, type, ownership: 'INDIVIDUAL', ownerId },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Conta exclusivamente sintética para devolução',
    }),
    idSchema,
  );
  return { accountId: account.id, ownerId };
}

const scheduleRow = z.object({
  obligation_id: z.uuid(),
  plan_kind: z.enum(['ACQUISITION', 'REPAYMENT']),
  sequence: version,
  due_date: z.string(),
  total_cents: z.string(),
  paid_cents: z.string(),
  open_cents: z.string(),
});

async function cardFixture(
  client: Client,
  suffix: string,
  acquiredOn: string,
  firstDueDate: string,
  repaymentCount: 3 | 6,
) {
  const category = approved(
    await client.rpc('create_category', {
      p_payload: { name: 'Consumo sintético ' + suffix, kind: 'CONSUMPTION' },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Categoria isolada para conferência do consumo',
    }),
    idSchema,
  );
  const description = 'Compra sintética para devolução ' + suffix;
  const payload: ThirdPartyCardPayload = {
    description,
    creditor: { kind: 'NEW', name: 'Titular sintético ' + suffix },
    categoryId: category.id,
    acquiredOn,
    acquisitionCents: '240000',
    chargesCents: '0',
    responsibility: { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] },
    acquisition: { firstDueDate, installmentCount: 6 },
    repayment: { firstDueDate, installmentCount: repaymentCount },
  };
  const preview = approved(
    await client.rpc('preview_third_party_card', { p_payload: payload }),
    thirdPartyCardPreviewSchema,
  );
  const card = approved(
    await client.rpc('create_third_party_card', {
      p_payload: payload,
      p_preview: preview,
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Acordo sintético de cartão de terceiro',
    }),
    idSchema,
  );
  async function installments() {
    const result = await client
      .from('third_party_card_installments_read')
      .select('obligation_id,plan_kind,sequence,due_date,total_cents,paid_cents,open_cents')
      .eq('card_id', card.id)
      .order('plan_kind')
      .order('sequence');
    expect(result.error).toBeNull();
    return z.array(scheduleRow).parse(result.data);
  }
  async function balance() {
    const result = await client
      .from('third_party_cards_read')
      .select('open_cents,remaining_installments,repayment_last_due_date')
      .eq('id', card.id)
      .single();
    expect(result.error).toBeNull();
    return result.data;
  }
  return { id: card.id, description, categoryId: category.id, installments, balance };
}

const movementSchema = z.object({
  id: z.uuid(),
  version,
  source: z.enum(['MANUAL', 'CSV']),
  status: z.enum(['PENDING', 'POSTED']),
  direction: z.literal('OUT'),
  cents: z.string(),
  economic_type: z.string(),
  civil_date: z.string(),
});

async function readMovement(client: Client, accountId: string, description: string) {
  const row = await client
    .from('review_transactions_read')
    .select('id,version,source,status,direction,cents,economic_type,civil_date')
    .eq('account_id', accountId)
    .eq('description', description)
    .single();
  expect(row.error).toBeNull();
  return movementSchema.parse(row.data);
}

async function manualCashDebit(
  client: Client,
  account: Awaited<ReturnType<typeof accountFixture>>,
  date: string,
  description: string,
) {
  approved(
    await client.rpc('record_manual_entry', {
      p_payload: {
        accountId: account.accountId,
        date,
        description,
        direction: 'OUT',
        cents: '40000',
        economicType: 'LOAN_REPAYMENT',
        categoryId: null,
        payerId: account.ownerId,
        operatorId: null,
        obligationId: null,
      },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Saída em dinheiro sintética aguardando confirmação',
    }),
    idSchema,
  );
  const movement = await readMovement(client, account.accountId, description);
  expect(movement).toMatchObject({ source: 'MANUAL', status: 'PENDING', cents: '40000' });
  return movement;
}

async function importBankDebit(page: Page, accountId: string, description: string, date: string) {
  await page.goto('/app/importacoes/nova');
  const form = page.getByRole('form', { name: 'Preparar importação de extrato' }).filter({
    visible: true,
  });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  await form.getByLabel('Formato do arquivo').selectOption('CSV');
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'devolucao-sintetica.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      ['Data;Descrição;Valor', [formatCivil(date), description, '-2400,00'].join(';')].join('\n'),
    ),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page
    .getByLabel('Motivo da importação')
    .filter({ visible: true })
    .fill('Débito bancário sintético do reembolso');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}

async function classifyBankDebit(client: Client, accountId: string, description: string) {
  const imported = await readMovement(client, accountId, description);
  expect(imported).toMatchObject({ source: 'CSV', status: 'POSTED', cents: '240000' });
  const payload = {
    economicType: 'LOAN_REPAYMENT',
    categoryId: null,
    operatorId: null,
    records: [
      {
        id: imported.id,
        version: imported.version,
        obligationId: null,
        obligationVersion: null,
        purchase: null,
      },
    ],
  };
  const preview = approved(
    await client.rpc('preview_transaction_classification', { p_payload: payload }),
    reviewPreviewSchema,
  );
  const saved = await client.rpc('classify_transactions', {
    p_payload: payload,
    p_preview: preview,
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Classificar o débito sintético como reembolso',
  });
  expect(saved.error).toBeNull();
  expect(saved.data).toMatchObject({ ok: true });
  const classified = await readMovement(client, accountId, description);
  expect(classified).toMatchObject({
    id: imported.id,
    status: 'POSTED',
    economic_type: 'LOAN_REPAYMENT',
  });
  return classified;
}

async function paymentPayload(
  client: Client,
  movement: z.infer<typeof movementSchema>,
  rows: z.infer<typeof scheduleRow>[],
  contributions: [string, string],
) {
  const ids = rows.map(({ obligation_id }) => obligation_id);
  const versions = await client.from('obligations_read').select('id,version').in('id', ids);
  expect(versions.error).toBeNull();
  const payload: BankReconciliationPayload = {
    transactionId: movement.id,
    transactionVersion: movement.version,
    contributions,
    ...(movement.source === 'MANUAL' && movement.status === 'PENDING' ? { confirmCash: true } : {}),
    allocations: rows.map((row) => ({
      obligationId: row.obligation_id,
      obligationVersion: version.parse(
        versions.data?.find(({ id }) => id === row.obligation_id)?.version,
      ),
      cents: row.open_cents,
      reportVersion: null,
    })),
  };
  return payload;
}

async function pay(client: Client, payload: BankReconciliationPayload) {
  const preview = approved(
    await client.rpc('preview_bank_reconciliation', { p_payload: payload }),
    bankReconciliationPreviewSchema,
  );
  const saved = approved(
    await client.rpc('record_bank_reconciliation', {
      p_payload: payload,
      p_preview: preview,
      p_version: preview.paymentVersion,
      p_key: crypto.randomUUID(),
      p_reason: 'Aplicar pagamento sintético às parcelas escolhidas',
    }),
    idSchema,
  );
  return { id: saved.id, preview };
}

async function findCashPayment(page: Page, obligationId: string, description: string) {
  await page.goto('/app/conciliacao/' + obligationId);
  const search = page.getByRole('form', { name: 'Buscar no histórico', exact: true });
  await search.getByLabel('Descrição do movimento').fill(description);
  await search.getByRole('button', { name: 'Buscar no histórico', exact: true }).click();
  const candidate = page.getByRole('radio', { name: description, exact: true });
  await expect(candidate).toBeEnabled();
  await candidate.focus();
  await page.keyboard.press('Space');
  await expect(candidate).toBeChecked();
  return page.getByRole('region', { name: 'Alocar pagamento', exact: true });
}

async function confirmInEditor(page: Page) {
  await page
    .getByRole('dialog', { name: 'Confirmar conciliação', exact: true })
    .getByRole('button', { name: 'Confirmar', exact: true })
    .click();
  await expect(page.getByText('Conciliação registrada.', exact)).toBeVisible();
  const link = page.getByRole('link', { name: 'Ver pagamento no acerto', exact: true });
  return z.uuid().parse((await link.getAttribute('href'))?.match(/\/pagamentos\/([^?]+)/)?.[1]);
}

async function reverse(client: Client, paymentId: string, obligationId: string, date: string) {
  const payment = await client.from('payments_read').select('version').eq('id', paymentId).single();
  expect(payment.error).toBeNull();
  const payload = {
    paymentId,
    paymentVersion: version.parse(payment.data?.version),
    postingDate: date,
    allocations: [{ obligationId, cents: '40000' }],
  };
  const preview = approved(
    await client.rpc('preview_bank_reconciliation_reversal', { p_payload: payload }),
    bankReconciliationReversalPreviewSchema,
  );
  expect(preview).toMatchObject({
    resultStatus: 'REVERSED',
    pendingAfterCents: '40000',
    sourceNeedsReview: false,
  });
  const receipt = approved(
    await client.rpc('record_bank_reconciliation_reversal', {
      p_payload: payload,
      p_preview: preview,
      p_version: payload.paymentVersion,
      p_key: crypto.randomUUID(),
      p_reason: 'Reversão sintética integral para conferir reentrada',
    }),
    idSchema,
  );
  expect(receipt.id).toBe(paymentId);
}

async function creditFor(client: Client, memberId: string, paymentIds: string[]) {
  const result = await client
    .from('settlement_postings_read')
    .select('cents')
    .in('payment_id', paymentIds)
    .eq('member_id', memberId);
  expect(result.error).toBeNull();
  const cents = z.array(z.object({ cents: z.string() })).parse(result.data);
  expect(cents.length).toBeGreaterThanOrEqual(paymentIds.length);
  return cents.reduce((sum, item) => sum + BigInt(item.cents), 0n);
}

test('US-09-03 / E04 @a11y: confirma duas devoluções de A em espécie, com atraso externo aberto e crédito de R$ 240', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const account = await accountFixture(client, 'CASH', suffix);
    const card = await cardFixture(client, suffix, '2021-11-20', '2021-12-10', 6);
    const repayments = (await card.installments()).filter((row) => row.plan_kind === 'REPAYMENT');
    expect(repayments).toHaveLength(6);
    const [first, second] = repayments;
    const cashDescription = 'Devolução em espécie sintética ' + suffix;
    const firstCash = await manualCashDebit(client, account, '2021-12-07', cashDescription);
    const detailUrl = cards + '/' + card.id + '?periodo=2021-12';
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(detailUrl);
    await expect(
      page.locator('dl > div').filter({ has: page.getByText('Situação da dívida', exact) }),
    ).toContainText('Atrasada');
    const installment = page
      .getByRole('list', { name: 'Parcelas do reembolso', exact: true })
      .getByRole('listitem')
      .filter({ hasText: 'Parcela 1 de 6' });
    await installment.getByRole('link', { name: 'Conferir pagamentos' }).click();
    await expect(page).toHaveURL(new RegExp('/conciliacao/' + first.obligation_id));

    const editor = await findCashPayment(page, first.obligation_id, cashDescription);
    const selectedCash = editor.getByRole('checkbox', {
      name: 'Confirmo o pagamento em espécie',
      exact: true,
    });
    await expect(selectedCash).not.toBeChecked();
    await editor.getByLabel(/^Valor aplicado em /).fill('400,00');
    const contributions = editor.getByLabel(/^Contribuição de /);
    await expect(contributions).toHaveCount(2);
    await contributions.nth(0).fill('400,00');
    await contributions.nth(1).fill('0,00');
    await editor
      .getByLabel('Justificativa', exact)
      .fill('Confirmar a primeira devolução sintética de A');
    await selectedCash.focus();
    await page.keyboard.press('Space');
    await expect(selectedCash).toBeChecked();
    const trigger = editor.getByRole('button', { name: 'Prévia da conciliação', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Confirmar conciliação', exact: true });
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar conciliação', exact: true }),
    ).toBeFocused();
    await expect(dialog).toContainText('Pagamento em espécie');
    await expect(dialog).toContainText('O movimento em espécie será confirmado.');
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    const firstPaymentId = await confirmInEditor(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    const confirmed = await readMovement(client, account.accountId, cashDescription);
    expect(confirmed).toMatchObject({
      id: firstCash.id,
      source: 'MANUAL',
      status: 'POSTED',
      economic_type: 'LOAN_REPAYMENT',
      version: firstCash.version + 1,
    });
    expect(await creditFor(client, account.ownerId, [firstPaymentId])).toBe(12_000n);

    await reverse(client, firstPaymentId, first.obligation_id, firstCash.civil_date);
    expect(await creditFor(client, account.ownerId, [firstPaymentId])).toBe(0n);
    expect(await card.balance()).toMatchObject({ open_cents: '240000' });
    const reentry = await findCashPayment(page, first.obligation_id, cashDescription);
    await expect(
      reentry.getByRole('checkbox', { name: 'Confirmo o pagamento em espécie', exact: true }),
    ).toHaveCount(0);
    const restored = reentry.getByLabel(/^Contribuição de /);
    await expect(restored.nth(0)).toHaveValue(/^(?:400,00|400)$/);
    await expect(restored.nth(1)).toHaveValue(/^(?:0,00|0)$/);
    await expect(restored.nth(0)).not.toBeEditable();
    await expect(restored.nth(1)).not.toBeEditable();
    await reentry.getByLabel(/^Valor aplicado em /).fill('400,00');
    await reentry.getByLabel('Justificativa', exact).fill('Reaplicar a mesma devolução sintética');
    await reentry.getByRole('button', { name: 'Prévia da conciliação', exact: true }).click();
    expect(await confirmInEditor(page)).toBe(firstPaymentId);

    const secondCash = await manualCashDebit(
      client,
      account,
      '2022-01-07',
      'Segunda devolução ' + suffix,
    );
    const secondPayment = await pay(
      client,
      await paymentPayload(client, secondCash, [second], ['40000', '0']),
    );
    expect(secondPayment.id).not.toBe(firstPaymentId);
    expect(await creditFor(client, account.ownerId, [firstPaymentId, secondPayment.id])).toBe(
      24_000n,
    );
    expect(await card.balance()).toMatchObject({
      open_cents: '160000',
      remaining_installments: 4,
      repayment_last_due_date: '2022-05-10',
    });

    await page.goto(detailUrl);
    await expect(
      page.locator('dl > div').filter({ has: page.getByText('Situação da dívida', exact) }),
    ).toContainText('Atrasada');
    await expect(page.getByRole('main')).toContainText(/R\$\s*1\.600,00/);
    await expect(
      page.getByRole('list', { name: 'Parcelas do reembolso', exact: true }).getByRole('listitem'),
    ).toHaveCount(6);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-09-03 / E05: um débito CSV antecipado quita três reembolsos e preserva seis aquisições', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const account = await accountFixture(client, 'BANK', suffix);
    const card = await cardFixture(client, suffix, '2083-11-20', '2083-12-10', 3);
    const before = await card.installments();
    const repayments = before.filter((row) => row.plan_kind === 'REPAYMENT');
    const acquisitions = before.filter((row) => row.plan_kind === 'ACQUISITION');
    expect(repayments.map((row) => row.total_cents)).toEqual(['80000', '80000', '80000']);
    expect(acquisitions.map((row) => row.total_cents)).toEqual(Array(6).fill('40000'));
    const budgetPeriod = '2084-05-01';
    const report = async () =>
      approved(
        await client.rpc('read_monthly_plan', { p_period: budgetPeriod, p_page: 1 }),
        monthlyPlanSchema,
      );
    const budgetBefore = await report();
    expect(budgetBefore.categories.rows.find((row) => row.id === card.categoryId)?.knownCents).toBe(
      '40000',
    );

    const debit = 'Débito antecipado sintético ' + suffix;
    await importBankDebit(page, account.accountId, debit, '2083-11-25');
    const movement = await classifyBankDebit(client, account.accountId, debit);
    expect(repayments.every((row) => row.due_date > movement.civil_date)).toBe(true);
    const payment = await pay(
      client,
      await paymentPayload(client, movement, repayments, ['240000', '0']),
    );
    expect(payment.preview).toMatchObject({ pendingCents: '0', credits: ['72000', '-72000'] });
    expect(payment.preview.allocations).toHaveLength(3);
    expect(
      payment.preview.allocations.every(
        (row) => row.cents === '80000' && row.openAfterCents === '0',
      ),
    ).toBe(true);
    expect(await creditFor(client, account.ownerId, [payment.id])).toBe(72_000n);
    expect(await card.balance()).toMatchObject({ open_cents: '0', remaining_installments: 0 });

    const after = await card.installments();
    expect(after.filter((row) => row.plan_kind === 'ACQUISITION')).toEqual(acquisitions);
    expect(after.filter((row) => row.plan_kind === 'REPAYMENT')).toEqual(
      repayments.map((row) => ({ ...row, paid_cents: '80000', open_cents: '0' })),
    );
    const budgetAfter = await report();
    expect(budgetAfter.categories.rows.find((row) => row.id === card.categoryId)).toEqual(
      budgetBefore.categories.rows.find((row) => row.id === card.categoryId),
    );
    await page.goto(cards + '/' + card.id + '?periodo=2084-05');
    await expect(
      page.locator('dl > div').filter({ has: page.getByText('Situação da dívida', exact) }),
    ).toContainText('Quitada');
    await expect(
      page.getByRole('list', { name: 'Parcelas da compra', exact: true }).getByRole('listitem'),
    ).toHaveCount(6);
    await expect(
      page.getByRole('list', { name: 'Parcelas do reembolso', exact: true }).getByRole('listitem'),
    ).toHaveCount(3);
  } finally {
    await clearFixtureMfa();
  }
});
