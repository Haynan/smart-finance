import { expect, it } from 'vitest';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { allocate } from '@/domain/money/allocate';
import { installmentAmounts, reverseAllocation } from '@/domain/money/calculations';

const fixtures = JSON.parse(readFileSync('tests/fixtures/examples.json', 'utf8'));

it('US-03-05 / E01: contribuições menos responsabilidade geram 430 e o reembolso zera', async () => {
  const { contributionCredits, fundedResponsibility, settlementTransfer } =
    await import('@/domain/money/contributions');
  const example = fixtures.examples.find((value: { id: string }) => value.id === 'E01');
  const balance: [bigint, bigint] = [0n, 0n];
  for (const expense of example.expenses) {
    const amount = BigInt(expense.totalCents);
    const shares = allocate(amount, expense.weights.map(BigInt) as [bigint, bigint]);
    const funded = fundedResponsibility(amount, shares, [0n, 0n]);
    const paid: [bigint, bigint] = expense.paidBy === 'A' ? [amount, 0n] : [0n, amount];
    const credit = contributionCredits(paid, funded);
    balance[0] += credit[0];
    balance[1] += credit[1];
  }
  expect(balance).toEqual([BigInt(example.expectedSettlementToACents), -43000n]);
  // B entrega 430 a A: a contribuição de B substitui o recurso adiantado por A.
  const transfer = settlementTransfer(43000n, 1, balance);
  expect([balance[0] + transfer[0], balance[1] + transfer[1]]).toEqual([0n, 0n]);
});

it('US-03-05: reembolso respeita direção, saldo confirmado e soma zero', async () => {
  const { settlementTransfer } = await import('@/domain/money/contributions');
  expect(settlementTransfer(100n, 1, [43000n, -43000n])).toEqual([-100n, 100n]);
  expect(settlementTransfer(100n, 0, [-100n, 100n])).toEqual([100n, -100n]);
  expect(settlementTransfer(1n, 1, [10n ** 20n, -(10n ** 20n)])).toEqual([-1n, 1n]);
  for (const [amount, payer, balance] of [
    [0n, 1, [1n, -1n]],
    [-1n, 1, [1n, -1n]],
    [1n, 2, [1n, -1n]],
    [1n, 1, [2n, -1n]],
    [2n, 1, [1n, -1n]],
    [1n, 0, [1n, -1n]],
  ] as const)
    expect(() => settlementTransfer(amount, payer as 0 | 1, balance)).toThrow(RangeError);
});

it('US-03-05 / E06: empréstimo e aquisição financiada não adiantam recursos próprios', async () => {
  const { eligibleFunding, contributionCredits, fundedResponsibility } =
    await import('@/domain/money/contributions');
  const example = fixtures.examples.find((value: { id: string }) => value.id === 'E06');
  const amount = BigInt(example.loanCents);
  expect(eligibleFunding('LOAN_RECEIPT', amount, 0n)).toBe(0n);
  expect(eligibleFunding('LOAN_FUNDED_PURCHASE', amount, amount)).toBe(0n);
  expect(eligibleFunding('LOAN_FUNDED_PURCHASE', amount, 80000n)).toBe(40000n);
  const own = eligibleFunding('LOAN_REPAYMENT', amount, 0n);
  const approved = allocate(own, example.weights.map(BigInt) as [bigint, bigint]);
  expect(contributionCredits([own, 0n], fundedResponsibility(own, approved, [0n, 0n]))).toEqual([
    BigInt(example.expectedSettlementToACents),
    -36000n,
  ]);
});

it('US-03-05: bases de cartão e de terceiro são elegíveis somente no desembolso correspondente', async () => {
  const { eligibleFunding, fundingStageSchema } = await import('@/domain/money/contributions');
  for (const stage of fundingStageSchema.options) {
    const excluded = ['OWN_CARD_PURCHASE', 'THIRD_PARTY_ACQUISITION', 'LOAN_RECEIPT'].includes(
      stage,
    );
    expect(eligibleFunding(stage, 101n, 0n)).toBe(excluded ? 0n : 101n);
  }
  expect(() => eligibleFunding('CASH_PURCHASE', -1n, 0n)).toThrow();
  expect(() => eligibleFunding('LOAN_FUNDED_PURCHASE', 1n, -1n)).toThrow();
  expect(() => eligibleFunding('LOAN_FUNDED_PURCHASE', 1n, 2n)).toThrow();
  expect(() => eligibleFunding('CASH_PURCHASE', 2n, 1n)).toThrow();
  expect(() => eligibleFunding('desconhecido' as never, 1n, 0n)).toThrow();
});

it('US-03-05 / CT-47/53: pagamentos fracionados conservam o líquido de desconto e encargo', async () => {
  const { fundedResponsibility, contributionCredits } =
    await import('@/domain/money/contributions');
  const approved: [bigint, bigint] = [600n, 300n];
  const cumulative: [bigint, bigint] = [0n, 0n];
  for (const amount of [1n, 898n, 1n]) {
    const allocation = fundedResponsibility(amount, approved, cumulative);
    const credit = contributionCredits([amount, 0n], allocation);
    expect(credit[0] + credit[1]).toBe(0n);
    cumulative[0] += allocation[0];
    cumulative[1] += allocation[1];
  }
  expect(cumulative).toEqual(approved);
  expect(fundedResponsibility(0n, [0n, 0n], [0n, 0n])).toEqual([0n, 0n]);
});

