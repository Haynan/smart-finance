import { expect, it } from 'vitest';
import { previewCardPurchasePlan } from '@/domain/card-purchase-plans';
import { resolveIncomeBasis } from '@/domain/money/income';

const members = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
] as const;
const contractPeriod = '2026-11-01';
const plan = {
  accountId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  categoryId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  description: 'Compra sintética',
  contractDate: '2026-11-20',
  totalCents: '100000',
  installmentCount: 3,
  firstPeriod: '2026-12-01',
  firstDueDate: '2026-12-31',
  responsibility: { mode: 'HALF' },
};
const missingIncome = resolveIncomeBasis(contractPeriod, members, []);
const incomes = [
  { period: '2026-10-01', weights: ['400000', '600000'] },
  { period: contractPeriod, weights: ['700000', '300000'] },
  { period: plan.firstPeriod, weights: ['500000', '500000'] },
].flatMap(({ period, weights }) =>
  members.map((memberId, index) => ({
    memberId,
    period,
    cents: weights[index],
    confirmed: true,
    version: index + 1,
  })),
);

it('CT-05: conserva o total contratado com resíduos nas últimas parcelas e shares cumulativos', () => {
  const result = previewCardPurchasePlan(plan, missingIncome, members);
  expect(result.approval.shares).toEqual(['50000', '50000']);
  expect(
    result.occurrences.map(({ sequence, approval }) => [sequence, approval.total, approval.shares]),
  ).toEqual([
    [1, '33333', ['16667', '16666']],
    [2, '33333', ['16666', '16667']],
    [3, '33334', ['16667', '16667']],
  ]);
  expect(result.occurrences[1].approval.components).toEqual([
    {
      categoryId: plan.categoryId,
      description: plan.description,
      kind: 'BASE',
      cents: '33333',
      signedCents: '33333',
      policy: { mode: 'HALF' },
      shares: ['16666', '16667'],
      snapshot: { mode: 'HALF', weights: ['1', '1'] },
    },
  ]);
});

it('CT-07: gera exatamente seis parcelas de 200 com competência e vencimento ancorados separadamente', () => {
  const result = previewCardPurchasePlan(
    { ...plan, totalCents: '120000', installmentCount: 6, firstDueDate: '2027-01-31' },
    missingIncome,
    members,
  );
  expect(
    result.occurrences.map(({ approval }) => [approval.period, approval.dueDate, approval.total]),
  ).toEqual([
    ['2026-12-01', '2027-01-31', '20000'],
    ['2027-01-01', '2027-02-28', '20000'],
    ['2027-02-01', '2027-03-31', '20000'],
    ['2027-03-01', '2027-04-30', '20000'],
    ['2027-04-01', '2027-05-31', '20000'],
    ['2027-05-01', '2027-06-30', '20000'],
  ]);
  const dayTen = previewCardPurchasePlan(
    { ...plan, totalCents: '120000', installmentCount: 6, firstDueDate: '2026-12-10' },
    missingIncome,
    members,
  );
  expect(dayTen.occurrences).toHaveLength(6);
  expect(dayTen.occurrences.at(-1)?.approval.dueDate).toBe('2027-05-10');
});

it('CT-08: usa somente a renda confirmada do mês da contratação em todas as competências', () => {
  const input = { ...plan, responsibility: { mode: 'INCOME_RATIO' } };
  const basis = resolveIncomeBasis(contractPeriod, members, incomes);
  const result = previewCardPurchasePlan(input, basis, members);
  expect(result.contractPeriod).toBe(contractPeriod);
  expect(result.approval.shares).toEqual(['70000', '30000']);
  expect(result.occurrences.map(({ approval }) => approval.shares)).toEqual([
    ['23333', '10000'],
    ['23333', '10000'],
    ['23334', '10000'],
  ]);
  for (const { approval } of result.occurrences) {
    expect(approval.period).not.toBe(contractPeriod);
    expect(approval.contract).toEqual({ kind: 'CARD_PURCHASE', contractDate: plan.contractDate });
    expect(approval.incomeBasis).toMatchObject({
      period: contractPeriod,
      sourcePeriod: contractPeriod,
      status: 'confirmed',
      weights: ['700000', '300000'],
      versions: [1, 2],
      members,
    });
  }
  const changedFutureIncome = incomes.map((row) =>
    row.period === plan.firstPeriod ? { ...row, cents: '10000', version: row.version + 1 } : row,
  );
  expect(JSON.parse(JSON.stringify(result))).toEqual(
    previewCardPurchasePlan(
      input,
      resolveIncomeBasis(contractPeriod, members, changedFutureIncome),
      members,
    ),
  );
});

