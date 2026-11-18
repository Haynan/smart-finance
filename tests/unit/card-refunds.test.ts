import fc from 'fast-check';
import { expect, it } from 'vitest';
import { MAX_CENTS } from '@/domain/money/amount';
import { allocateCardRefund } from '@/domain/money/card-refunds';

type Pair = readonly [bigint, bigint];

function originalComponents(...pairs: Pair[]) {
  return pairs.map((original) => ({ original, reversed: [0n, 0n] as [bigint, bigint] }));
}

it('FIN-45: inverts the frozen component shares of a partial refund, including its discount', () => {
  const original = originalComponents([7000n, 3000n], [0n, 1000n], [-1000n, 0n]);

  expect(allocateCardRefund(2500n, original)).toEqual({
    shares: [-1500n, -1000n],
    components: [
      { cents: -2500n, shares: [-1750n, -750n] },
      { cents: -250n, shares: [0n, -250n] },
      { cents: 250n, shares: [250n, 0n] },
    ],
  });
  expect(original.every(({ reversed }) => reversed.every((value) => value === 0n))).toBe(true);
});

it('preserves the original net share at one cent and balances the final cumulative reversal', () => {
  const original = originalComponents([7000n, 3000n], [0n, 1000n], [-1000n, 0n]);
  const oneShot = allocateCardRefund(10000n, original);
  expect(oneShot).toEqual({
    shares: [-6000n, -4000n],
    components: [
      { cents: -10000n, shares: [-7000n, -3000n] },
      { cents: -1000n, shares: [0n, -1000n] },
      { cents: 1000n, shares: [1000n, 0n] },
    ],
  });

  for (const amount of [1n, 2499n, 1n, 7499n]) {
    const refund = allocateCardRefund(amount, original);
    if (amount === 1n) expect(refund.shares).toEqual([-1n, 0n]);
    refund.components.forEach(({ shares }, i) => {
      original[i].reversed[0] += shares[0];
      original[i].reversed[1] += shares[1];
    });
  }
  expect(original.map(({ reversed }) => reversed)).toEqual(oneShot.components.map((c) => c.shares));
});

it('uses frozen member order for a one-cent tie', () => {
  expect(allocateCardRefund(1n, originalComponents([1n, 1n]))).toEqual({
    shares: [-1n, 0n],
    components: [{ cents: -1n, shares: [-1n, 0n] }],
  });
});

it('reverses components for a member with zero net responsibility without assigning a net share', () => {
  expect(allocateCardRefund(1n, originalComponents([2n, 2n], [-2n, 0n]))).toEqual({
    shares: [0n, -1n],
    components: [
      { cents: -2n, shares: [-1n, -1n] },
      { cents: 1n, shares: [1n, 0n] },
    ],
  });
});

it('preserves earlier component reversals when Alabama would claw back cents', () => {
  const components = originalComponents(
    [1500n, 0n],
    [1500n, 0n],
    [900n, 0n],
    [500n, 0n],
    [500n, 0n],
    [200n, 0n],
  );
  [-7n, -7n, -4n, -3n, -3n, -1n].forEach((value, i) => (components[i].reversed[0] = value));

  const refund = allocateCardRefund(1n, components);
  expect(refund.shares).toEqual([-1n, 0n]);
  expect(refund.components.map(({ cents }) => cents)).toEqual([-1n, 0n, 0n, 0n, 0n, 0n]);
});

it('uses exact arithmetic when gross group deltas exceed the maximum net amount', () => {
  const original = originalComponents(
    [MAX_CENTS, 0n],
    [MAX_CENTS, 0n],
    [MAX_CENTS, 0n],
    [-MAX_CENTS, 0n],
    [-MAX_CENTS, 0n],
  );
  const amount = 500000000000000n;
  const partial = allocateCardRefund(amount, original);
  expect(partial.shares).toEqual([-amount, 0n]);
  expect(partial.components.map(({ cents }) => cents)).toEqual([
    -amount,
    -amount,
    -amount,
    amount,
    amount,
  ]);

  expect(allocateCardRefund(MAX_CENTS, original).components.map(({ cents }) => cents)).toEqual([
    -MAX_CENTS,
    -MAX_CENTS,
    -MAX_CENTS,
    MAX_CENTS,
    MAX_CENTS,
  ]);
});

