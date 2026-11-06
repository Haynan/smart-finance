import { expect, it } from 'vitest';
import fc from 'fast-check';
import Decimal from 'decimal.js';
import { parseBRL, MAX_CENTS } from '@/domain/money/format';
import { allocate } from '@/domain/money/allocate';

it('US-03-01: configuração Decimal de outro consumidor não arredonda dinheiro', () => {
  const precision = Decimal.precision;
  try {
    Decimal.set({ precision: 2 });
    expect(parseBRL('1.234,56')).toBe('123456');
  } finally {
    Decimal.set({ precision });
  }
});

it('US-03-01: decimal externo e DTO são exatos e rejeitam parsing ambíguo/overflow', async () => {
  const { decimalToCents, centsValue } = await import('@/domain/money/amount');
  expect(decimalToCents('1234.56')).toBe('123456');
  expect(decimalToCents('-0.01')).toBe('-1');
  expect(decimalToCents('-0')).toBe('0');
  expect(centsValue(MAX_CENTS.toString())).toBe(MAX_CENTS);
  expect(centsValue((-MAX_CENTS).toString())).toBe(-MAX_CENTS);
  for (const raw of [
    '',
    '1,23',
    '1.234,56',
    '1e3',
    '1.001',
    'Infinity',
    ' 1.00',
    '1'.repeat(33),
    '10000000000000',
    1 as unknown as string,
  ])
    expect(() => decimalToCents(raw)).toThrow();
  for (const raw of [
    '',
    '1.2',
    '1e3',
    (MAX_CENTS + 1n).toString(),
    (-MAX_CENTS - 1n).toString(),
    '1'.repeat(17),
    1 as unknown as string,
  ])
    expect(() => centsValue(raw)).toThrow();
  fc.assert(
    fc.property(fc.bigInt({ min: -MAX_CENTS, max: MAX_CENTS }), (value) => {
      const sign = value < 0n ? '-' : '';
      const absolute = value < 0n ? -value : value;
      expect(
        decimalToCents(
          `${sign}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`,
        ),
      ).toBe(value.toString());
    }),
    { seed: 20261106, numRuns: 1000 },
  );
});

it('US-03-01 / FIN-01,07: consolidado rejeita moeda estrangeira e ausência, não fabrica conversão', async () => {
  const { sumBRL } = await import('@/domain/money/calculations');
  expect(sumBRL([])).toBe('0');
  expect(
    sumBRL([
      { currency: 'BRL', cents: MAX_CENTS.toString() },
      { currency: 'BRL', cents: MAX_CENTS.toString() },
    ]),
  ).toBe((2n * MAX_CENTS).toString());
  expect(
    sumBRL([
      { currency: 'BRL', cents: '100' },
      { currency: 'BRL', cents: '-1' },
    ]),
  ).toBe('99');
  for (const value of [
    { currency: 'USD', cents: '100' },
    { currency: 'BRL', cents: null },
    { currency: 'BRL', cents: '1.1' },
  ])
    expect(() => sumBRL([value])).toThrow();
});

it('US-03-01 / CT-05: centavos residuais ficam nas últimas parcelas', async () => {
  const { installmentAmounts } = await import('@/domain/money/calculations');
  expect(installmentAmounts(100000n, 3)).toEqual([33333n, 33333n, 33334n]);
  expect(installmentAmounts(2n, 3)).toEqual([0n, 1n, 1n]);
  expect(installmentAmounts(0n, 1)).toEqual([0n]);
  expect(installmentAmounts(1200n, 1200)).toHaveLength(1200);
  expect(() => installmentAmounts(-1n, 3)).toThrow();
  for (const count of [0, -1, 1.5, 1201, NaN, Infinity])
    expect(() => installmentAmounts(1n, count)).toThrow();
  fc.assert(
    fc.property(
      fc.bigInt({ min: 0n, max: 10n ** 20n }),
      fc.integer({ min: 1, max: 50 }),
      (total, count) => {
        const values = installmentAmounts(total, count);
        expect(values.reduce((sum, value) => sum + value, 0n)).toBe(total);
        expect(values).toHaveLength(count);
        expect(
          values.every(
            (value, index) => value >= 0n && (index === 0 || value >= values[index - 1]),
          ),
        ).toBe(true);
        expect(values.at(-1)! - values[0]).toBeLessThanOrEqual(1n);
      },
    ),
    { seed: 20261106, numRuns: 1000 },
  );
});

it('US-03-01 / CT-53: pagamento cumulativo conserva resultado e reversão usa snapshot original', async () => {
  const { installmentAmounts, allocatePayment, reverseAllocation } =
    await import('@/domain/money/calculations');
  const original = allocate(5n, [7n, 3n]);
  expect(reverseAllocation(original)).toEqual([-4n, -1n]);
  expect(original).toEqual([4n, 1n]);
  expect(reverseAllocation(reverseAllocation(original))).toEqual(original);
  expect(allocatePayment(0n, 0n, [1n, 1n])).toEqual([0n, 0n]);
  expect(() => allocatePayment(-1n, 1n, [1n, 1n])).toThrow();
  expect(() => allocatePayment(1n, -1n, [1n, 1n])).toThrow();
  expect(() => allocatePayment(0n, 1n, [0n, 0n])).toThrow();
  fc.assert(
    fc.property(
      fc.bigInt({ min: 0n, max: 10n ** 20n }),
      fc.integer({ min: 1, max: 30 }),
      fc.bigInt({ min: 1n, max: 1000000n }),
      fc.bigInt({ min: 0n, max: 1000000n }),
      (total, count, a, b) => {
        let paid = 0n;
        const accumulated = [0n, 0n];
        for (const payment of installmentAmounts(total, count)) {
          const shares = allocatePayment(paid, payment, [a, b]);
          expect(shares.every((value) => value >= 0n)).toBe(true);
          accumulated[0] += shares[0];
          accumulated[1] += shares[1];
          paid += payment;
        }
        expect(accumulated).toEqual(allocate(total, [a, b]));
        expect(reverseAllocation(reverseAllocation(accumulated as [bigint, bigint]))).toEqual(
          accumulated,
        );
      },
    ),
    { seed: 20261106, numRuns: 1000 },
  );
});
