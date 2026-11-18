import { z } from 'zod';
import { civilDate } from '../dates/civil';
import { incomeSchema } from './income';
import {
  creditPairSchema,
  debtFundingSchema,
  fundedPaymentCredits,
  fundedResponsibility,
} from './contributions';

const cents = incomeSchema.shape.cents;
const positive = cents.refine((value) => value !== '0');
const pair = z.tuple([cents, cents]);
const members = z.tuple([z.uuid(), z.uuid()]).refine(([a, b]) => a !== b);
export const paymentStatusSchema = z.enum(['PROVISIONAL', 'CONFIRMED', 'REVERSED']);
export type PaymentStatus = z.infer<typeof paymentStatusSchema>;
export const paymentPayloadSchema = z.object({
  transactionId: z.uuid(),
  date: civilDate,
  confirmed: z.boolean(),
  contributions: pair,
  borrowedContributionA: cents.optional(),
});
const allocation = z.object({
  obligationId: z.uuid(),
  description: z.string().min(1).max(200),
  cents: positive,
  financed: pair,
});
const breakdownSchema = z.object({
  amount: positive,
  paidOn: civilDate,
  date: civilDate,
  accountType: z.enum(['BANK', 'CASH']),
  members,
  contributions: pair,
  funding: debtFundingSchema.optional(),
  allocations: z.array(allocation).min(1).max(100),
});
const storedBreakdownSchema = breakdownSchema.extend({
  pendingContributions: pair.optional(),
  allocations: z.array(allocation).max(100),
  reconciliation: z.boolean().optional(),
});
export const provisionalPaymentCreditSchema = z.object({
  pending_contributions: pair,
  funding: debtFundingSchema.nullable(),
  credits: creditPairSchema,
});
export const paymentPreviewSchema = breakdownSchema.extend({
  transactionId: z.uuid(),
  transactionVersion: z.number().int().positive(),
  paymentId: z.uuid().nullable(),
  paymentVersion: z.number().int().nonnegative(),
  confirmed: z.boolean(),
  allocations: z
    .array(
      allocation.extend({ approved: pair, fundedBefore: pair, basis: z.literal('CASH_PURCHASE') }),
    )
    .min(1)
    .max(100),
  credits: creditPairSchema,
});
export const reversalPreviewSchema = z
  .object({
    id: z.uuid(),
    date: civilDate,
    version: z.number().int().positive(),
    status: z.enum(['PROVISIONAL', 'CONFIRMED']),
    members: paymentPreviewSchema.shape.members,
    confirmedDelta: creditPairSchema,
    provisionalDelta: creditPairSchema,
  })
  .catchall(z.json());
export type ReversalPreview = z.infer<typeof reversalPreviewSchema>;
export type PaymentPreview = z.infer<typeof paymentPreviewSchema>;
export function buildPaymentBreakdown(input: unknown) {
  const value = storedBreakdownSchema.parse(input);
  if (new Set(value.allocations.map((a) => a.obligationId)).size !== value.allocations.length)
    throw new RangeError('Uma obrigação aparece mais de uma vez.');
  const responsibility: [bigint, bigint] = [0n, 0n];
  let total = 0n;
  for (const item of value.allocations) {
    const a = BigInt(item.financed[0]),
      b = BigInt(item.financed[1]);
    if (a + b !== BigInt(item.cents))
      throw new RangeError('Responsabilidade financiada não fecha o valor.');
    responsibility[0] += a;
    responsibility[1] += b;
    total += BigInt(item.cents);
  }
  const [pendingA, pendingB] = (value.pendingContributions ?? ['0', '0']).map(BigInt);
  if (total + pendingA + pendingB !== BigInt(value.amount))
    throw new RangeError('Alocações e pendências precisam fechar o pagamento.');
  const credits = fundedPaymentCredits(
    [BigInt(value.contributions[0]) - pendingA, BigInt(value.contributions[1]) - pendingB],
    responsibility,
    value.funding,
  ).map(String) as [string, string];
  return { ...value, credits };
}
export type PaymentBreakdown = ReturnType<typeof buildPaymentBreakdown>;
export function validatePaymentPreview(input: unknown): PaymentPreview {
  const value = paymentPreviewSchema.parse(input);
  const expected = buildPaymentBreakdown(value);
  if (expected.credits.join(',') !== value.credits.join(','))
    throw new RangeError('Crédito incompatível com contribuições.');
  for (const item of value.allocations) {
    const financed = fundedResponsibility(
      BigInt(item.cents),
      [BigInt(item.approved[0]), BigInt(item.approved[1])],
      [BigInt(item.fundedBefore[0]), BigInt(item.fundedBefore[1])],
    );
    if (financed.map(String).join(',') !== item.financed.join(','))
      throw new RangeError('Prévia diverge do rateio cumulativo.');
  }
  if (
    (value.paymentId === null) !== (value.paymentVersion === 0) ||
    (value.confirmed && value.accountType === 'BANK')
  )
    throw new RangeError('Origem ou versão incompatível.');
  return value;
}
