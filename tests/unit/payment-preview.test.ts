import { expect, it } from 'vitest';
const members = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
const plan = {
  transactionId: '11111111-1111-4111-8111-111111111111',
  transactionVersion: 1,
  paymentId: null,
  paymentVersion: 0,
  paidOn: '2044-03-15',
  date: '2044-03-15',
  amount: '80000',
  accountType: 'CASH',
  members,
  contributions: ['80000', '0'],
  confirmed: true,
  allocations: [
    {
      obligationId: '22222222-2222-4222-8222-222222222222',
      description: 'Consumo sintético',
      cents: '80000',
      approved: ['56000', '24000'],
      fundedBefore: ['0', '0'],
      financed: ['56000', '24000'],
      basis: 'CASH_PURCHASE',
    },
  ],
  credits: ['24000', '-24000'],
};

it('US-03-05: prévia de reversão separa deltas confirmados e provisórios de soma zero', async () => {
  const { reversalPreviewSchema } = await import('@/domain/money/payments');
  const preview = {
    id: plan.transactionId,
    date: plan.date,
    version: 1,
    status: 'PROVISIONAL',
    members,
    confirmedDelta: ['0', '0'],
    provisionalDelta: ['-1', '1'],
  };
  expect(reversalPreviewSchema.parse(preview)).toEqual(preview);
  expect(
    reversalPreviewSchema.safeParse({ ...preview, provisionalDelta: ['0', '1'] }).success,
  ).toBe(false);
  expect(reversalPreviewSchema.safeParse({ ...preview, confirmedDelta: [0, '0'] }).success).toBe(
    false,
  );
});

it('US-03-05: prévia de pagamento confere os cálculos SQL com o núcleo TS', async () => {
  const { validatePaymentPreview, buildPaymentBreakdown } = await import('@/domain/money/payments');
  expect(validatePaymentPreview(plan)).toEqual(plan);
  expect(buildPaymentBreakdown(plan).credits).toEqual(['24000', '-24000']);
  expect(validatePaymentPreview({ ...plan, accountType: 'BANK', confirmed: false }).confirmed).toBe(
    false,
  );
  expect(
    validatePaymentPreview({ ...plan, paymentId: plan.transactionId, paymentVersion: 2 })
      .paymentVersion,
  ).toBe(2);
});
it('US-03-05: histórico usa a responsabilidade congelada e conserva valor', async () => {
  const { buildPaymentBreakdown } = await import('@/domain/money/payments');
  expect(
    buildPaymentBreakdown({
      ...plan,
      amount: '1',
      contributions: ['1', '0'],
      allocations: [{ ...plan.allocations[0], cents: '1', financed: ['0', '1'] }],
    }).credits,
  ).toEqual(['1', '-1']);
  expect(() =>
    buildPaymentBreakdown({
      ...plan,
      allocations: [{ ...plan.allocations[0], financed: ['56001', '24000'] }],
    }),
  ).toThrow();
  expect(() => buildPaymentBreakdown({ ...plan, amount: '80001' })).toThrow();
  expect(() => buildPaymentBreakdown({ ...plan, contributions: ['79999', '0'] })).toThrow();
  expect(() => buildPaymentBreakdown({ ...plan, allocations: [] })).toThrow();
  expect(() => buildPaymentBreakdown({ ...plan, members: [members[0], members[0]] })).toThrow();
  expect(() =>
    buildPaymentBreakdown({
      ...plan,
      amount: '160000',
      contributions: ['160000', '0'],
      allocations: [plan.allocations[0], plan.allocations[0]],
    }),
  ).toThrow();
});
it('US-03-05: prévia adulterada ou incompatível falha fechada', async () => {
  const { validatePaymentPreview } = await import('@/domain/money/payments');
  for (const bad of [
    { ...plan, credits: ['24001', '-24001'] },
    {
      ...plan,
      allocations: [{ ...plan.allocations[0], financed: ['56001', '23999'] }],
      credits: ['23999', '-23999'],
    },
    { ...plan, paymentId: plan.transactionId },
    { ...plan, paymentVersion: 1 },
    { ...plan, accountType: 'BANK' },
    { ...plan, contributions: [80000, '0'] },
  ])
    expect(() => validatePaymentPreview(bad)).toThrow();
});
it('US-03-05: campos BRL/data aceitam zero e recusam diferença de centavo', async () => {
  const { paymentFields, reversalFields } = await import('@/domain/payment-fields');
  const fields = {
    date: '15/03/2044',
    contributions: ['800,00', '0,00'],
    expectedAmount: '80000',
    reason: 'Confirmar espécie sintética',
  };
  expect(paymentFields.parse(fields)).toMatchObject({
    date: '2044-03-15',
    contributions: ['80000', '0'],
  });
  expect(paymentFields.safeParse({ ...fields, contributions: ['799,99', '0'] }).success).toBe(
    false,
  );
  expect(paymentFields.safeParse({ ...fields, contributions: ['-1', '801'] }).success).toBe(false);
  expect(paymentFields.safeParse({ ...fields, expectedAmount: 'inválido' }).success).toBe(false);
  expect(paymentFields.safeParse({ ...fields, contributions: ['inválido', '0'] }).success).toBe(
    false,
  );
  expect(reversalFields.parse({ date: fields.date, reason: fields.reason }).date).toBe(
    '2044-03-15',
  );
});

it('US-08-02: histórico conserva entrada bancária completa e credita só a parte aplicada', async () => {
  const { buildPaymentBreakdown } = await import('@/domain/money/payments');
  const grouped = {
    ...plan,
    accountType: 'BANK',
    amount: '90000',
    contributions: ['80000', '10000'],
    pendingContributions: ['10000', '0'],
  };
  expect(buildPaymentBreakdown(grouped)).toMatchObject({
    amount: '90000',
    pendingContributions: ['10000', '0'],
    credits: ['14000', '-14000'],
  });
  expect(() =>
    buildPaymentBreakdown({ ...grouped, pendingContributions: ['0', '10001'] }),
  ).toThrow();
});