it('rejeita renda indisponível, zerada, projetada ou de outra competência ou integrante', () => {
  const input = { ...plan, responsibility: { mode: 'INCOME_RATIO' } };
  const basis = resolveIncomeBasis(contractPeriod, members, incomes);
  const otherMonths = incomes.filter((row) => row.period !== contractPeriod);
  for (const invalidBasis of [
    resolveIncomeBasis(contractPeriod, members, otherMonths),
    resolveIncomeBasis(contractPeriod, members, otherMonths, true),
    resolveIncomeBasis(plan.firstPeriod, members, incomes),
    resolveIncomeBasis(
      contractPeriod,
      members,
      incomes.map((row) => ({ ...row, cents: '0' })),
    ),
    resolveIncomeBasis(contractPeriod, [members[1], members[0]], incomes),
    { ...basis, sourcePeriod: '2026-10-01' },
  ]) {
    expect(() => previewCardPurchasePlan(input, invalidBasis, members)).toThrow();
  }
});

it('preserva os pesos exatos do percentual e da renda, mesmo quando o total aprovado arredonda', () => {
  for (const responsibility of [
    { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] },
    { mode: 'INCOME_RATIO' },
  ]) {
    const result = previewCardPurchasePlan(
      { ...plan, totalCents: '5', installmentCount: 2, responsibility },
      resolveIncomeBasis(contractPeriod, members, incomes),
      members,
    );
    expect(result.approval.shares).toEqual(['4', '1']);
    expect(result.occurrences.map(({ approval }) => approval.shares)).toEqual([
      ['1', '1'],
      ['3', '0'],
    ]);
  }
});

it('usa valores personalizados no contrato e conserva o rateio acumulado por integrante', () => {
  const responsibility = { mode: 'CUSTOM_AMOUNT', amounts: ['4', '1'] };
  const result = previewCardPurchasePlan(
    { ...plan, totalCents: '5', installmentCount: 2, responsibility },
    missingIncome,
    members,
  );
  expect(result.approval.components[0].policy).toEqual(responsibility);
  expect(result.occurrences.map(({ approval }) => approval.shares)).toEqual([
    ['2', '0'],
    ['2', '1'],
  ]);
  expect(result.occurrences[1].approval.components[0]).toMatchObject({
    policy: { mode: 'CUSTOM_AMOUNT', amounts: ['2', '1'] },
    snapshot: { mode: 'CUSTOM_AMOUNT', weights: ['4', '1'] },
  });
});

it.each([
  [{ mode: 'PERSONAL_A' }, ['2', '0']],
  [{ mode: 'PERSONAL_B' }, ['0', '2']],
])('conserva a política pessoal $mode nas parcelas', (responsibility, shares) => {
  const result = previewCardPurchasePlan(
    { ...plan, totalCents: '6', responsibility },
    missingIncome,
    members,
  );
  expect(result.occurrences.map(({ approval }) => approval.shares)).toEqual([
    shares,
    shares,
    shares,
  ]);
  expect(result.occurrences[0].approval.incomeBasis).toBeNull();
});

it('rejeita entrada inválida sem gerar parcelas de zero centavo ou extrapolar o calendário', () => {
  for (const invalid of [
    { accountId: 'cartao' },
    { categoryId: null },
    { contractDate: undefined },
    { contractDate: '0000-11-20' },
    { contractDate: '2026-02-29' },
    { firstPeriod: '2026-12-31' },
    { firstPeriod: '9999-12-01' },
    { firstDueDate: '9999-12-31' },
    { installmentCount: 0 },
    { installmentCount: 1201 },
    { installmentCount: 2.5 },
    { installmentCount: '3' },
    { totalCents: '2' },
    { totalCents: '0' },
    { totalCents: '-3' },
    { totalCents: '3.1' },
    { totalCents: '1e5' },
    { totalCents: '1000000000000000' },
    { totalCents: 100000 },
    { responsibility: { mode: 'CUSTOM_AMOUNT', amounts: ['4', '1'] } },
    { responsibility: { mode: 'CUSTOM_PERCENT', points: ['7000', '1000'] } },
    { previewDisguisedAsInput: true },
  ]) {
    expect(() =>
      previewCardPurchasePlan({ ...plan, ...invalid }, missingIncome, members),
    ).toThrow();
  }
});

it('aceita os limites válidos de valor exato e de número finito de parcelas', () => {
  const max = previewCardPurchasePlan(
    { ...plan, totalCents: '999999999999999', installmentCount: 1 },
    missingIncome,
    members,
  );
  expect(max.occurrences[0].approval.shares).toEqual(['500000000000000', '499999999999999']);
  const count = previewCardPurchasePlan(
    { ...plan, totalCents: '1200', installmentCount: 1200 },
    missingIncome,
    members,
  );
  expect(count.occurrences).toHaveLength(1200);
  expect(count.occurrences.at(-1)).toMatchObject({
    sequence: 1200,
    approval: { total: '1', period: '2126-11-01', dueDate: '2126-11-30', shares: ['0', '1'] },
  });
});
