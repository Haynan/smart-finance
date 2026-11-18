import { z } from 'zod';
import { civilDate } from './dates/civil';
import { creditPairSchema } from './money/contributions';
import { incomeSchema } from './money/income';

const cents = incomeSchema.shape.cents;
const positiveCents = cents.refine((cents) => cents !== '0');
const version = z.number().int().positive();
const members = z.tuple([z.uuid(), z.uuid()]).refine(([first, second]) => first !== second);
const target = { obligationId: z.uuid() };
const description = z.string().min(1).max(200);

function distinctTargets(allocations: { obligationId: string }[]) {
  return (
    new Set(allocations.map((allocation) => allocation.obligationId)).size === allocations.length
  );
}

export const bankReconciliationReversalPayloadSchema = z
  .strictObject({
    paymentId: z.uuid(),
    paymentVersion: version,
    postingDate: civilDate,
    allocations: z
      .array(z.strictObject({ ...target, cents: positiveCents }))
      .min(1)
      .max(100),
  })
  .refine(({ allocations }) => distinctTargets(allocations));

const reversalShape = z.object({
  paymentId: z.uuid(),
  paymentVersion: version,
  paidOn: civilDate,
  accountType: z.literal('CASH').optional(),
  postingDate: civilDate,
  amountCents: positiveCents,
  pendingCents: cents,
  members,
  credits: creditPairSchema,
  sourceNeedsReview: z.boolean(),
  sourcePeriodClosed: z.boolean(),
  allocations: z
    .array(
      z.object({
        ...target,
        description,
        cents: positiveCents,
        hasReport: z.boolean(),
      }),
    )
    .min(1)
    .max(100),
});

export const bankReconciliationReversalSchema = reversalShape.refine(
  ({ allocations, amountCents, pendingCents, credits }) => {
    const applied = allocations.reduce((sum, allocation) => sum + BigInt(allocation.cents), 0n);
    return (
      distinctTargets(allocations) &&
      BigInt(amountCents) === applied + BigInt(pendingCents) &&
      credits.every((credit) => BigInt(credit) <= applied)
    );
  },
  { when: ({ value }) => reversalShape.safeParse(value).success },
);

const previewShape = z.object({
  payload: bankReconciliationReversalPayloadSchema,
  paidOn: civilDate,
  accountType: z.literal('CASH').optional(),
  previousPostingDate: civilDate,
  sourceNeedsReview: z.boolean(),
  previousPeriodClosed: z.boolean(),
  resultPaymentVersion: version,
  resultStatus: z.enum(['CONFIRMED', 'REVERSED']),
  members,
  amountCents: positiveCents,
  pendingBeforeCents: cents,
  pendingAfterCents: cents,
  creditsBefore: creditPairSchema,
  creditsAfter: creditPairSchema,
  creditsDelta: creditPairSchema,
  allocations: z
    .array(
      z.object({
        ...target,
        description,
        appliedBeforeCents: positiveCents,
        unappliedCents: cents,
        appliedAfterCents: cents,
        remainingCents: cents,
        reportAction: z.enum(['RELEASED', 'RETAINED', 'NONE']),
      }),
    )
    .min(1)
    .max(100),
});

export const bankReconciliationReversalPreviewSchema = previewShape.refine(
  (preview) => {
    const { allocations, payload } = preview;
    if (!distinctTargets(allocations)) return false;
    const requested = new Map(
      payload.allocations.map(({ obligationId, cents }) => [obligationId, cents]),
    );
    let appliedBefore = 0n;
    let appliedAfter = 0n;
    for (const row of allocations) {
      const removed = BigInt(row.unappliedCents);
      const before = BigInt(row.appliedBeforeCents);
      const after = BigInt(row.appliedAfterCents);
      if (
        row.unappliedCents !== (requested.get(row.obligationId) ?? '0') ||
        before - removed !== after ||
        BigInt(row.remainingCents) < removed ||
        (row.reportAction === 'RELEASED' && removed === 0n) ||
        (row.reportAction === 'RETAINED' && removed > 0n)
      )
        return false;
      requested.delete(row.obligationId);
      appliedBefore += before;
      appliedAfter += after;
    }
    const amount = BigInt(preview.amountCents);
    const full = appliedAfter === 0n;
    return (
      requested.size === 0 &&
      appliedBefore + BigInt(preview.pendingBeforeCents) === amount &&
      appliedAfter + BigInt(preview.pendingAfterCents) === amount &&
      preview.resultStatus === (full ? 'REVERSED' : 'CONFIRMED') &&
      preview.resultPaymentVersion === payload.paymentVersion + (full ? 1 : 2) &&
      preview.creditsBefore.every((credit) => BigInt(credit) <= appliedBefore) &&
      preview.creditsAfter.every(
        (credit, index) =>
          BigInt(credit) <= appliedAfter &&
          BigInt(credit) - BigInt(preview.creditsBefore[index]) ===
            BigInt(preview.creditsDelta[index]),
      )
    );
  },
  { when: ({ value }) => previewShape.safeParse(value).success },
);

export type BankReconciliationReversalPayload = z.infer<
  typeof bankReconciliationReversalPayloadSchema
>;
export type BankReconciliationReversalPreview = z.infer<
  typeof bankReconciliationReversalPreviewSchema
>;
export type BankReconciliationReversal = z.infer<typeof bankReconciliationReversalSchema>;
