import { expect, it } from 'vitest';
import fc from 'fast-check';
import { resolveIncomeBasis } from '@/domain/money/income';
import { allocatePayment } from '@/domain/money/calculations';

const members: [string, string] = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
];
const period = '2026-11-01';
const rows = () =>
  members.map((memberId, index) => ({
    memberId,
    period,
    cents: index ? '300000' : '700000',
    confirmed: true,
    version: 1,
  }));
const basis = () => resolveIncomeBasis(period, members, rows());
const component = (cents: string, policy: object, kind = 'BASE') => ({
  description: 'Componente sintético',
  cents,
  kind,
  policy,
});
const purchase = (total: string, components: unknown[]) => ({
  description: 'Compra sintética',
  period,
  dueDate: '2026-11-15',
  total,
  components,
});

it('US-03-03: DTO aprovado não aceita renda indisponível como snapshot utilizável', async () => {
  const { approvalSchema, approvePurchase } = await import('@/domain/money/responsibility');
  const approved = approvePurchase(
    purchase('100', [component('100', { mode: 'HALF' })]),
    basis(),
    members,
  );
  expect(approvalSchema.safeParse(approved).success).toBe(true);
  expect(
    approvalSchema.safeParse({ ...approved, incomeBasis: resolveIncomeBasis(period, members, []) })
      .success,
  ).toBe(false);
});

it('US-03-03 / CT-01,04: seis modos conservam centavos e ordem estável', async () => {
  const { approvePurchase } = await import('@/domain/money/responsibility');
  const cases: [object, string, [string, string]][] = [
    [{ mode: 'PERSONAL_A' }, '101', ['101', '0']],
    [{ mode: 'PERSONAL_B' }, '101', ['0', '101']],
    [{ mode: 'HALF' }, '101', ['51', '50']],
    [{ mode: 'INCOME_RATIO' }, '80000', ['56000', '24000']],
    [{ mode: 'CUSTOM_PERCENT', points: ['2500', '7500'] }, '101', ['25', '76']],
    [{ mode: 'CUSTOM_AMOUNT', amounts: ['70', '31'] }, '101', ['70', '31']],
  ];
  for (const [policy, total, shares] of cases) {
    const result = approvePurchase(purchase(total, [component(total, policy)]), basis(), members);
    expect(result.shares).toEqual(shares);
    expect(result.components[0].shares).toEqual(shares);
    expect(result.components[0].snapshot.mode).toBe((policy as { mode: string }).mode);
  }
});

it('US-03-03 / CT-08: partes pessoais e compartilhadas guardam snapshot independente da renda futura', async () => {
  const { approvePurchase } = await import('@/domain/money/responsibility');
  const income = basis();
  const input = purchase('80000', [
    component('60000', { mode: 'INCOME_RATIO' }),
    component('20000', { mode: 'PERSONAL_B' }),
  ]);
  const result = approvePurchase(input, income, members);
  expect(result.shares).toEqual(['42000', '38000']);
  expect(result.incomeBasis).toMatchObject({ weights: ['700000', '300000'], versions: [1, 1] });
  if (income.status !== 'unavailable') income.weights[0] = '0';
  input.total = '1';
  expect(result.total).toBe('80000');
  expect(result.incomeBasis).toMatchObject({ weights: ['700000', '300000'] });
  expect(
    approvePurchase(purchase('1', [component('1', { mode: 'HALF' })]), income, members).incomeBasis,
  ).toBeNull();
});

it('US-03-03 / CT-47: desconto e encargo preservam seus responsáveis e o líquido financia pagamentos cumulativos', async () => {
  const { approvePurchase } = await import('@/domain/money/responsibility');
  const result = approvePurchase(
    purchase('900', [
      component('1000', { mode: 'HALF' }),
      component('100', { mode: 'PERSONAL_A' }, 'FEE'),
      component('200', { mode: 'PERSONAL_B' }, 'DISCOUNT'),
    ]),
    basis(),
    members,
  );
  expect(result.components.map((c) => c.signedCents)).toEqual(['1000', '100', '-200']);
  expect(result.components[2].shares).toEqual(['0', '-200']);
  expect(result.shares).toEqual(['600', '300']);
  const weights = result.shares.map(BigInt) as [bigint, bigint];
  const a = allocatePayment(0n, 1n, weights),
    b = allocatePayment(1n, 898n, weights),
    c = allocatePayment(899n, 1n, weights);
  expect([a[0] + b[0] + c[0], a[1] + b[1] + c[1]]).toEqual([600n, 300n]);
});

