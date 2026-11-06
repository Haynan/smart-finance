import { expect, it } from 'vitest';
import { allocate } from '@/domain/money/allocate';

const members: [string, string] = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
];
const pair = (period: string, a: string, b: string) =>
  members.map((memberId, index) => ({
    memberId,
    period,
    cents: index === 0 ? a : b,
    confirmed: true,
    version: 1,
  }));

it('US-03-02 / CT-01,03: renda é peso exato; percentual é apenas apresentação', async () => {
  const { resolveIncomeBasis, incomePercents } = await import('@/domain/money/income');
  const basis = resolveIncomeBasis('2026-11-01', members, pair('2026-11-01', '700000', '300000'));
  expect(basis).toMatchObject({
    status: 'confirmed',
    sourcePeriod: '2026-11-01',
    weights: ['700000', '300000'],
    versions: [1, 1],
  });
  expect(incomePercents(basis)).toEqual(['70,00%', '30,00%']);
  if (basis.status !== 'unavailable')
    expect(allocate(80000n, basis.weights.map(BigInt) as [bigint, bigint])).toEqual([
      56000n,
      24000n,
    ]);
  expect(
    incomePercents(resolveIncomeBasis('2026-11-01', members, pair('2026-11-01', '1', '2'))),
  ).toEqual(['33,33%', '66,67%']);
});

it('US-03-02 / CT-02: ausência, rascunho e zero não viram 50/50; um zero é permitido', async () => {
  const { resolveIncomeBasis, incomePercents } = await import('@/domain/money/income');
  expect(resolveIncomeBasis('2026-11-01', members, [])).toMatchObject({
    status: 'unavailable',
    reason: 'MISSING',
  });
  expect(resolveIncomeBasis('2026-11-01', members, pair('2026-11-01', '0', '0'))).toMatchObject({
    status: 'unavailable',
    reason: 'ZERO',
  });
  const draft = pair('2026-11-01', '700000', '300000');
  draft[1].confirmed = false;
  expect(resolveIncomeBasis('2026-11-01', members, draft)).toMatchObject({
    status: 'unavailable',
    reason: 'MISSING',
  });
  expect(incomePercents(resolveIncomeBasis('2026-11-01', members, []))).toBe(null);
  expect(
    incomePercents(resolveIncomeBasis('2026-11-01', members, pair('2026-11-01', '0', '300000'))),
  ).toEqual(['0,00%', '100,00%']);
});

it('US-03-02 / CT-08,48: projeção é explícita, vem do último par completo e snapshot é independente', async () => {
  const { resolveIncomeBasis } = await import('@/domain/money/income');
  const rows = [
    ...pair('2026-10-01', '700000', '300000'),
    ...pair('2026-12-01', '500000', '500000'),
  ];
  const snapshot = resolveIncomeBasis('2026-11-01', members, rows, true);
  expect(snapshot).toMatchObject({
    status: 'projection',
    sourcePeriod: '2026-10-01',
    weights: ['700000', '300000'],
  });
  rows[0].cents = '100000';
  expect(snapshot).toMatchObject({ weights: ['700000', '300000'] });
  expect(resolveIncomeBasis('2026-11-01', members, rows)).toMatchObject({
    status: 'unavailable',
    reason: 'MISSING',
  });
  expect(resolveIncomeBasis('2027-01-01', members, rows, true)).toMatchObject({
    status: 'projection',
    sourcePeriod: '2026-12-01',
  });
  expect(
    resolveIncomeBasis(
      '2027-01-01',
      members,
      [...pair('2026-10-01', '1', '1'), ...pair('2026-12-01', '0', '0')],
      true,
    ),
  ).toMatchObject({ status: 'unavailable', reason: 'ZERO' });
  const partial = pair('2026-12-01', '1', '1').slice(0, 1);
  expect(
    resolveIncomeBasis('2027-01-01', members, [...pair('2026-10-01', '7', '3'), ...partial], true),
  ).toMatchObject({ status: 'projection', sourcePeriod: '2026-10-01' });
  expect(resolveIncomeBasis('2027-01-01', members, [], true)).toMatchObject({
    status: 'unavailable',
    reason: 'MISSING',
  });
  expect(() => resolveIncomeBasis('2026-11-02', members, [])).toThrow();
  expect(() => resolveIncomeBasis('2026-11-01', [members[0], members[0]], [])).toThrow();
});

it('US-03-02: DTO monetário inválido falha sem lançar exceção ou aceitar pesos zero', async () => {
  const { incomeBasisSchema, incomeDataSchema } = await import('@/domain/money/income');
  const basis = {
    status: 'confirmed',
    period: '2026-11-01',
    sourcePeriod: '2026-11-01',
    weights: ['700000', '300000'],
    versions: [1, 1],
    members,
  };
  expect(incomeBasisSchema.safeParse(basis).success).toBe(true);
  for (const weights of [
    ['invalid', '1'],
    ['0', '0'],
    ['-1', '1'],
    ['1000000000000000', '1'],
  ]) {
    expect(() => incomeBasisSchema.safeParse({ ...basis, weights })).not.toThrow();
    expect(incomeBasisSchema.safeParse({ ...basis, weights }).success).toBe(false);
  }
  const income = pair('2026-11-01', '0', '300000')[0];
  expect(incomeDataSchema.safeParse(income).success).toBe(true);
  for (const cents of [1, null, '', '-1', '01', '1.0', '1e3', '1000000000000000'])
    expect(incomeDataSchema.safeParse({ ...income, cents }).success).toBe(false);
});

it('US-03-02: editor aceita zero explícito e exige renda e justificativa válidas', async () => {
  const { incomeFields } = await import('@/domain/income-fields');
  expect(incomeFields.parse({ amount: 'R$ 7.000,00', reason: '  Renda sintética  ' })).toEqual({
    amount: '700000',
    reason: 'Renda sintética',
  });
  expect(incomeFields.parse({ amount: '0', reason: 'Sem renda neste mês' }).amount).toBe('0');
  for (const amount of ['', '-1', '1.1', 'NaN', '1e3', '10.000.000.000.000,00'])
    expect(incomeFields.safeParse({ amount, reason: 'Renda sintética' }).success).toBe(false);
  for (const reason of ['  ', 'ab', 'a'.repeat(501)])
    expect(incomeFields.safeParse({ amount: '1', reason }).success).toBe(false);
});
