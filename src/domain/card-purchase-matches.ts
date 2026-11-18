import { z } from 'zod';
import { transactionBasisSchema } from './card-bills';
import { obligationApprovalSchema } from './money/responsibility';
import { purchaseFields } from './purchase-fields';
import { MAX_INSTALLMENTS } from './installments';

const id = z.uuid();
const version = z.number().int().positive();
const signed = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const context = { occurrenceId: id, occurrenceVersion: version };
const write = { version, key: id, reason: purchaseFields.shape.reason };
const obligation = z.strictObject({ id, version, approval: obligationApprovalSchema });
export const cardPurchaseMatchPayloadSchema = z.strictObject({
  occurrenceId: id,
  transactionId: id,
  transactionVersion: version,
  decision: z.enum(['CONFIRM_MATCH', 'ADOPT_EXISTING_AND_REPLAN_OPEN']),
});
export type CardPurchaseMatchPayload = z.infer<typeof cardPurchaseMatchPayloadSchema>;

export const cardPurchaseMatchPreviewSchema = cardPurchaseMatchPayloadSchema
  .extend({
    ...context,
    planId: id,
    planVersion: version,
    transaction: transactionBasisSchema,
    forecast: obligation,
    existing: obligation.nullable(),
    replacements: z
      .array(
        z.strictObject({
          occurrenceId: id,
          occurrenceVersion: version,
          sequence: z.number().int().min(1).max(MAX_INSTALLMENTS),
          obligationId: id,
          obligationVersion: version,
          before: obligationApprovalSchema,
          after: obligationApprovalSchema,
        }),
      )
      .max(MAX_INSTALLMENTS - 1),
    difference: z.tuple([signed, signed]),
    activeMatchId: id.nullable(),
  })
  .refine((v) => {
    if (
      v.transaction.transactionId !== v.transactionId ||
      v.transaction.canonicalId !== v.transactionId ||
      v.transaction.version !== v.transactionVersion ||
      v.transaction.cents !== v.forecast.approval.total ||
      (v.decision === 'CONFIRM_MATCH' && v.replacements.length !== 0) ||
      new Set(v.replacements.map((r) => r.occurrenceId)).size !== v.replacements.length
    )
      return false;
    const forecast = v.forecast.approval;
    const adopted = v.existing?.approval ?? forecast;
    if (
      adopted.total !== forecast.total ||
      adopted.period !== forecast.period ||
      adopted.members.some((m, index) => m !== forecast.members[index]) ||
      ![...adopted.shares, ...forecast.shares].every((share) => signed.safeParse(share).success)
    )
      return false;
    return (
      v.difference.every(
        (value, index) =>
          value === (BigInt(adopted.shares[index]) - BigInt(forecast.shares[index])).toString(),
      ) &&
      v.replacements.every(
        (r) =>
          r.occurrenceId !== v.occurrenceId &&
          r.before.total === r.after.total &&
          r.before.period === r.after.period &&
          r.before.dueDate === r.after.dueDate &&
          r.before.members.every((m, index) => m === r.after.members[index]),
      )
    );
  });
export type CardPurchaseMatchPreview = z.infer<typeof cardPurchaseMatchPreviewSchema>;

export const cardPurchaseMatchCommandSchema = z
  .strictObject({
    ...write,
    payload: cardPurchaseMatchPayloadSchema,
    preview: cardPurchaseMatchPreviewSchema,
  })
  .refine(
    ({ payload, preview, version }) =>
      version === preview.occurrenceVersion &&
      payload.occurrenceId === preview.occurrenceId &&
      payload.transactionId === preview.transactionId &&
      payload.transactionVersion === preview.transactionVersion &&
      payload.decision === preview.decision,
  );

export const releaseCardPurchaseMatchPreviewSchema = z
  .strictObject({
    ...context,
    matchId: id,
    transactionId: id,
    obligationId: id,
    transaction: transactionBasisSchema,
    forecast: obligation,
  })
  .refine(
    (v) => v.transaction.transactionId === v.transactionId && v.forecast.id === v.obligationId,
  );
export type ReleaseCardPurchaseMatchPreview = z.infer<typeof releaseCardPurchaseMatchPreviewSchema>;
export const releaseCardPurchaseMatchCommandSchema = z
  .strictObject({
    ...write,
    payload: id,
    preview: releaseCardPurchaseMatchPreviewSchema,
  })
  .refine(
    ({ payload, preview, version }) =>
      payload === preview.matchId && version === preview.occurrenceVersion,
  );
