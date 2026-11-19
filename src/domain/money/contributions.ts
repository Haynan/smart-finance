import { z } from 'zod';
import { allocate } from './allocate';

const signed = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const credits = z.tuple([signed, signed]);
const unsigned = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const centsPair = z.tuple([unsigned, unsigned]);
export const creditPairSchema = credits.refine(([a, b]) => BigInt(a) + BigInt(b) === 0n, {
  when: ({ value }) => credits.safeParse(value).success,
});
export const debtFundingSchema = z.object({
  contributions: centsPair,
  responsibility: centsPair,
  allocations: z.array(z.object({ obligationId: z.uuid(), shares: centsPair })).optional(),
});

export const fundingStageSchema = z.enum([
  'CASH_PURCHASE',
  'OWN_CARD_PURCHASE',
  'OWN_CARD_PAYMENT',
  'THIRD_PARTY_ACQUISITION',
  'THIRD_PARTY_REPAYMENT',
  'LOAN_RECEIPT',
  'LOAN_FUNDED_PURCHASE',
  'LOAN_REPAYMENT',
]);
export function eligibleFunding(
  stage: z.infer<typeof fundingStageSchema>,
  amount: bigint,
  debtFunded: bigint,
): bigint {
  fundingStageSchema.parse(stage);
  if (
    amount < 0n ||
    debtFunded < 0n ||
    debtFunded > amount ||
    (debtFunded !== 0n && stage !== 'LOAN_FUNDED_PURCHASE')
  )
    throw new RangeError('Origem e fração financiada precisam ser explícitas e conservar o valor.');
  if (['OWN_CARD_PURCHASE', 'THIRD_PARTY_ACQUISITION', 'LOAN_RECEIPT'].includes(stage)) return 0n;
  return amount - debtFunded;
}

export function fundedResponsibility(
  amount: bigint,
  approved: readonly [bigint, bigint],
  funded: readonly [bigint, bigint],
): [bigint, bigint] {
  const [a, b] = approved,
    [usedA, usedB] = funded;
  if (
    amount < 0n ||
    a < 0n ||
    b < 0n ||
    usedA < 0n ||
    usedB < 0n ||
    usedA > a ||
    usedB > b ||
    amount > a + b - usedA - usedB
  )
    throw new RangeError('A alocação não pode exceder a responsabilidade aprovada ainda aberta.');
  if (amount === 0n) return [0n, 0n];
  const target = allocate(usedA + usedB + amount, approved);
  const desiredA = target[0] - usedA;
  // Reversões preservam snapshots posteriores; limitar o delta corrige o resíduo sem reescrevê-los.
  const lower = amount > b - usedB ? amount - (b - usedB) : 0n;
  const upper = amount < a - usedA ? amount : a - usedA;
  const shareA = desiredA < lower ? lower : desiredA > upper ? upper : desiredA;
  return [shareA, amount - shareA];
}

export function contributionCredits(
  paid: readonly [bigint, bigint],
  responsibility: readonly [bigint, bigint],
): [bigint, bigint] {
  if (
    [...paid, ...responsibility].some((value) => value < 0n) ||
    paid[0] + paid[1] !== responsibility[0] + responsibility[1]
  )
    throw new RangeError(
      'Contribuições próprias e responsabilidade financiada devem conservar o valor.',
    );
  return [paid[0] - responsibility[0], paid[1] - responsibility[1]];
}

export function fundedPaymentCredits(
  paid: readonly [bigint, bigint],
  responsibility: readonly [bigint, bigint],
  funding?: z.infer<typeof debtFundingSchema>,
): [bigint, bigint] {
  if (!funding) return contributionCredits(paid, responsibility);
  const [paidA, paidB] = funding.contributions.map(BigInt);
  const [dueA, dueB] = funding.responsibility.map(BigInt);
  if (paidA + paidB !== dueA + dueB)
    throw new RangeError('O empréstimo deve cobrir o mesmo valor pago e devido.');
  return contributionCredits(
    [paid[0] - paidA, paid[1] - paidB],
    [responsibility[0] - dueA, responsibility[1] - dueB],
  );
}

export function settlementTransfer(
  amount: bigint,
  payer: 0 | 1,
  balance: readonly [bigint, bigint],
): [bigint, bigint] {
  if (
    amount <= 0n ||
    (payer !== 0 && payer !== 1) ||
    balance[0] + balance[1] !== 0n ||
    amount > -balance[payer]
  )
    throw new RangeError('O reembolso deve respeitar a direção e o saldo bilateral confirmado.');
  return payer === 0 ? [amount, -amount] : [-amount, amount];
}