it('rejects invalid use of the signed original and remaining component capacities', () => {
  type Targets = Parameters<typeof allocateCardRefund>[1];
  const original = originalComponents([2n, 0n]);
  const invalid = [
    [0n, original],
    [-1n, original],
    [1 as unknown as bigint, original],
    [MAX_CENTS + 1n, original],
    [1n, []],
    [1n, null as unknown as Targets],
    [1n, originalComponents(...Array<Pair>(101).fill([1n, 0n]))],
    [1n, Array(1) as Targets],
    [1n, originalComponents([1n] as unknown as Pair)],
    [1n, originalComponents([1n, -1n])],
    [1n, originalComponents([-1n, 1n])],
    [1n, originalComponents([0n, 0n])],
    [1n, originalComponents([MAX_CENTS + 1n, 0n])],
    [1n, originalComponents([MAX_CENTS, 1n])],
    [1n, originalComponents([-MAX_CENTS, -1n], [MAX_CENTS, 0n], [1n, 0n])],
    [1n, originalComponents([MAX_CENTS, 0n], [1n, 0n])],
    [1n, originalComponents([1n, 3n], [-2n, 0n])],
    [1n, originalComponents([3n, 1n], [0n, -2n])],
    [1n, originalComponents([-1n, 0n])],
    [1n, [{ original: [2n, 0n], reversed: null }] as unknown as Targets],
    [1n, [{ original: [2n, 1n], reversed: [1n, 0n] }]],
    [1n, [{ original: [2n, 1n], reversed: [-3n, 0n] }]],
    [
      1n,
      [
        { original: [2n, 1n], reversed: [0n, 0n] },
        { original: [-1n, 0n], reversed: [-1n, 0n] },
      ],
    ],
    [
      1n,
      [
        { original: [3n, 3n], reversed: [0n, 0n] },
        { original: [-2n, 0n], reversed: [1n, 0n] },
      ],
    ],
    [2n, [{ original: [2n, 0n], reversed: [-1n, 0n] }]],
  ] as const;

  for (const [amount, components] of invalid) {
    expect(() => allocateCardRefund(amount, components)).toThrow(RangeError);
  }
});

it('rejects prior signed reversals whose net share or discount group differs from the approved prefix', () => {
  expect(() =>
    allocateCardRefund(1n, [
      { original: [2n, 2n], reversed: [-1n, 0n] },
      { original: [-1n, 0n], reversed: [0n, 0n] },
    ]),
  ).toThrow(RangeError);

  expect(() =>
    allocateCardRefund(1n, [
      { original: [3n, 3n], reversed: [-1n, -1n] },
      { original: [-2n, 0n], reversed: [0n, 0n] },
    ]),
  ).toThrow(RangeError);
});

it('conserves each signed delta and reverses the complete original after arbitrary first fractions', () => {
  const cents = fc.bigInt({ min: 1n, max: 10n ** 12n });
  fc.assert(
    fc.property(
      fc.array(fc.tuple(cents, cents), { minLength: 1, maxLength: 20 }),
      cents,
      (pairs, seed) => {
        const sum = pairs.reduce(([a, b], [aa, bb]) => [a + aa, b + bb], [0n, 0n]);
        const discount = (seed % sum[0]) + 1n;
        const total = sum[0] + sum[1] - discount;
        const original = originalComponents(...pairs, [-discount, 0n]);
        const first = (seed % total) + 1n;
        for (const amount of [first, total - first]) {
          if (amount === 0n) continue;
          const refund = allocateCardRefund(amount, original);
          expect(refund.shares[0] + refund.shares[1]).toBe(-amount);
          refund.components.forEach(({ cents, shares }, i) => {
            expect(shares[0] + shares[1]).toBe(cents);
            original[i].reversed.forEach((used, member) => {
              const source = original[i].original[member];
              const delta = shares[member];
              expect(source * delta).toBeLessThanOrEqual(0n);
              expect(source === 0n || (source + used + delta) * source >= 0n).toBe(true);
              original[i].reversed[member] += delta;
            });
          });
        }
        expect(original.map(({ reversed }) => reversed)).toEqual(
          original.map(({ original }) => original.map((share) => -share)),
        );
      },
    ),
    { seed: 20261118, numRuns: 300 },
  );
});
