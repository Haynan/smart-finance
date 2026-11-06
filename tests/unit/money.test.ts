import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { allocate } from '@/domain/money/allocate';

describe('FIN-02/04: rateio em centavos', () => {
  it('CT-01: usa os pesos exatos de renda', () =>
    expect(allocate(80000n, [700000n, 300000n])).toEqual([56000n, 24000n]));
  it('CT-04: desempata na ordem estável A/B', () =>
    expect(allocate(1n, [1n, 1n])).toEqual([1n, 0n]));
  it('atribui o resíduo à maior fração, inclusive B', () =>
    expect(allocate(1n, [1n, 2n])).toEqual([0n, 1n]));
  it('aceita total zero e apenas um peso zero', () => {
    expect(allocate(0n, [1n, 1n])).toEqual([0n, 0n]);
    expect(allocate(3n, [0n, 1n])).toEqual([0n, 3n]);
    expect(allocate(3n, [1n, 0n])).toEqual([3n, 0n]);
  });
  it.each([
    [-1n, [1n, 1n]],
    [1n, [-1n, 1n]],
    [1n, [1n, -1n]],
    [1n, [0n, 0n]],
  ] as const)('rejeita domínio inválido: %s, %s', (total, weights) =>
    expect(() => allocate(total, weights)).toThrow(RangeError),
  );
  it('conserva qualquer total, sem perder precisão acima de Number.MAX_SAFE_INTEGER', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 20n }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.bigInt({ min: 0n, max: 10n ** 12n }),
        (total, a, b) => {
          const shares = allocate(total, [a, b]);
          expect(shares[0] + shares[1]).toBe(total);
          expect(shares.every((value) => value >= 0n)).toBe(true);
          expect(shares).toEqual(allocate(total, [a, b]));
        },
      ),
      { seed: 20261106, numRuns: 1000 },
    );
  });
});
