import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomeSchema } from './money/income';
import { policySchema } from './money/responsibility';
import { purchaseFields } from './purchase-fields';

const id = z.uuid();
const version = z.number().int().positive();
const cents = incomeSchema.shape.cents;
const positive = cents.refine((value) => value !== '0');
const signed = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const pair = z.tuple([cents, cents]);
const signedPair = z.tuple([signed, signed]);
const common = { billId: id, billVersion: version, postingDate: civilDate };
const original = z.strictObject({ itemId: id, cents: positive });
const refund = z.strictObject({
  ...common,
  kind: z.literal('REFUND'),
  transactionId: id,
  transactionVersion: version,
  originals: z.array(original).min(1),
  itemId: id.nullable(),
});
const fee = z.strictObject({
  ...common,
  kind: z.literal('FEE'),
  itemId: id,
  categoryId: id.nullable(),
  responsibility: policySchema,
});
const carry = z.strictObject({
  ...common,
  kind: z.literal('CARRY'),
  priorBillId: id,
  sourceItemId: id,
  cents: positive,
  itemId: id.nullable(),
});
const payload = z.discriminatedUnion('kind', [refund, fee, carry]);
export type CardBillAdjustmentPayload = z.infer<typeof payload>;
function validPayload(value: CardBillAdjustmentPayload) {
  if (value.kind === 'REFUND')
    return new Set(value.originals.map((item) => item.itemId)).size === value.originals.length;
  return value.kind !== 'CARRY' || value.priorBillId !== value.billId;
}
export const cardBillAdjustmentPayloadSchema = payload.refine(validPayload);

const reviewed = { amountCents: positive, basis: z.record(z.string(), z.json()) };
const proof = z.discriminatedUnion('kind', [
  refund
    .extend({
      ...reviewed,
      effect: z
        .object({
          kind: z.literal('REFUND'),
          originals: z
            .array(
              z
                .object({
                  itemId: id,
                  obligationId: id,
                  amountCents: positive,
                  shares: signedPair,
                  components: z
                    .array(
                      z
                        .object({
                          componentId: id,
                          kind: z.enum(['BASE', 'FEE', 'DISCOUNT']),
                          cents: signed,
                          shares: signedPair,
                        })
                        .catchall(z.json()),
                    )
                    .min(1),
                  dueBefore: pair,
                  dueAfter: pair,
                  creditReviewCents: cents,
                })
                .catchall(z.json()),
            )
            .min(1),
          unpaidReductionCents: cents,
          creditReviewCents: cents,
        })
        .catchall(z.json()),
    })
    .catchall(z.json()),
  fee
    .extend({
      ...reviewed,
      effect: z
        .object({
          kind: z.literal('FEE'),
          itemId: id,
          obligationId: id.nullable(),
          shares: pair,
          reused: z.boolean(),
        })
        .catchall(z.json()),
    })
    .catchall(z.json()),
  carry
    .extend({
      ...reviewed,
      effect: z
        .object({
          kind: z.literal('CARRY'),
          priorBillId: id,
          sourceItemId: id,
          originItemId: id,
          obligationId: id,
          carriedCents: positive,
          eligibleCents: cents,
        })
        .catchall(z.json()),
    })
    .catchall(z.json()),
]);
export type CardBillAdjustmentPreview = z.infer<typeof proof>;
const sum = (values: string[]) => values.reduce((total, value) => total + BigInt(value), 0n);

function validPreview(value: CardBillAdjustmentPreview) {
  if (!validPayload(value)) return false;
  const amount = BigInt(value.amountCents);
  if (value.kind === 'FEE') {
    const effect = value.effect;
    return (
      effect.itemId === value.itemId &&
      effect.reused === (effect.obligationId !== null) &&
      sum(effect.shares) === amount
    );
  }
  if (value.kind === 'CARRY') {
    const effect = value.effect;
    return (
      effect.priorBillId === value.priorBillId &&
      effect.sourceItemId === value.sourceItemId &&
      effect.carriedCents === value.cents &&
      effect.carriedCents === value.amountCents
    );
  }
  const effect = value.effect;
  const requested = new Map(value.originals.map((item) => [item.itemId, item.cents]));
  return (
    effect.originals.length === requested.size &&
    new Set(effect.originals.map((item) => item.itemId)).size === requested.size &&
    sum(effect.originals.map((item) => item.amountCents)) === amount &&
    sum(effect.originals.map((item) => item.creditReviewCents)) ===
      BigInt(effect.creditReviewCents) &&
    BigInt(effect.unpaidReductionCents) + BigInt(effect.creditReviewCents) === amount &&
    effect.originals.every(
      (row) =>
        row.amountCents === requested.get(row.itemId) &&
        sum(row.shares) === -BigInt(row.amountCents) &&
        row.shares.every((share, index) => {
          const impact = sum(row.components.map((component) => component.shares[index]));
          const before = BigInt(row.dueBefore[index]),
            after = BigInt(row.dueAfter[index]);
          return (
            impact === BigInt(share) && impact <= 0n && before >= after && before - after <= -impact
          );
        }) &&
        sum(row.dueBefore) - sum(row.dueAfter) + BigInt(row.creditReviewCents) ===
          BigInt(row.amountCents) &&
        row.components.every(
          (component) =>
            sum(component.shares) === BigInt(component.cents) &&
            component.shares.every((share) =>
              component.kind === 'DISCOUNT' ? BigInt(share) >= 0n : BigInt(share) <= 0n,
            ),
        ),
    )
  );
}

export const cardBillAdjustmentPreviewSchema = proof.refine(validPreview, {
  when: ({ value }) => proof.safeParse(value).success,
});
const projection = z.discriminatedUnion('kind', [refund.strip(), fee.strip(), carry.strip()]);
export function matchesCardBillAdjustmentPreview(
  input: CardBillAdjustmentPayload,
  preview: CardBillAdjustmentPreview,
) {
  return JSON.stringify(input) === JSON.stringify(projection.parse(preview));
}

export const cardBillAdjustmentCommandSchema = z
  .strictObject({
    payload: cardBillAdjustmentPayloadSchema,
    preview: cardBillAdjustmentPreviewSchema,
    expectedVersion: version,
    idempotencyKey: id,
    reason: purchaseFields.shape.reason,
  })
  .refine(
    ({ payload, preview, expectedVersion }) =>
      expectedVersion === preview.billVersion && matchesCardBillAdjustmentPreview(payload, preview),
  );
export type CardBillAdjustmentCommand = z.infer<typeof cardBillAdjustmentCommandSchema>;
