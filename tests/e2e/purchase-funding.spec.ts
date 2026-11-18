import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { cashLoanPreviewSchema, type CashLoanPayload } from '../../src/domain/cash-loans';
import { monthlyPlanSchema } from '../../src/domain/monthly-plan';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const exact = { exact: true };
const idSchema = z.object({ id: z.uuid() });
const cents = '120000';
const responsibility = {
  mode: 'CUSTOM_PERCENT',
  points: ['7000', '3000'],
} satisfies CashLoanPayload['responsibility'];
const previewForRecord = z
  .object({
    paymentVersion: z.number().int().nonnegative(),
    credits: z.tuple([z.string(), z.string()]),
  })
  .passthrough();
const commitmentPreview = z.object({ total: z.literal(cents) }).passthrough();

function approved<T extends z.ZodType>(raw: { data: unknown; error: unknown }, schema: T) {
  expect(raw.error).toBeNull();
  const result = parseResult(raw.data, schema);
  if (!result.ok) throw new Error('Comando financeiro sintético falhou: ' + result.code);
  return result.data;
}

async function manualMovement(
  client: Client,
  accountId: string,
  date: string,
  description: string,
  movementCents: string,
  kind: 'LOAN_RECEIPT' | 'EXPENSE' | 'LOAN_REPAYMENT',
  payerId: string | null,
  obligationId: string | null = null,
) {
  return approved(
    await client.rpc('record_manual_entry', {
      p_payload: {
        accountId,
        date,
        description,
        direction: kind === 'LOAN_RECEIPT' ? 'IN' : 'OUT',
        cents: movementCents,
        economicType: kind,
        payerId,
        operatorId: null,
        categoryId: null,
        obligationId,
      },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Registrar movimento exclusivamente sintético',
    }),
    idSchema,
  );
}

