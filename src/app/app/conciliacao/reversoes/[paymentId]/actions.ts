'use server';

import { z } from 'zod';
import {
  bankReconciliationReversalPayloadSchema,
  bankReconciliationReversalPreviewSchema,
  type BankReconciliationReversalPayload,
} from '@/domain/bank-reconciliation-reversal';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const receipt = z.object({ id: z.uuid() });
const command = z
  .strictObject({
    payload: bankReconciliationReversalPayloadSchema,
    preview: bankReconciliationReversalPreviewSchema,
    key: z.uuid(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine(({ payload, preview }) => sameChoice(payload, preview.payload));

function sameChoice(
  left: BankReconciliationReversalPayload,
  right: BankReconciliationReversalPayload,
) {
  return (
    left.paymentId === right.paymentId &&
    left.paymentVersion === right.paymentVersion &&
    left.postingDate === right.postingDate &&
    left.allocations.length === right.allocations.length &&
    left.allocations.every(({ obligationId, cents }) =>
      right.allocations.some(
        (entry) => entry.obligationId === obligationId && entry.cents === cents,
      ),
    )
  );
}

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise a data, os valores e a justificativa da reversão.',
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

export async function previewBankReconciliationReversal(input: unknown) {
  const payload = bankReconciliationReversalPayloadSchema.safeParse(input);
  if (!payload.success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_bank_reconciliation_reversal', {
      p_payload: payload.data,
    });
    const result = parseResult(
      response.error ? null : response.data,
      bankReconciliationReversalPreviewSchema,
    );
    return result.ok && !sameChoice(payload.data, result.data.payload)
      ? parseResult(null, bankReconciliationReversalPreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function recordBankReconciliationReversal(input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('record_bank_reconciliation_reversal', {
      p_payload: payload,
      p_preview: preview,
      p_version: payload.paymentVersion,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, receipt);
    if (
      result.ok &&
      (result.data.id !== payload.paymentId || result.version !== preview.resultPaymentVersion)
    )
      result = parseResult(null, receipt);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'bank_reconciliation.reverse')));
  return result;
}
