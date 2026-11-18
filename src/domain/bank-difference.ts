import { z } from 'zod';
import { bankReconciliationPreviewSchema } from './bank-reconciliation';
import { incomePeriod, incomeSchema } from './money/income';
import { policySchema } from './money/responsibility';
import { recurrenceRevisionPreview } from './recurrences';

const amount = incomeSchema.shape.cents;
const positive = amount.refine((value) => value !== '0');
const signed = z.string().regex(/^(0|-?[1-9][0-9]{0,14})$/);
const aggregate = z.string().regex(/^(0|[1-9][0-9]*)$/);
const version = z.number().int().positive();
const explanationVersion = z.number().int().nonnegative();
const selection = {
  paymentId: z.uuid(),
  paymentVersion: version,
  obligationId: z.uuid(),
  obligationVersion: version,
  explanationVersion,
};
const adjustmentKind = z.enum([
  'CONTRACT_INTEREST',
  'LATE_INTEREST',
  'LATE_FEE',
  'FEE',
  'ONE_OFF_ADJUSTMENT',
  'DISCOUNT',
  'OTHER',
]);
const avoidableKinds: readonly z.infer<typeof adjustmentKind>[] = [
  'LATE_INTEREST',
  'LATE_FEE',
  'FEE',
];
const description = z.string().trim().min(3).max(500);

const differenceShape = z.object({
  ...selection,
  description: z.string().min(1).max(200),
  period: incomePeriod,
  members: z.tuple([z.uuid(), z.uuid()]).refine(([a, b]) => a !== b),
  originalCents: positive.nullable(),
  regularCents: positive,
  adjustedDueCents: amount,
  confirmedCents: amount,
  remainingCents: amount,
  pendingMovementCents: amount,
  differenceCents: signed,
  unexplainedCents: signed.nullable(),
  avoidableCents: aggregate,
  status: z.enum(['UNEXPLAINED', 'COMPLETE']),
  recurrence: z.object({ id: z.uuid(), version, nextPeriod: incomePeriod.nullable() }).nullable(),
});
export const bankDifferenceSchema = differenceShape.refine(
  ({
    adjustedDueCents,
    regularCents,
    confirmedCents,
    remainingCents,
    differenceCents,
    unexplainedCents,
  }) => {
    const paid = BigInt(confirmedCents);
    const remaining = BigInt(adjustedDueCents) - paid;
    return (
      (remaining > 0n ? remaining : 0n).toString() === remainingCents &&
      (paid - BigInt(regularCents)).toString() === differenceCents &&
      (unexplainedCents === null || (-remaining).toString() === unexplainedCents)
    );
  },
  { when: ({ value }) => differenceShape.safeParse(value).success },
);

const adjustment = z.strictObject({
  kind: adjustmentKind,
  signedCents: signed.refine((value) => value !== '0'),
  reason: description,
  avoidable: z.boolean(),
});
const requestedAdjustment = adjustment
  .extend({
    policy: z.union([policySchema, z.strictObject({ mode: z.literal('MATCH_REGULAR') })]),
    categoryId: z.uuid().nullable(),
  })
  .refine(
    ({ kind, signedCents, avoidable }) =>
      (!avoidable || avoidableKinds.includes(kind)) &&
      (kind === 'DISCOUNT'
        ? signedCents.startsWith('-')
        : kind === 'OTHER' || kind === 'ONE_OFF_ADJUSTMENT' || !signedCents.startsWith('-')),
  );