async function fixture(client: Client, year: string, principalCents: string) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const period = year + '-07-01';
  const receivedOn = year + '-07-23';
  const boughtOn = year + '-07-25';
  const due = year + '-08-10';
  const household = await client
    .from('household_members')
    .select('id')
    .eq('active', true)
    .order('member_order');
  expect(household.error).toBeNull();
  const [a, b] = z.tuple([idSchema, idSchema]).parse(household.data);
  const account = approved(
    await client.rpc('create_manual_account', {
      p_payload: {
        name: 'Carteira sintética ' + suffix,
        type: 'CASH',
        ownership: 'JOINT',
        ownerId: null,
      },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Carteira isolada para verificar a fonte do dinheiro',
    }),
    idSchema,
  );
  const income = async () => {
    const read = await client.rpc('read_income_basis', { p_period: period });
    expect(read.error).toBeNull();
    expect(read.data).not.toBeNull();
    return read.data;
  };
  const consumption = async () => {
    const plan = approved(
      await client.rpc('read_monthly_plan', { p_period: period, p_page: 1 }),
      monthlyPlanSchema,
    );
    return BigInt(plan.categories.rows.find((row) => row.id === null)?.knownCents ?? '0');
  };
  const [incomeBefore, consumptionBefore] = await Promise.all([income(), consumption()]);
  const incoming = await manualMovement(
    client,
    account.id,
    receivedOn,
    'Recebimento do empréstimo ' + suffix,
    principalCents,
    'LOAN_RECEIPT',
    null,
  );
  const loanName = 'Empréstimo sintético ' + suffix;
  const loanPayload: CashLoanPayload = {
    description: loanName,
    creditor: { kind: 'NEW', name: 'Credor sintético ' + suffix },
    contractDate: receivedOn,
    principalCents,
    chargesCents: '0',
    totalToRepayCents: principalCents,
    forgiveness: null,
    responsibility,
    firstDueDate: due,
    installmentCount: 1,
    receipt: { kind: 'NEW', transactionId: incoming.id, transactionVersion: 1, confirmCash: true },
  };
  const loanPreview = approved(
    await client.rpc('preview_cash_loan', { p_payload: loanPayload }),
    cashLoanPreviewSchema,
  );
  const loan = approved(
    await client.rpc('create_cash_loan', {
      p_payload: loanPayload,
      p_preview: loanPreview,
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Confirmar recebimento em espécie da fixture',
    }),
    idSchema,
  );

  const description = 'Compra sintética ' + suffix;
  const purchasePayload = {
    description,
    period,
    dueDate: boughtOn,
    total: cents,
    components: [
      { description: 'Aquisição sintética', kind: 'BASE', cents, policy: responsibility },
    ],
  };
  const purchasePreview = approved(
    await client.rpc('preview_commitment', { p_payload: purchasePayload }),
    commitmentPreview,
  );
  const purchase = approved(
    await client.rpc('create_commitment', {
      p_payload: purchasePayload,
      p_preview: purchasePreview,
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Criar compra sintética de R$ 1.200',
    }),
    idSchema,
  );
  const expense = await manualMovement(
    client,
    account.id,
    boughtOn,
    'Pagamento da compra ' + suffix,
    cents,
    'EXPENSE',
    a.id,
    purchase.id,
  );
  return {
    a: a.id,
    b: b.id,
    accountId: account.id,
    loanId: loan.id,
    loanName,
    purchaseId: purchase.id,
    expenseId: expense.id,
    incomingId: incoming.id,
    income,
    incomeBefore,
    consumption,
    consumptionBefore,
    principalCents,
    boughtOn,
    due,
    suffix,
    period: period.slice(0, 7),
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function purchaseUrl(fx: Fixture) {
  return '/app/compromissos/' + fx.purchaseId + '?periodo=' + fx.period;
}

async function linkLoan(page: Page, fx: Fixture, amount: string, mobileAxe = false) {
  const source = page.getByRole('region', { name: 'Origem do pagamento', exact: true });
  await expect(source.getByText('Origem pendente de revisão.', exact)).toBeVisible();
  await source.getByRole('button', { name: 'Editar origem', exact: true }).click();
  const action = source.getByLabel('Ação da origem', exact);
  await expect(action).toHaveValue('');
  await action.selectOption('LINK');
  const component = source.getByLabel('Componente da compra', exact);
  const wanted = component.locator('option').filter({ hasText: 'Aquisição sintética' });
  await expect(wanted).toHaveCount(1);
  await component.selectOption(z.uuid().parse(await wanted.getAttribute('value')));
  await source.getByLabel('Empréstimo recebido', exact).selectOption(fx.loanId);
  await source.getByLabel('Valor financiado', exact).fill(amount);
  await source
    .getByLabel('Justificativa', exact)
    .fill('Valor emprestado identificado na compra sintética');
  const trigger = source.getByRole('button', { name: 'Prévia da origem', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Confirmar origem financiada', exact: true });
  await expect(
    dialog.getByRole('heading', { name: 'Confirmar origem financiada', exact: true }),
  ).toBeFocused();
  await expect(dialog).toContainText('Valor financiado');
  if (mobileAxe) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
  }
  await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(source.getByText('Origem registrada.', exact)).toBeFocused();
  await expect(source.getByText('Origem financiada vinculada.', exact)).toBeVisible();
  await expect(
    source.getByRole('list', { name: 'Vínculos de financiamento', exact: true }),
  ).toContainText(fx.loanName);
}

function creditPairFor(postings: { member_id: string; cents: string }[], fx: Fixture) {
  const sum = (id: string) =>
    postings
      .filter((row) => row.member_id === id)
      .reduce((total, row) => total + BigInt(row.cents), 0n);
  return [sum(fx.a), sum(fx.b)];
}

async function credits(client: Client, fx: Fixture, paymentIds: string[]) {
  const postings = await client
    .from('settlement_postings_read')
    .select('member_id,cents')
    .in('payment_id', paymentIds);
  expect(postings.error).toBeNull();
  const parsed = z.array(z.object({ member_id: z.uuid(), cents: z.string() })).parse(postings.data);
  return creditPairFor(parsed, fx);
}

async function expectPayment(
  client: Client,
  id: string,
  movementId: string,
  obligationId: string,
  amount: string,
) {
  const [payment, applied] = await Promise.all([
    client.from('payments_read').select('transaction_id,amount,status').eq('id', id).single(),
    client
      .from('payment_allocations_read')
      .select('cents,obligation_id')
      .eq('payment_id', id)
      .single(),
  ]);
  expect(payment.error).toBeNull();
  expect(payment.data).toEqual({ transaction_id: movementId, amount, status: 'CONFIRMED' });
  expect(applied.error).toBeNull();
  expect(applied.data).toEqual({ cents: amount, obligation_id: obligationId });
}

async function payPurchaseByRpc(client: Client, fx: Fixture) {
  const payload = {
    transactionId: fx.expenseId,
    date: fx.boughtOn,
    confirmed: true,
    contributions: [cents, '0'],
  };
  const preview = approved(
    await client.rpc('preview_payment', { p_payload: payload }),
    previewForRecord,
  );
  const paid = approved(
    await client.rpc('record_payment', {
      p_payload: payload,
      p_preview: preview,
      p_version: preview.paymentVersion,
      p_key: crypto.randomUUID(),
      p_reason: 'Confirmar compra com parte própria e parte emprestada',
    }),
    idSchema,
  );
  return { id: paid.id, preview };
}

async function repayLoan(client: Client, fx: Fixture, by: 'A' | 'B') {
  const movement = await manualMovement(
    client,
    fx.accountId,
    fx.due,
    'Devolução sintética ' + fx.suffix,
    fx.principalCents,
    'LOAN_REPAYMENT',
    by === 'A' ? fx.a : fx.b,
  );
  const installment = await client
    .from('cash_loan_installments_read')
    .select('obligation_id,open_cents')
    .eq('loan_id', fx.loanId)
    .single();
  expect(installment.error).toBeNull();
  expect(installment.data?.open_cents).toBe(fx.principalCents);
  const obligationId = z.uuid().parse(installment.data?.obligation_id);
  const obligation = await client
    .from('obligations_read')
    .select('version')
    .eq('id', obligationId)
    .single();
  expect(obligation.error).toBeNull();
  const payload = {
    transactionId: movement.id,
    transactionVersion: 1,
    confirmCash: true,
    contributions: by === 'A' ? [fx.principalCents, '0'] : ['0', fx.principalCents],
    allocations: [
      {
        obligationId,
        obligationVersion: z.number().int().positive().parse(obligation.data?.version),
        cents: fx.principalCents,
        reportVersion: null,
      },
    ],
  };
  const preview = approved(
    await client.rpc('preview_bank_reconciliation', { p_payload: payload }),
    previewForRecord,
  );
  const paid = approved(
    await client.rpc('record_bank_reconciliation', {
      p_payload: payload,
      p_preview: preview,
      p_version: preview.paymentVersion,
      p_key: crypto.randomUUID(),
      p_reason: 'Confirmar devolução em espécie do principal sintético',
    }),
    idSchema,
  );
  await expectPayment(client, paid.id, movement.id, obligationId, fx.principalCents);
  const balance = await client
    .from('cash_loans_read')
    .select('open_cents,agreement_status')
    .eq('id', fx.loanId)
    .single();
  expect(balance.error).toBeNull();
  expect(balance.data).toEqual({ open_cents: '0', agreement_status: 'SETTLED' });
  return paid.id;
}

async function confirmConsumptionAndIncome(client: Client, fx: Fixture) {
  const receipt = await client
    .from('review_transactions_read')
    .select('economic_type,direction,status,cents')
    .eq('id', fx.incomingId)
    .single();
  expect(receipt.error).toBeNull();
  expect(receipt.data).toEqual({
    economic_type: 'LOAN_RECEIPT',
    direction: 'IN',
    status: 'POSTED',
    cents: fx.principalCents,
  });
  expect(await fx.income()).toEqual(fx.incomeBefore);
  expect((await fx.consumption()) - fx.consumptionBefore).toBe(120_000n);
}

test('US-09-05 / CT-32 @a11y: E06 compra financiada entra no consumo e só a devolução gera R$ 360', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fx = await fixture(client, '2019', cents);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(purchaseUrl(fx));
    await linkLoan(page, fx, '1.200,00', true);

    await page.goto('/app/lancamentos/' + fx.expenseId + '?periodo=' + fx.period);
    const physical = page.getByLabel(/^Contribuição de /);
    await expect(physical).toHaveCount(2);
    await physical.nth(0).fill('1.200,00');
    await physical.nth(1).fill('0,00');
    await page
      .getByLabel('Motivo do pagamento', exact)
      .fill('Baixa em espécie de compra integralmente financiada');
    await page.getByRole('button', { name: 'Revisar pagamento', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar pagamento em espécie', exact: true }),
    ).toBeFocused();
    await expect(dialog).toContainText(/R\$\s*1\.200,00/);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do pagamento', exact: true }),
    ).toBeVisible();
    const purchasePayment = z.uuid().parse(new URL(page.url()).pathname.split('/').pop());
    const breakdown = page.getByTestId('payment-summary').filter({ visible: true });
    await expect(breakdown.getByText('Pago com empréstimo', { exact: true })).toBeVisible();
    const own = breakdown.locator('dl > div').filter({ hasText: 'Contribuição própria de' });
    await expect(own).toHaveCount(2);
    for (const portion of await own.all()) await expect(portion).toContainText(/R\$\s*0,00/);
    await expectPayment(client, purchasePayment, fx.expenseId, fx.purchaseId, cents);
    expect(await credits(client, fx, [purchasePayment])).toEqual([0n, 0n]);
    expect((await fx.consumption()) - fx.consumptionBefore).toBe(120_000n);

    const repayment = await repayLoan(client, fx, 'A');
    expect(await credits(client, fx, [repayment])).toEqual([36_000n, -36_000n]);
    expect(await credits(client, fx, [purchasePayment, repayment])).toEqual([36_000n, -36_000n]);
    await page.goto('/app/acerto/pagamentos/' + repayment + '?periodo=' + fx.due.slice(0, 7));
    await expect(page.getByTestId('payment-summary').filter({ visible: true })).toContainText(
      /R\$\s*360,00/,
    );
    await confirmConsumptionAndIncome(client, fx);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-09-05: origem pendente é explícita e financiamento parcial conserva acerto com pagadores distintos', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fx = await fixture(client, '2020', '60000');
    await page.goto(purchaseUrl(fx));
    const pending = page
      .getByRole('region', { name: 'Origem do pagamento', exact: true })
      .getByText('Origem pendente de revisão.', exact);
    await expect(pending).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(pending).toBeVisible();
    await page.reload();
    await expect(pending).toBeVisible();
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await linkLoan(page, fx, '600,00');
    await page.reload();
    await expect(page.getByText('Origem financiada vinculada.', exact)).toBeVisible();

    const purchase = await payPurchaseByRpc(client, fx);
    expect(purchase.preview.credits).toEqual(['18000', '-18000']);
    await expectPayment(client, purchase.id, fx.expenseId, fx.purchaseId, cents);
    const repayment = await repayLoan(client, fx, 'B');
    expect(await credits(client, fx, [purchase.id])).toEqual([18_000n, -18_000n]);
    expect(await credits(client, fx, [repayment])).toEqual([-42_000n, 42_000n]);
    expect(await credits(client, fx, [purchase.id, repayment])).toEqual([-24_000n, 24_000n]);
    await confirmConsumptionAndIncome(client, fx);
  } finally {
    await clearFixtureMfa();
  }
});
