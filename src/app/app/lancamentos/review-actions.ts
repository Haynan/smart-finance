'use server';
import { z } from 'zod';
import {
  reviewPayloadSchema,
  reviewPreviewSchema,
  reviewTransactionSchema,
  validateReviewPreview,
  type ReviewPreview,
  type ReviewTransaction,
} from '@/domain/transaction-review';
import { purchaseFields } from '@/domain/purchase-fields';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import { reviewTransaction } from '@/server/transaction-review';

const classifiedSchema = z.object({ ids: z.array(z.uuid()).min(1).max(50) });
const confirmationSchema = z.strictObject({
  payload: reviewPayloadSchema,
  preview: reviewPreviewSchema,
  key: z.uuid(),
  reason: purchaseFields.shape.reason,
});
const invalid = () => ({
  ok: false as const,
  code: 'VALIDATION_ERROR' as const,
  message: 'Revise a seleção, a classificação e a prévia antes de confirmar.',
  correlationId: crypto.randomUUID(),
});
function accessFailure(error: unknown): CommandResult<never> | null {
  const parsed = z
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
    .safeParse(error instanceof Error ? error.message : null);
  return parsed.success
    ? {
        ok: false,
        code: parsed.data,
        message:
          parsed.data === 'AUTH_REQUIRED'
            ? 'Entre novamente para continuar. Os campos foram preservados.'
            : parsed.data === 'MFA_REQUIRED'
              ? 'Confirme o segundo fator para continuar. Os campos foram preservados.'
              : 'Um lançamento está indisponível para esta operação. Os campos foram preservados.',
        correlationId: crypto.randomUUID(),
      }
    : null;
}

export async function previewReview(input: unknown): Promise<CommandResult<ReviewPreview>> {
  const parsed = reviewPayloadSchema.safeParse(input);
  let result: CommandResult<ReviewPreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await requireAccess();
      const response = await client.rpc('preview_transaction_classification', {
        p_payload: parsed.data,
      });
      result = parseResult(response.error ? null : response.data, reviewPreviewSchema);
      if (result.ok) result = { ...result, data: validateReviewPreview(parsed.data, result.data) };
    } catch (error) {
      result = accessFailure(error) ?? parseResult(null, reviewPreviewSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.classification.preview')));
  return result;
}

export async function confirmReview(input: unknown): Promise<CommandResult<{ ids: string[] }>> {
  const parsed = confirmationSchema.safeParse(input);
  let result: CommandResult<{ ids: string[] }>;
  if (!parsed.success) result = invalid();
  else {
    try {
      validateReviewPreview(parsed.data.payload, parsed.data.preview);
    } catch {
      result = invalid();
      console.info(JSON.stringify(commandLog(result, 'transaction.classify')));
      return result;
    }
    try {
      const { client } = await requireAccess();
      const { payload, preview, key, reason } = parsed.data;
      const response = await client.rpc('classify_transactions', {
        p_payload: payload,
        p_preview: preview,
        p_version: 0,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, classifiedSchema);
    } catch (error) {
      result = accessFailure(error) ?? parseResult(null, classifiedSchema);
    }
  }
  console.info(JSON.stringify(commandLog(result, 'transaction.classify')));
  return result;
}

const selectionSchema = z
  .array(z.uuid())
  .min(1)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length);
const reloadedSchema = z.object({ records: z.array(reviewTransactionSchema) });
export async function reloadReviewRecords(
  input: unknown,
): Promise<CommandResult<{ records: ReviewTransaction[] }>> {
  const parsed = selectionSchema.safeParse(input);
  let result: CommandResult<{ records: ReviewTransaction[] }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client, membership } = await requireAccess();
      if (
        !membership.shared_policy_accepted_at ||
        membership.accepted_policy_version !== membership.shared_policy_version
      )
        throw new Error('FORBIDDEN');
      const response = await client
        .from('review_transactions_read')
        .select('*')
        .eq('household_id', membership.household_id)
        .in('id', parsed.data);
      if (response.error || !response.data) result = parseResult(null, reloadedSchema);
      else {
        if (response.data.length !== parsed.data.length) throw new Error('FORBIDDEN');
        const rows = new Map(response.data.map((raw) => [raw.id, raw]));
        const records = parsed.data.map((id) => {
          const raw = rows.get(id);
          if (!raw || raw.import_undone_at) throw new Error('FORBIDDEN');
          const record = reviewTransaction(raw);
          if (!record.success) throw new Error('PROVIDER_UNAVAILABLE');
          return record.data;
        });
        result = {
          ok: true,
          data: { records },
          version: 1,
          correlationId: crypto.randomUUID(),
        };
      }
    } catch (error) {
      result = accessFailure(error) ?? parseResult(null, reloadedSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.classification.reload')));
  return result;
}
