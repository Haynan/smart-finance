'use server';

import { z } from 'zod';
import { civilDate } from '@/domain/dates/civil';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import {
  reimbursementPreviewSchema,
  reimbursementReason,
  reimbursementReversalSchema,
} from './reimbursement-contract';

const id = z.uuid();
const receipt = z.object({ id });
const command = { key: id, reason: reimbursementReason };
const applyCommand = z
  .strictObject({
    ...command,
    preview: reimbursementPreviewSchema,
    excess: z.literal('KEEP_PENDING').nullable(),
  })
  .refine(({ excess, preview }) => (excess !== null) === (preview.excessCents !== '0'));
const reverseCommand = z.strictObject({ ...command, preview: reimbursementReversalSchema });

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise a prévia, a justificativa e a destinação do excedente.',
    correlationId: crypto.randomUUID(),
  };
}

function unavailable(error: unknown): CommandResult<never> {
  const code = z
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
    .safeParse(error instanceof Error ? error.message : null);
  return code.success
    ? {
        ok: false,
        code: code.data,
        message: 'A sessão precisa de acesso vigente às finanças.',
        correlationId: crypto.randomUUID(),
      }
    : parseResult(null, z.never());
}

async function authorizedClient() {
  const { client, membership } = await requireAccess();
  if (
    !membership.shared_policy_accepted_at ||
    membership.accepted_policy_version !== membership.shared_policy_version
  )
    throw new Error('FORBIDDEN');
  return client;
}

export async function previewCoupleReimbursement(transferId: string) {
  if (!id.safeParse(transferId).success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_couple_reimbursement', { p_id: transferId });
    const result = parseResult(response.error ? null : response.data, reimbursementPreviewSchema);
    return result.ok && result.data.id !== transferId
      ? parseResult(null, reimbursementPreviewSchema)
      : result;
  } catch (error) {
    return unavailable(error);
  }
}

export async function previewCoupleReimbursementReversal(transferId: string, date: string) {
  if (!id.safeParse(transferId).success || !civilDate.safeParse(date).success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_couple_reimbursement_reversal', {
      p_id: transferId,
      p_date: date,
    });
    const result = parseResult(response.error ? null : response.data, reimbursementReversalSchema);
    return result.ok && (result.data.id !== transferId || result.data.reversalDate !== date)
      ? parseResult(null, reimbursementReversalSchema)
      : result;
  } catch (error) {
    return unavailable(error);
  }
}

function confirmed(value: unknown, transferId: string, version: number) {
  const result = parseResult(value, receipt);
  return result.ok && (result.data.id !== transferId || result.version !== version + 1)
    ? parseResult(null, receipt)
    : result;
}

export async function recordCoupleReimbursement(input: unknown) {
  const parsed = applyCommand.safeParse(input);
  if (!parsed.success) return invalid();
  const { preview, key, reason, excess } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('record_couple_reimbursement', {
      p_id: preview.id,
      // O gerador tipa os parâmetros text como string. O SQL aceita NULL sem excedente.
      p_excess: excess as string,
      p_preview: preview,
      p_version: preview.version,
      p_key: key,
      p_reason: reason,
    });
    result = confirmed(response.error ? null : response.data, preview.id, preview.version);
  } catch (error) {
    result = unavailable(error);
  }
  console.info(JSON.stringify(commandLog(result, 'reimbursement.record')));
  return result;
}

export async function reverseCoupleReimbursement(input: unknown) {
  const parsed = reverseCommand.safeParse(input);
  if (!parsed.success) return invalid();
  const { preview, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('reverse_couple_reimbursement', {
      p_id: preview.id,
      p_date: preview.reversalDate,
      p_preview: preview,
      p_version: preview.version,
      p_key: key,
      p_reason: reason,
    });
    result = confirmed(response.error ? null : response.data, preview.id, preview.version);
  } catch (error) {
    result = unavailable(error);
  }
  console.info(JSON.stringify(commandLog(result, 'reimbursement.reverse')));
  return result;
}
