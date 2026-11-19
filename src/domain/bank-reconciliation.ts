import { z } from 'zod';
import { civilDate } from './dates/civil';
import { creditPairSchema, debtFundingSchema, fundedPaymentCredits } from './money/contributions';
import { incomeSchema } from './money/income';

const cents = incomeSchema.shape.cents;
const positiveCents = cents.refine((value) => value !== '0');
const pair = z.tuple([cents, cents]);
const version = z.number().int().positive();
const transaction = { transactionId: z.uuid(), transactionVersion: version };
const allocationFields = {
  obligationId: z.uuid(),
  obligationVersion: version,
  cents: positiveCents,
};

function distinctTargets(allocations: { obligationId: string }[]) {
  return new Set(allocations.map((row) => row.obligationId)).size === allocations.length;
}

export const bankReconciliationPayloadSchema = z
  .strictObject({
    ...transaction,
    contributions: pair,
    borrowedContributionA: cents.optional(),
    confirmCash: z.literal(true).optional(),
    allocations: z
      .array(z.strictObject({ ...allocationFields, reportVersion: version.nullable() }))
      .min(1)
      .max(100),
  })
  .refine(({ allocations }) => distinctTargets(allocations));

const previewShape = z.object({
  ...transaction,
  paymentId: z.uuid().nullable(),
  paymentVersion: z.number().int().nonnegative(),
  paidOn: civilDate,
  accountType: z.literal('CASH').optional(),
  confirmCash: z.literal(true).optional(),
  postingDate: civilDate.optional(),
  amountCents: positiveCents,
  members: z.tuple([z.uuid(), z.uuid()]).refine(([a, b]) => a !== b),
  contributions: pair,
  pendingCents: cents,
  pendingContributions: pair,
  funding: debtFundingSchema.optional(),
  credits: creditPairSchema,
  allocations: z
    .array(
      z.object({
        ...allocationFields,
        description: z.string().min(1).max(200),
        openBeforeCents: positiveCents,
        openAfterCents: cents,
        financed: pair,
        report: z
          .object({ occurrenceId: z.uuid(), version, paidOn: civilDate, cents: positiveCents })
          .nullable(),
      }),
    )
    .min(1)
    .max(100),
  proofStamp: z.string().regex(/^[0-9a-f]{64}$/),
});

export const bankReconciliationPreviewSchema = previewShape.refine(
  (preview) => {
    const { allocations, amountCents, contributions, pendingCents, pendingContributions } = preview;
    if (
      !distinctTargets(allocations) ||
      (preview.confirmCash === true && preview.accountType !== 'CASH') ||
      (preview.paymentId === null) !== (preview.paymentVersion === 0) ||
      (preview.postingDate !== undefined &&
        (preview.paymentId === null || preview.postingDate < preview.paidOn))
    )
      return false;

    const total = BigInt(amountCents);
    const [a, b] = contributions.map(BigInt);
    const [pendingA, pendingB] = pendingContributions.map(BigInt);
    if (
      a + b !== total ||
      pendingA + pendingB !== BigInt(pendingCents) ||
      pendingA > a ||
      pendingB > b
    )
      return false;

    const funded: [bigint, bigint] = [0n, 0n];
    for (const allocation of allocations) {
      const [fundedA, fundedB] = allocation.financed.map(BigInt);
      const amount = BigInt(allocation.cents);
      if (
        fundedA + fundedB !== amount ||
        BigInt(allocation.openBeforeCents) - amount !== BigInt(allocation.openAfterCents)
      )
        return false;
      funded[0] += fundedA;
      funded[1] += fundedB;
    }
    if (funded[0] + funded[1] + pendingA + pendingB !== total) return false;
    try {
      const [creditA, creditB] = fundedPaymentCredits(
        [a - pendingA, b - pendingB],
        funded,
        preview.funding,
      );
      return creditA.toString() === preview.credits[0] && creditB.toString() === preview.credits[1];
    } catch {
      return false;
    }
  },
  { when: ({ value }) => previewShape.safeParse(value).success },
);

export type BankReconciliationPayload = z.infer<typeof bankReconciliationPayloadSchema>;
export type BankReconciliationPreview = z.infer<typeof bankReconciliationPreviewSchema>;
