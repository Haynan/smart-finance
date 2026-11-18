import fc from 'fast-check';
import { expect, it } from 'vitest';
import { MAX_CENTS } from '@/domain/money/amount';
import {
  allocateCardPayment,
  cardPaymentContributions,
} from '@/domain/money/card-payment-allocation';

function base(capacities: bigint[], used = capacities.map(() => 0n)) {
  return capacities.map((capacity, i) => ({ capacity, used: used[i] }));
}

it('CT-53: successive cents follow the cumulative target and full payment clears each balance', () => {
  const capacities = [300n, 300n, 400n];
  const targets = base(capacities);
  const parts = [1n, 1n, 997n, 1n].map((amount) => {
    const paid = allocateCardPayment(amount, targets);
    targets.forEach((target, i) => (target.used += paid[i]));
    return paid;
  });

  expect(parts).toEqual([
    [0n, 0n, 1n],
    [1n, 0n, 0n],
    [299n, 300n, 398n],
    [0n, 0n, 1n],
  ]);
  expect(targets.map(({ used }) => used)).toEqual(allocateCardPayment(1000n, base(capacities)));
});

it('preserves past allocations when Alabama reduces parts of the cumulative target', () => {
  const targets = base([1500n, 1500n, 900n, 500n, 500n, 200n], [7n, 7n, 4n, 3n, 3n, 1n]);

  expect(allocateCardPayment(1n, targets)).toEqual([1n, 0n, 0n, 0n, 0n, 0n]);
});

it('starts the next default on the true remaining balances after an explicit override', () => {
  // An explicit payment of 80/0 against a 100/100 bill leaves 20/100 for the new base.
  expect(allocateCardPayment(60n, base([20n, 100n]))).toEqual([10n, 50n]);
});

it('uses all targets and exact products for the largest supported payment', () => {
  expect(allocateCardPayment(MAX_CENTS, base([MAX_CENTS, MAX_CENTS - 1n, 1n]))).toEqual([
    500000000000000n,
    499999999999999n,
    0n,
  ]);
  expect(allocateCardPayment(121n, base(Array<bigint>(121).fill(10n)))).toEqual(
    Array<bigint>(121).fill(1n),
  );
});

it('conserves the payment and respects every capacity with prior allocations', () => {
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.bigInt({ min: 0n, max: 10n ** 8n }), fc.nat()), {
        minLength: 1,
        maxLength: 150,
      }),
      fc.nat(),
      (values, seed) => {
        const targets = values.map(([capacity, used]) => ({
          capacity,
          used: BigInt(used) % (capacity + 1n),
        }));
        const available = targets.reduce((sum, { capacity, used }) => sum + capacity - used, 0n);
        if (available === 0n) return;
        const payment = 1n + (BigInt(seed) % available);
        const paid = allocateCardPayment(payment, targets);
        expect(paid.reduce((sum, value) => sum + value, 0n)).toBe(payment);
        expect(paid).toHaveLength(values.length);
        paid.forEach((value, i) => {
          expect(value).toBeGreaterThanOrEqual(0n);
          expect(value + targets[i].used).toBeLessThanOrEqual(targets[i].capacity);
        });
      },
    ),
    { seed: 20261118, numRuns: 300 },
  );
});

it('rejects malformed bases, invalid cents and payments beyond the available balance', () => {
  type Targets = Parameters<typeof allocateCardPayment>[1];
  const invalid = [
    [0n, base([10n])],
    [-1n, base([10n])],
    [MAX_CENTS + 1n, base([MAX_CENTS, 1n])],
    [1 as unknown as bigint, base([10n])],
    [1n, []],
    [1n, null as unknown as Targets],
    [1n, Array(1) as Targets],
    [1n, [{ capacity: 1n }] as unknown as Targets],
    [1n, base([-1n])],
    [1n, base([MAX_CENTS + 1n])],
    [1n, base([1n], [-1n])],
    [1n, base([1n], [2n])],
    [2n, base([2n], [1n])],
  ] as const;

  for (const [payment, targets] of invalid) {
    expect(() => allocateCardPayment(payment, targets)).toThrow(RangeError);
  }
});

it('CT-25/27: resolving an unclassified item applies its reserved cash without another payment', () => {
  const [personalA, unclassified] = allocateCardPayment(10000n, base([10000n, 10000n]));
  const contributions = [10000n, 0n] as const;
  const before = cardPaymentContributions(contributions, [personalA, 0n]);
  expect(before).toEqual({ applied: [5000n, 0n], pending: [5000n, 0n], credits: [0n, 0n] });

  expect(
    cardPaymentContributions(contributions, [personalA, unclassified], before.applied),
  ).toEqual({ applied: [10000n, 0n], pending: [0n, 0n], credits: [5000n, -5000n] });
});

it('CT-27: splits funded and pending contributions by the actual amounts paid', () => {
  expect(cardPaymentContributions([7001n, 2999n], [3000n, 3501n])).toEqual({
    applied: [4551n, 1950n],
    pending: [2450n, 1049n],
    credits: [1551n, -1551n],
  });
});

it('keeps both contributions pending when there is no funded responsibility', () => {
  expect(cardPaymentContributions([40n, 60n], [0n, 0n])).toEqual({
    applied: [0n, 0n],
    pending: [40n, 60n],
    credits: [0n, 0n],
  });
});

it('resolution preserves previously applied amounts even when the cumulative target differs', () => {
  expect(cardPaymentContributions([5n, 5n], [3n, 2n], [4n, 0n])).toEqual({
    applied: [4n, 1n],
    pending: [1n, 4n],
    credits: [1n, -1n],
  });
});

it('rejects invalid contribution pairs or resolution outside the previous and paid amounts', () => {
  type Pair = Parameters<typeof cardPaymentContributions>[0];
  const invalid = [
    [
      [0n, 0n],
      [0n, 0n],
    ],
    [
      [-1n, 2n],
      [1n, 0n],
    ],
    [
      [1n, 1n],
      [-1n, 2n],
    ],
    [
      [1n, 1n],
      [0n, 3n],
    ],
    [
      [MAX_CENTS, 1n],
      [0n, 0n],
    ],
    [[1, 1n] as unknown as Pair, [1n, 0n]],
    [[1n, 1n, 1n] as unknown as Pair, [1n, 0n]],
    [[1n, 1n], [1n] as unknown as Pair],
    [
      [1n, 1n],
      [1n, 0n],
      [0n, -1n],
    ],
    [
      [1n, 1n],
      [1n, 1n],
      [0n, 2n],
    ],
    [
      [1n, 1n],
      [0n, 1n],
      [1n, 1n],
    ],
  ] as const;

  for (const [paid, responsibility, previous] of invalid) {
    expect(() => cardPaymentContributions(paid, responsibility, previous)).toThrow(RangeError);
  }
});