const payloadShape = z.strictObject({
  ...selection,
  decision: z.enum(['EXPLAIN', 'NEEDS_REVIEW']),
  regularCents: positive.nullable(),
  future: z
    .strictObject({
      period: incomePeriod,
      version,
      customAmounts: z.tuple([amount, amount]).nullable(),
    })
    .nullable(),
  adjustments: z.array(requestedAdjustment).max(20),
  applyPendingCents: amount,
  settle: z.boolean(),
});
export const bankDifferencePayloadSchema = payloadShape.refine(
  ({ decision, regularCents, future, adjustments, applyPendingCents, settle }) => {
    if (decision === 'NEEDS_REVIEW')
      return (
        regularCents === null &&
        future === null &&
        adjustments.length === 0 &&
        applyPendingCents === '0' &&
        !settle
      );
    if (future && !regularCents) return false;
    const amounts = future?.customAmounts;
    return !amounts || (BigInt(amounts[0]) + BigInt(amounts[1])).toString() === regularCents;
  },
  { when: ({ value }) => payloadShape.safeParse(value).success },
);

const previewShape = z.object({
  payload: bankDifferencePayloadSchema,
  before: bankDifferenceSchema,
  after: bankDifferenceSchema,
  adjustments: z.array(adjustment.extend({ shares: z.tuple([signed, signed]) })).max(20),
  future: recurrenceRevisionPreview.nullable(),
  newPayment: bankReconciliationPreviewSchema.nullable(),
});
export const bankDifferencePreviewSchema = previewShape.refine(
  ({ payload, before, after, adjustments, future, newPayment }) => {
    if (
      payload.paymentId !== before.paymentId ||
      payload.paymentVersion !== before.paymentVersion ||
      payload.obligationId !== before.obligationId ||
      payload.obligationVersion !== before.obligationVersion ||
      payload.explanationVersion !== before.explanationVersion ||
      before.paymentId !== after.paymentId ||
      before.obligationId !== after.obligationId ||
      before.originalCents !== after.originalCents ||
      before.period !== after.period ||
      before.members.some((id, index) => id !== after.members[index]) ||
      adjustments.length !== payload.adjustments.length
    )
      return false;

    let delta = 0n;
    let avoidable = BigInt(before.avoidableCents);
    for (const [index, line] of adjustments.entries()) {
      const requested = payload.adjustments[index];
      const cents = BigInt(line.signedCents);
      const [a, b] = line.shares.map(BigInt);
      if (
        line.kind !== requested.kind ||
        line.signedCents !== requested.signedCents ||
        line.avoidable !== requested.avoidable ||
        line.reason !== requested.reason ||
        a + b !== cents ||
        (cents > 0n ? a < 0n || b < 0n : a > 0n || b > 0n)
      )
        return false;
      delta += cents;
      if (line.avoidable) avoidable += cents;
    }

    const regular = payload.regularCents ?? before.regularCents;
    const applied = BigInt(payload.applyPendingCents);
    if (
      after.regularCents !== regular ||
      BigInt(after.adjustedDueCents) !==
        BigInt(before.adjustedDueCents) + BigInt(regular) - BigInt(before.regularCents) + delta ||
      BigInt(after.confirmedCents) !== BigInt(before.confirmedCents) + applied ||
      BigInt(after.pendingMovementCents) !== BigInt(before.pendingMovementCents) - applied ||
      after.avoidableCents !== avoidable.toString() ||
      (payload.settle && (after.unexplainedCents !== '0' || after.status !== 'COMPLETE')) ||
      (applied === 0n) !== (newPayment === null) ||
      (newPayment !== null && newPayment.paymentId !== before.paymentId) ||
      (payload.future === null) !== (future === null)
    )
      return false;
    return (
      !future ||
      (future.payload.kind === 'AMOUNT' &&
        future.payload.id === before.recurrence?.id &&
        future.payload.cents === regular &&
        future.payload.period === payload.future?.period &&
        future.version === payload.future.version)
    );
  },
  { when: ({ value }) => previewShape.safeParse(value).success },
);

export type BankDifference = z.infer<typeof bankDifferenceSchema>;
export type BankDifferencePayload = z.infer<typeof bankDifferencePayloadSchema>;
export type BankDifferencePreview = z.infer<typeof bankDifferencePreviewSchema>;
