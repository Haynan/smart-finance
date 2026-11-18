'use server';

import { z } from 'zod';
import {
  bankDifferencePayloadSchema,
  bankDifferencePreviewSchema,
  type BankDifferencePayload,
} from '@/domain/bank-difference';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const saved = z.object({ id: z.uuid() });
const command = z
  .strictObject({
    payload: bankDifferencePayloadSchema,
    preview: bankDifferencePreviewSchema,
    key: z.uuid(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine(({ payload, preview }) => matches(payload, preview.payload));

function matches(left: BankDifferencePayload, right: BankDifferencePayload) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise a explicação da diferença e a justificativa.',
    correlationId: crypto.randomUUID(),
  };
}

function failure(error: unknown): CommandResult<never> {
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

export async function previewAllocationDifference(input: unknown) {
  const payload = bankDifferencePayloadSchema.safeParse(input);
  if (!payload.success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_bank_difference', { p_payload: payload.data });
    const result = parseResult(response.error ? null : response.data, bankDifferencePreviewSchema);
    return result.ok && !matches(payload.data, result.data.payload)
      ? parseResult(null, bankDifferencePreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function saveAllocationDifference(input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('record_bank_difference', {
      p_payload: payload,
      p_preview: preview,
      p_version: payload.explanationVersion,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (result.ok && result.version !== payload.explanationVersion + 1)
      result = parseResult(null, saved);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'bank_difference.record')));
  return result;
}
