'use server';
import { z } from 'zod';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import { requireAccess } from '@/server/auth/access';
import {
  readTransferLegs,
  readTransferLink,
  readTransferCandidates,
  type TransferCandidates,
} from '@/server/transfers';
import { purchaseFields } from '@/domain/purchase-fields';
import {
  transferPayloadSchema,
  transferPreviewSchema,
  transferReversalPreviewSchema,
  transferIdentitySchema,
  transferSearchSchema,
  validateTransferPreview,
  validateTransferReversal,
  type TransferPreview,
  type TransferReversalPreview,
  type TransferLeg,
  type TransferRecord,
} from '@/domain/transfers';

const envelope = { key: z.uuid(), reason: purchaseFields.shape.reason };
const savedSchema = z.object({ id: z.uuid() });
const saveSchema = z
  .strictObject({
    ...envelope,
    payload: transferPayloadSchema,
    preview: transferPreviewSchema,
    version: z.number().int().nonnegative(),
  })
  .superRefine((value, ctx) => {
    try {
      validateTransferPreview(value.payload, value.preview);
      if (value.version !== value.preview.version) throw new Error('VERSION_CONFLICT');
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['preview'],
        message: 'Revise o vínculo e a versão antes de confirmar.',
      });
    }
  });
const reverseSchema = transferIdentitySchema
  .extend({ ...envelope, preview: transferReversalPreviewSchema })
  .superRefine((value, ctx) => {
    try {
      validateTransferReversal({ id: value.id, version: value.version }, value.preview);
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['preview'],
        message: 'Revise a reversão e sua versão antes de confirmar.',
      });
    }
  });
const reloadSchema = z.strictObject({
  id: z.uuid().nullable(),
  transactionIds: z
    .array(z.uuid())
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length),
});
const invalid = (): CommandResult<never> => ({
  ok: false,
  code: 'VALIDATION_ERROR',
  message: 'Revise as origens, a finalidade e a prévia antes de confirmar.',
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
              : 'Uma origem ou vínculo está indisponível para esta sessão.',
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

export async function previewTransfer(input: unknown): Promise<CommandResult<TransferPreview>> {
  const parsed = transferPayloadSchema.safeParse(input);
  let result: CommandResult<TransferPreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const response = await client.rpc('preview_transfer_link', { p_payload: parsed.data });
      result = parseResult(response.error ? null : response.data, transferPreviewSchema);
      if (result.ok)
        result = { ...result, data: validateTransferPreview(parsed.data, result.data) };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transfer.preview')));
  return result;
}
export async function saveTransfer(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = saveSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const { payload, preview, version, key, reason } = parsed.data;
      const response = await client.rpc('save_transfer_link', {
        p_payload: payload,
        p_preview: preview,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, savedSchema);
      if (result.ok && payload.id !== null && result.data.id !== payload.id)
        result = parseResult(null, savedSchema);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transfer.save')));
  return result;
}
export async function previewTransferReversal(
  input: unknown,
): Promise<CommandResult<TransferReversalPreview>> {
  const parsed = transferIdentitySchema.safeParse(input);
  let result: CommandResult<TransferReversalPreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const response = await client.rpc('preview_transfer_reversal', {
        p_id: parsed.data.id,
        p_version: parsed.data.version,
      });
      result = parseResult(response.error ? null : response.data, transferReversalPreviewSchema);
      if (result.ok)
        result = { ...result, data: validateTransferReversal(parsed.data, result.data) };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transfer.reversal.preview')));
  return result;
}
export async function reverseTransfer(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = reverseSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const { id, preview, version, key, reason } = parsed.data;
      const response = await client.rpc('reverse_transfer_link', {
        p_id: id,
        p_preview: preview,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, savedSchema);
      if (result.ok && result.data.id !== id) result = parseResult(null, savedSchema);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transfer.reverse')));
  return result;
}
export async function reloadTransfer(
  input: unknown,
): Promise<CommandResult<{ record: TransferRecord | null; legs: TransferLeg[] }>> {
  const parsed = reloadSchema.safeParse(input);
  let result: CommandResult<{ record: TransferRecord | null; legs: TransferLeg[] }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client, membership } = await access();
      const [record, legs] = await Promise.all([
        parsed.data.id ? readTransferLink(client, membership.household_id, parsed.data.id) : null,
        readTransferLegs(client, membership.household_id, parsed.data.transactionIds),
      ]);
      if (!legs || (parsed.data.id !== null && !record)) throw new Error('FORBIDDEN');
      result = {
        ok: true,
        data: { record, legs },
        version: record?.version ?? 1,
        correlationId: crypto.randomUUID(),
      };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transfer.reload')));
  return result;
}
export async function searchTransferCandidates(
  input: unknown,
): Promise<CommandResult<TransferCandidates>> {
  const parsed = transferSearchSchema.safeParse(input);
  let result: CommandResult<TransferCandidates>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client, membership } = await access();
      const data = await readTransferCandidates(client, membership.household_id, parsed.data);
      result = data
        ? { ok: true, data, version: 1, correlationId: crypto.randomUUID() }
        : failure(null);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'transfer.candidates')));
  return result;
}