it('US-03-05: reversão intermediária preserva snapshots e pagamento novo respeita saldos individuais', async () => {
  const { fundedResponsibility } = await import('@/domain/money/contributions');
  // Cinquenta créditos de B foram revertidos; os cinquenta rateios de A continuam válidos.
  expect(fundedResponsibility(1n, [50n, 50n], [50n, 0n])).toEqual([0n, 1n]);
  expect(fundedResponsibility(1n, [50n, 50n], [0n, 50n])).toEqual([1n, 0n]);
  expect(fundedResponsibility(50n, [50n, 50n], [50n, 0n])).toEqual([0n, 50n]);
  expect(fundedResponsibility(1n, [0n, 2n], [0n, 0n])).toEqual([0n, 1n]);
});

it('US-03-05: recusa contribuição sem conservação e alocação acima do devido', async () => {
  const { fundedResponsibility, contributionCredits } =
    await import('@/domain/money/contributions');
  for (const [amount, approved, used] of [
    [-1n, [1n, 1n], [0n, 0n]],
    [1n, [-1n, 1n], [0n, 0n]],
    [1n, [1n, -1n], [0n, 0n]],
    [1n, [1n, 1n], [-1n, 0n]],
    [1n, [1n, 1n], [0n, -1n]],
    [1n, [1n, 1n], [2n, 0n]],
    [1n, [1n, 1n], [0n, 2n]],
    [3n, [1n, 1n], [0n, 0n]],
  ] as const)
    expect(() => fundedResponsibility(amount, approved, used)).toThrow(RangeError);
  for (const [paid, responsibility] of [
    [
      [-1n, 1n],
      [0n, 0n],
    ],
    [
      [0n, -1n],
      [0n, 0n],
    ],
    [
      [0n, 0n],
      [-1n, 1n],
    ],
    [
      [0n, 0n],
      [0n, -1n],
    ],
    [
      [1n, 0n],
      [0n, 0n],
    ],
  ] as const)
    expect(() => contributionCredits(paid, responsibility)).toThrow(RangeError);
});

it('US-03-05: propriedades de soma zero, fracionamento, saldo e reversão usam seed fixa', async () => {
  const { fundedResponsibility, contributionCredits } =
    await import('@/domain/money/contributions');
  fc.assert(
    fc.property(
      fc.bigInt({ min: 0n, max: 999999999999999n }),
      fc.bigInt({ min: 0n, max: 999999999999999n }),
      fc.integer({ min: 1, max: 30 }),
      fc.bigInt({ min: 0n, max: 1000000n }),
      (a, b, count, seed) => {
        const approved: [bigint, bigint] = [a, b];
        const paid: [bigint, bigint] = [0n, 0n];
        for (const value of installmentAmounts(a + b, count)) {
          const part = fundedResponsibility(value, approved, paid);
          expect(part.every((x) => x >= 0n)).toBe(true);
          expect(part[0] + part[1]).toBe(value);
          paid[0] += part[0];
          paid[1] += part[1];
          const credit = contributionCredits([value, 0n], part);
          expect(credit[0] + credit[1]).toBe(0n);
          expect(reverseAllocation(reverseAllocation(credit))).toEqual(credit);
        }
        expect(paid).toEqual(approved);
        const used: [bigint, bigint] = [a ? seed % (a + 1n) : 0n, b ? seed % (b + 1n) : 0n];
        const remaining = a + b - used[0] - used[1];
        const value = remaining ? seed % (remaining + 1n) : 0n;
        const part = fundedResponsibility(value, approved, used);
        expect(part[0] + part[1]).toBe(value);
        expect(part[0]).toBeGreaterThanOrEqual(0n);
        expect(part[1]).toBeGreaterThanOrEqual(0n);
        expect(part[0] + used[0]).toBeLessThanOrEqual(a);
        expect(part[1] + used[1]).toBeLessThanOrEqual(b);
        const last = fundedResponsibility(remaining, approved, used);
        expect([last[0] + used[0], last[1] + used[1]]).toEqual(approved);
      },
    ),
    { seed: 20261106, numRuns: 1000 },
  );
});

it('exclui do acerto o pagamento e as cotas financiadas com a mesma origem', async () => {
  const { fundedPaymentCredits } = await import('@/domain/money/contributions');
  const gross = [120_000n, 0n] as const;
  const approved = [84_000n, 36_000n] as const;
  expect(
    fundedPaymentCredits(gross, approved, {
      contributions: ['120000', '0'],
      responsibility: ['84000', '36000'],
    }),
  ).toEqual([0n, 0n]);
  expect(
    fundedPaymentCredits(gross, approved, {
      contributions: ['60000', '0'],
      responsibility: ['42000', '18000'],
    }),
  ).toEqual([18_000n, -18_000n]);
  expect(() =>
    fundedPaymentCredits(gross, approved, {
      contributions: ['60001', '0'],
      responsibility: ['42000', '18000'],
    }),
  ).toThrow(RangeError);
  expect(() =>
    fundedPaymentCredits(gross, approved, {
      contributions: ['0', '60000'],
      responsibility: ['42000', '18000'],
    }),
  ).toThrow(RangeError);
});
