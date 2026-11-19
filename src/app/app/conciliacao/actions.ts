'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  bankReconciliationPayloadSchema,
  bankReconciliationPreviewSchema,
  type BankReconciliationPayload,
  type BankReconciliationPreview,
} from '@/domain/bank-reconciliation';
import { incomePeriod } from '@/domain/money/income';
import {
  evidencePayloadSchema,
  evidencePreviewSchema,
  reconciliationTargetsSchema,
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

function invalid(message = 'Revise a evidência e a justificativa.'): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message,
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

const allocationPicker = z.strictObject({
  period: incomePeriod,
  page: z.number().int().min(1).max(99999),
  debtOnly: z.literal(true).optional(),
});
const invalidAllocation = 'Revise a alocação, as contribuições e a justificativa.';

export async function listAllocationTargets(input: unknown) {
  const parsed = allocationPicker.safeParse(input);
  if (!parsed.success) return invalid('Revise a competência das obrigações.');
  try {
    const client = await authorizedClient();
    const { period, page, debtOnly } = parsed.data;
    const reader = debtOnly ? 'list_debt_reconciliation_targets' : 'list_reconciliation_targets';
    const response = await client.rpc(reader, {
      p_period: period,
      p_page: page,
    });
    const result = parseResult(response.error ? null : response.data, reconciliationTargetsSchema);
    return result.ok &&
      (result.data.page !== page || (debtOnly && result.data.rows.some((row) => !row.targetKind)))
      ? parseResult(null, reconciliationTargetsSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

function sameAllocation(payload: BankReconciliationPayload, preview: BankReconciliationPreview) {
  const first = preview.paymentVersion === 0;
  return (
    payload.transactionId === preview.transactionId &&
    payload.transactionVersion === preview.transactionVersion &&
    payload.confirmCash === preview.confirmCash &&
    payload.contributions.every((amount, index) => amount === preview.contributions[index]) &&
    (!first || payload.allocations.length === preview.allocations.length) &&
    payload.allocations.every((requested) => {
      const row = preview.allocations.find(
        ({ obligationId }) => obligationId === requested.obligationId,
      );
      return (
        row &&
        row.obligationVersion === requested.obligationVersion &&
        (first ? row.cents === requested.cents : BigInt(row.cents) >= BigInt(requested.cents)) &&
        ((!first && requested.reportVersion === null) ||
          (row.report?.version ?? null) === requested.reportVersion)
      );
    })
  );
}

const allocationCommand = z
  .strictObject({
    payload: bankReconciliationPayloadSchema,
    preview: bankReconciliationPreviewSchema,
    key: z.uuid(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine(({ payload, preview }) => sameAllocation(payload, preview));

export async function previewReconciliationAllocation(input: unknown) {
  const payload = bankReconciliationPayloadSchema.safeParse(input);
  if (!payload.success) return invalid(invalidAllocation);
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_bank_reconciliation', { p_payload: payload.data });
    const result = parseResult(
      response.error ? null : response.data,
      bankReconciliationPreviewSchema,
    );
    return result.ok && !sameAllocation(payload.data, result.data)
      ? parseResult(null, bankReconciliationPreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function confirmReconciliationAllocation(input: unknown) {
  const parsed = allocationCommand.safeParse(input);
  if (!parsed.success) return invalid(invalidAllocation);
  const { payload, preview, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('record_bank_reconciliation', {
      p_payload: payload,
      p_preview: preview,
      p_version: preview.paymentVersion,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (
      result.ok &&
      (result.version <= preview.paymentVersion ||
        (preview.paymentId !== null && result.data.id !== preview.paymentId))
    )
      result = parseResult(null, saved);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'bank_reconciliation.record')));
  // A obrigação pode sair da fila. O detalhe mantém o recibo local até a próxima navegação.
  return result;
}
