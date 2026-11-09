import { allocate } from './allocate';
import { centsValue } from './amount';
import { assertInstallmentCount } from '../installments';

export function sumBRL(values: readonly { currency: string; cents: string | null }[]): string {
  let total = 0n;
  for (const value of values) {
    if (value.currency !== 'BRL' || value.cents === null)
      throw new RangeError('Consolidação exige valor BRL confirmado em todos os registros.');
    total += centsValue(value.cents);
  }
  return total.toString();
}

export function installmentAmounts(total: bigint, count: number): bigint[] {
  assertInstallmentCount(count);
  if (total < 0n) throw new RangeError('Total não pode ser negativo.');
  const parts = BigInt(count);
  const base = total / parts;
  const remainder = total % parts;
  return Array.from(
    { length: count },
    (_, index) => base + (BigInt(index) >= parts - remainder ? 1n : 0n),
  );
}

export function allocatePayment(
  paidBefore: bigint,
  payment: bigint,
  weights: readonly [bigint, bigint],
): [bigint, bigint] {
  if (paidBefore < 0n || payment < 0n) throw new RangeError('Pagamentos não podem ser negativos.');
  const before = allocate(paidBefore, weights);
  const after = allocate(paidBefore + payment, weights);
  return [after[0] - before[0], after[1] - before[1]];
}

export function reverseAllocation(original: readonly [bigint, bigint]): [bigint, bigint] {
  return [-original[0], -original[1]];
}