it('US-03-03: diferença de um centavo, percentuais inválidos e crédito líquido negativo impedem aprovação', async () => {
  const { approvePurchase } = await import('@/domain/money/responsibility');
  for (const input of [
    purchase('101', [component('100', { mode: 'HALF' })]),
    purchase('100', [component('100', { mode: 'CUSTOM_AMOUNT', amounts: ['50', '49'] })]),
    purchase('100', [component('100', { mode: 'CUSTOM_PERCENT', points: ['5000', '4999'] })]),
    purchase('100', [component('100', { mode: 'CUSTOM_PERCENT', points: ['5000', '5001'] })]),
    purchase('100', [component('100', { mode: 'CUSTOM_PERCENT', points: ['invalid', '10000'] })]),
    purchase('25', [
      component('100', { mode: 'HALF' }),
      component('75', { mode: 'PERSONAL_A' }, 'DISCOUNT'),
    ]),
    purchase('0', [component('1', { mode: 'HALF' }), component('1', { mode: 'HALF' }, 'DISCOUNT')]),
    purchase('1', []),
    purchase('1', [component('1', { mode: 'UNKNOWN' })]),
    purchase('1', [component('-1', { mode: 'HALF' })]),
    purchase('1', [component('0', { mode: 'HALF' })]),
    purchase('1', [component('1000000000000000', { mode: 'HALF' })]),
    purchase('1', [component('1', { mode: 'HALF' }, 'UNKNOWN')]),
    { ...purchase('1', [component('1', { mode: 'HALF' })]), dueDate: '2026-02-30' },
  ])
    expect(() => approvePurchase(input, basis(), members)).toThrow();
});

it('US-03-03 / CT-02,03,48: renda ausente bloqueia só proporcional; projeção mantém origem', async () => {
  const { approvePurchase } = await import('@/domain/money/responsibility');
  const missing = resolveIncomeBasis(period, members, []);
  expect(() =>
    approvePurchase(
      purchase('100', [component('100', { mode: 'INCOME_RATIO' })]),
      missing,
      members,
    ),
  ).toThrow();
  expect(
    approvePurchase(purchase('100', [component('100', { mode: 'HALF' })]), missing, members).shares,
  ).toEqual(['50', '50']);
  const zero = rows();
  zero[0].cents = '0';
  expect(
    approvePurchase(
      purchase('100', [component('100', { mode: 'INCOME_RATIO' })]),
      resolveIncomeBasis(period, members, zero),
      members,
    ).shares,
  ).toEqual(['0', '100']);
  const future = {
    ...purchase('100', [component('100', { mode: 'INCOME_RATIO' })]),
    period: '2026-12-01',
  };
  const projected = resolveIncomeBasis('2026-12-01', members, rows(), true);
  expect(approvePurchase(future, projected, members).incomeBasis).toMatchObject({
    status: 'projection',
    sourcePeriod: period,
  });
  expect(() => approvePurchase(future, basis(), members)).toThrow();
  expect(() =>
    approvePurchase(purchase('100', [component('100', { mode: 'INCOME_RATIO' })]), basis(), [
      members[1],
      members[0],
    ]),
  ).toThrow();
  expect(() =>
    approvePurchase(purchase('1', [component('1', { mode: 'HALF' })]), missing, [
      members[0],
      members[0],
    ]),
  ).toThrow();
});

it('US-03-03 / CT-04: propriedade de conservação para valores grandes e percentuais extremos', async () => {
  const { approvePurchase } = await import('@/domain/money/responsibility');
  fc.assert(
    fc.property(
      fc.bigInt({ min: 1n, max: 999999999999999n }),
      fc.integer({ min: 0, max: 10000 }),
      (total, points) => {
        const result = approvePurchase(
          purchase(total.toString(), [
            component(total.toString(), {
              mode: 'CUSTOM_PERCENT',
              points: [String(points), String(10000 - points)],
            }),
          ]),
          basis(),
          members,
        );
        expect(BigInt(result.shares[0]) + BigInt(result.shares[1])).toBe(total);
        expect(result.shares.every((value) => BigInt(value) >= 0n)).toBe(true);
      },
    ),
    { seed: 20261106, numRuns: 1000 },
  );
});
