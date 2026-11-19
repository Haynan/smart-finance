import { z } from 'zod';
import { civilDate } from '../dates/civil';
import { purchaseFields } from '../purchase-fields';
import { MAX_CENTS } from './amount';
import { creditPairSchema, debtFundingSchema, fundedPaymentCredits } from './contributions';
import { incomeSchema } from './income';

const id = z.uuid();
const version = z.number().int().positive();
const paymentVersion = z.number().int().nonnegative();
const cents = incomeSchema.shape.cents;
const positive = cents.refine((value) => value !== '0');
const aggregate = z.string().regex(/^(0|[1-9]\d{0,17})$/);
const pair = z.tuple([cents, cents]);
const sum = (values: string[]) => values.reduce((total, value) => total + BigInt(value), 0n);
const target = z.strictObject({ itemId: id.nullable(), cents: positive });
const payloadFields = {
  operation: z.enum(['RECORD', 'REVIEW_PENDING']),
  billId: id,
  billVersion: version,
  transferId: id,
  transferVersion: version,
  paymentId: id.nullable(),
  paymentVersion,
  postingDate: civilDate,
  confirmed: z.boolean(),
  contributions: pair,
  borrowedContributionA: cents.optional(),
  distribution: z.strictObject({
    mode: z.enum(['PROPORTIONAL', 'EXPLICIT']),
    targets: z.array(target),
  }),
};
const payload = z.strictObject(payloadFields);
export type CardBillPaymentPayload = z.infer<typeof payload>;

function validPayload(value: CardBillPaymentPayload) {
  const { distribution, operation, paymentId, paymentVersion, confirmed } = value;
  const paid = sum(value.contributions);
  return (
    paid > 0n &&
    paid <= MAX_CENTS &&
    (paymentId === null) === (paymentVersion === 0) &&
    (distribution.mode === 'EXPLICIT' || distribution.targets.length === 0) &&
    new Set(distribution.targets.map(({ itemId }) => itemId)).size ===
      distribution.targets.length &&
    (operation !== 'REVIEW_PENDING' ||
      (paymentId !== null && confirmed && distribution.mode === 'EXPLICIT'))
  );
}

export const cardBillPaymentPayloadSchema = payload.refine(validPayload, {
  when: ({ value }) => payload.safeParse(value).success,
});

const leg = z
  .object({
    id,
    version,
    accountId: id,
    accountType: z.enum(['BANK', 'CASH', 'CREDIT_CARD']),
    source: z.enum(['PLUGGY', 'CSV', 'OFX', 'MANUAL']),
    status: z.enum(['PENDING', 'POSTED']),
    date: civilDate,
    cents: positive,
  })
  .catchall(z.json());
const billBalance = z
  .object({
    paidCents: aggregate,
    reservedCents: aggregate,
    openCents: aggregate.nullable(),
  })
  .catchall(z.json());
const snapshot = z
  .object({
    ...payloadFields,
    contextBefore: z.object({ billId: id, transferId: id }).catchall(z.json()).nullable(),
    transactionId: id,
    transactionVersion: version,
    incomingId: id.nullable(),
    paidOn: civilDate,
    amountCents: positive,
    members: z.tuple([id, id]),
    evidence: z
      .object({
        accountType: z.enum(['BANK', 'CASH']),
        outgoing: leg,
        incoming: leg.nullable(),
        proofIds: z.array(id),
        confirmable: z.boolean(),
      })
      .catchall(z.json()),
    allocationBasis: z.array(
      z
        .object({
          itemId: id.nullable(),
          capacityCents: cents.nullable(),
          usedCents: cents,
        })
        .catchall(z.json()),
    ),
    allocations: z.array(
      z
        .object({
          itemId: id,
          obligationId: id,
          obligationVersion: version,
          cents: positive,
          approved: pair,
          fundedBefore: pair,
          preserved: pair,
          additional: pair,
          financed: pair,
        })
        .catchall(z.json()),
    ),
    pendingTargets: z.array(
      target
        .extend({
          reason: z.enum(['UNCLASSIFIED', 'COVERAGE_GAP', 'UNKNOWN_BRL', 'ADJUSTMENT']),
        })
        .catchall(z.json()),
    ),
    appliedContributions: pair,
    pendingContributions: pair,
    responsibility: pair,
    funding: debtFundingSchema.optional(),
    credits: creditPairSchema,
    before: billBalance,
    after: billBalance,
  })
  .catchall(z.json());
export type CardBillPaymentPreview = z.infer<typeof snapshot>;

function validPreview(value: CardBillPaymentPreview) {
  const {
    allocations,
    pendingTargets,
    amountCents,
    evidence,
    appliedContributions,
    pendingContributions,
    responsibility,
    credits,
    members,
  } = value;
  const outgoing = evidence.outgoing;
  try {
    const netCredits = fundedPaymentCredits(
      [BigInt(appliedContributions[0]), BigInt(appliedContributions[1])],
      [BigInt(responsibility[0]), BigInt(responsibility[1])],
      value.funding,
    );
    if (netCredits.some((amount, index) => amount.toString() !== credits[index])) return false;
  } catch {
    return false;
  }
  return (
    validPayload(value) &&
    members[0] !== members[1] &&
    outgoing.id === value.transactionId &&
    outgoing.version === value.transactionVersion &&
    outgoing.accountType === evidence.accountType &&
    (evidence.incoming?.id ?? null) === value.incomingId &&
    outgoing.date === value.paidOn &&
    outgoing.cents === amountCents &&
    (!value.confirmed || evidence.confirmable) &&
    sum(value.contributions) === BigInt(amountCents) &&
    allocations.every(
      (row) =>
        sum(row.financed) === BigInt(row.cents) &&
        row.financed.every(
          (share, index) => sum([row.preserved[index], row.additional[index]]) === BigInt(share),
        ),
    ) &&
    sum(pendingTargets.map((row) => row.cents)) === sum(pendingContributions) &&
    value.contributions.every((share, index) => {
      const funded = sum(allocations.map((row) => row.financed[index]));
      return (
        sum([appliedContributions[index], pendingContributions[index]]) === BigInt(share) &&
        BigInt(responsibility[index]) === funded
      );
    })
  );
}

export const cardBillPaymentPreviewSchema = snapshot.refine(validPreview, {
  when: ({ value }) => snapshot.safeParse(value).success,
});

export function matchesCardBillPaymentPreview(
  input: CardBillPaymentPayload,
  preview: CardBillPaymentPreview,
) {
  return JSON.stringify(input) === JSON.stringify(payload.strip().parse(preview));
}

export const cardBillPaymentCommandSchema = z
  .strictObject({
    payload: cardBillPaymentPayloadSchema,
    preview: cardBillPaymentPreviewSchema,
    expectedVersion: paymentVersion,
    idempotencyKey: id,
    reason: purchaseFields.shape.reason,
  })
  .refine(
    ({ payload, preview, expectedVersion }) =>
      expectedVersion === preview.paymentVersion && matchesCardBillPaymentPreview(payload, preview),
  );
export type CardBillPaymentCommand = z.infer<typeof cardBillPaymentCommandSchema>;
