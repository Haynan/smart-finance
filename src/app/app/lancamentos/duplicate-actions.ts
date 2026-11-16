'use server';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { purchaseFields } from '@/domain/purchase-fields';
import { readDuplicateCandidate, readDuplicateMerge } from '@/server/transaction-duplicates';
import {
  duplicatePairPayloadSchema,
  duplicateMergePayloadSchema,
  duplicateMergePreviewSchema,
  duplicateMergeReversalPreviewSchema,
  duplicateIdentitySchema,
  validateDuplicateMergePreview,
  validateDuplicateMergeReversal,
  type DuplicateCandidate,
  type DuplicateMergeRecord,
  type DuplicateMergePreview,
  type DuplicateMergeReversalPreview,
} from '@/domain/transaction-duplicates';

const envelope = {
  version: z.number().int().positive(),
  key: z.uuid(),
  reason: purchaseFields.shape.reason,
};
const saved = z.strictObject({ id: z.uuid() });
const distinctSchema = z.strictObject({ ...envelope, payload: duplicatePairPayloadSchema });
const mergeSchema = z
  .strictObject({
    ...envelope,
    payload: duplicateMergePayloadSchema,
    preview: duplicateMergePreviewSchema,
  })
  .superRefine((value, ctx) => {
    try {
      validateDuplicateMergePreview(value.payload, value.preview);
      if (value.version !== value.preview.version || value.preview.blocked) throw new Error();
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['preview'],
        message: 'Revise a prévia e seus impedimentos antes de confirmar.',
      });
    }
  });
const reverseSchema = z
  .strictObject({ ...envelope, id: z.uuid(), preview: duplicateMergeReversalPreviewSchema })
  .superRefine((value, ctx) => {
    try {
      validateDuplicateMergeReversal({ id: value.id, version: value.version }, value.preview);
      if (value.preview.blocked) throw new Error();
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['preview'],
        message: 'Revise a associação e suas dependências atuais.',
      });
    }
  });
const reloadSchema = z.strictObject({ candidateId: z.uuid(), mergeId: z.uuid().nullable() });
const invalid = (): CommandResult<never> => ({
  ok: false,
  code: 'VALIDATION_ERROR',
  message: 'Revise as origens, identidades e a prévia antes de confirmar.',
  correlationId: crypto.randomUUID(),
});
function failure(error: unknown): CommandResult<never> {
  const code = z
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
    .safeParse(error instanceof Error ? error.message : null);
  return code.success
    ? {
        ok: false,
        code: code.data,
        message:
          code.data === 'AUTH_REQUIRED'
            ? 'Entre novamente para continuar. Seus campos foram preservados.'
            : code.data === 'MFA_REQUIRED'
              ? 'Confirme o segundo fator para continuar. Seus campos foram preservados.'
              : 'Uma origem ou associação está indisponível para esta sessão.',
        correlationId: crypto.randomUUID(),
      }
    : parseResult(null, z.never());
}
async function access() {
  const session = await requireAccess();
  if (
    !session.membership.shared_policy_accepted_at ||
    session.membership.accepted_policy_version !== session.membership.shared_policy_version
  )
    throw new Error('FORBIDDEN');
  return session;
}
export async function previewDuplicateMerge(
  input: unknown,
): Promise<CommandResult<DuplicateMergePreview>> {
  const parsed = duplicateMergePayloadSchema.safeParse(input);
  let result: CommandResult<DuplicateMergePreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const response = await client.rpc('preview_duplicate_merge', { p_payload: parsed.data });
      result = parseResult(response.error ? null : response.data, duplicateMergePreviewSchema);
      if (result.ok)
        result = { ...result, data: validateDuplicateMergePreview(parsed.data, result.data) };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.merge.preview')));
  return result;
}
export async function mergeDuplicates(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = mergeSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const { payload, preview, version, key, reason } = parsed.data;
      const response = await client.rpc('merge_duplicate_transactions', {
        p_payload: payload,
        p_preview: preview,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, saved);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.merge')));
  return result;
}
export async function markDuplicateDistinct(
  input: unknown,
): Promise<CommandResult<{ id: string }>> {
  const parsed = distinctSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const { payload, version, key, reason } = parsed.data;
      const response = await client.rpc('mark_duplicate_distinct', {
        p_payload: payload,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, saved);
      if (result.ok && result.data.id !== payload.candidateId) result = parseResult(null, saved);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.duplicate_distinct')));
  return result;
}
export async function previewDuplicateMergeReversal(
  input: unknown,
): Promise<CommandResult<DuplicateMergeReversalPreview>> {
  const parsed = duplicateIdentitySchema.safeParse(input);
  let result: CommandResult<DuplicateMergeReversalPreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const response = await client.rpc('preview_duplicate_merge_reversal', {
        p_id: parsed.data.id,
        p_version: parsed.data.version,
      });
      result = parseResult(
        response.error ? null : response.data,
        duplicateMergeReversalPreviewSchema,
      );
      if (result.ok)
        result = { ...result, data: validateDuplicateMergeReversal(parsed.data, result.data) };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.merge.reversal.preview')));
  return result;
}
export async function reverseDuplicateMerge(
  input: unknown,
): Promise<CommandResult<{ id: string }>> {
  const parsed = reverseSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const { id, preview, version, key, reason } = parsed.data;
      const response = await client.rpc('reverse_duplicate_merge', {
        p_id: id,
        p_preview: preview,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, saved);
      if (result.ok && result.data.id !== id) result = parseResult(null, saved);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.merge_reverse')));
  return result;
}
export async function reloadDuplicate(
  input: unknown,
): Promise<CommandResult<{ candidate: DuplicateCandidate; merge: DuplicateMergeRecord | null }>> {
  const parsed = reloadSchema.safeParse(input);
  let result: CommandResult<{ candidate: DuplicateCandidate; merge: DuplicateMergeRecord | null }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client, membership } = await access();
      const [candidate, merge] = await Promise.all([
        readDuplicateCandidate(client, membership.household_id, parsed.data.candidateId),
        parsed.data.mergeId
          ? readDuplicateMerge(client, membership.household_id, parsed.data.mergeId)
          : null,
      ]);
      if (
        !candidate ||
        candidate.id !== parsed.data.candidateId ||
        (parsed.data.mergeId !== null && (!merge || merge.id !== parsed.data.mergeId))
      )
        throw new Error('FORBIDDEN');
      result = {
        ok: true,
        data: { candidate, merge },
        version: candidate.version,
        correlationId: crypto.randomUUID(),
      };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transaction.duplicate.reload')));
  return result;
}
