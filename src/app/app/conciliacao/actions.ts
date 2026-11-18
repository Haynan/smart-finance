'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  evidencePayloadSchema,
  evidencePreviewSchema,
  type EvidencePayload,
} from '@/domain/payment-match';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const saved = z.object({ id: z.uuid() });
const evidenceCommand = z
  .strictObject({
    payload: evidencePayloadSchema,
    preview: evidencePreviewSchema,
    key: z.uuid(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine(({ payload, preview }) => sameChoice(payload, preview.payload));

function sameChoice(left: EvidencePayload, right: EvidencePayload) {
  return (
    left.obligationId === right.obligationId &&
    left.obligationVersion === right.obligationVersion &&
    left.transactionId === right.transactionId &&
    left.transactionVersion === right.transactionVersion &&
    left.kind === right.kind
  );
}

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise a evidência e a justificativa.',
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

export async function previewPaymentMatchEvidence(input: unknown) {
  const payload = evidencePayloadSchema.safeParse(input);
  if (!payload.success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_payment_match_evidence', {
      p_payload: payload.data,
    });
    const result = parseResult(response.error ? null : response.data, evidencePreviewSchema);
    return result.ok && !sameChoice(payload.data, result.data.payload)
      ? parseResult(null, evidencePreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function approvePaymentMatchEvidence(input: unknown) {
  const parsed = evidenceCommand.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('approve_payment_match_evidence', {
      p_payload: payload,
      p_preview: preview,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (result.ok && result.version !== preview.evidenceVersion + 1)
      result = parseResult(null, saved);
  } catch (error) {
    result = failure(error);
  }
  if (result.ok) revalidatePath(`/app/conciliacao/${payload.obligationId}`);
  console.info(JSON.stringify(commandLog(result, 'payment_match.approve_evidence')));
  return result;
}
