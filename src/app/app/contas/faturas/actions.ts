'use server';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import {
  cardBillPayloadSchema,
  cardBillPreviewSchema,
  cardBillSaveSchema,
  validateCardBillPreview,
  type CardBillPreview,
} from '@/domain/card-bills';
import {
  cardBillPaymentCommandSchema,
  cardBillPaymentPayloadSchema,
  cardBillPaymentPreviewSchema,
  matchesCardBillPaymentPreview,
  type CardBillPaymentPreview,
} from '@/domain/money/card-bill-payments';
import {
  cardBillAdjustmentCommandSchema,
  cardBillAdjustmentPayloadSchema,
  cardBillAdjustmentPreviewSchema,
  matchesCardBillAdjustmentPreview,
  type CardBillAdjustmentPreview,
} from '@/domain/card-bill-adjustments';

const saved = z.strictObject({ id: z.uuid() });
function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise os dados e a prévia da fatura.',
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
        message:
          code.data === 'AUTH_REQUIRED'
            ? 'Entre novamente. Seus campos foram preservados.'
            : code.data === 'MFA_REQUIRED'
              ? 'Confirme o segundo fator. Seus campos foram preservados.'
              : 'Fatura indisponível para esta sessão.',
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
export async function previewCardBill(input: unknown): Promise<CommandResult<CardBillPreview>> {
  const parsed = cardBillPayloadSchema.safeParse(input);
  let result: CommandResult<CardBillPreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const response = await client.rpc('preview_card_bill', { p_payload: parsed.data });
      result = parseResult(response.error ? null : response.data, cardBillPreviewSchema);
      if (result.ok)
        result = { ...result, data: validateCardBillPreview(parsed.data, result.data) };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'card_bill.preview')));
  return result;
}
export async function saveCardBill(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = cardBillSaveSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await access();
      const { payload, preview, version, key, reason } = parsed.data;
      const response = await client.rpc('save_card_bill', {
        p_payload: payload,
        p_preview: preview,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, saved);
      if (
        result.ok &&
        (result.version !== version + 1 || (payload.id !== null && result.data.id !== payload.id))
      )
        result = parseResult(null, saved);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'card_bill.save')));
  return result;
}

export async function previewCardBillPayment(
  input: unknown,
): Promise<CommandResult<CardBillPaymentPreview>> {
  const parsed = cardBillPaymentPayloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  let result: CommandResult<CardBillPaymentPreview>;
  try {
    const { client } = await access();
    const response = await client.rpc('preview_card_bill_payment', { p_payload: parsed.data });
    result = parseResult(response.error ? null : response.data, cardBillPaymentPreviewSchema);
    if (
      result.ok &&
      (result.version !== Math.max(1, parsed.data.paymentVersion) ||
        !matchesCardBillPaymentPreview(parsed.data, result.data))
    )
      result = parseResult(null, cardBillPaymentPreviewSchema);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'card_bill.payment_preview')));
  return result;
}

export async function recordCardBillPayment(
  input: unknown,
): Promise<CommandResult<{ id: string }>> {
  const parsed = cardBillPaymentCommandSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, expectedVersion, idempotencyKey, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const { client } = await access();
    const response = await client.rpc('record_card_bill_payment', {
      p_payload: payload,
      p_preview: preview,
      p_version: expectedVersion,
      p_key: idempotencyKey,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    const nextVersion = expectedVersion + (payload.operation === 'REVIEW_PENDING' ? 2 : 1);
    if (
      result.ok &&
      (result.version !== nextVersion ||
        (payload.paymentId !== null && result.data.id !== payload.paymentId))
    )
      result = parseResult(null, saved);
    if (result.ok) {
      revalidatePath(`/app/contas/faturas/${payload.billId}`);
      if (preview.contextBefore && preview.contextBefore.billId !== payload.billId)
        revalidatePath(`/app/contas/faturas/${preview.contextBefore.billId}`);
    }
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'card_bill.payment_record')));
  return result;
}

export async function previewCardBillAdjustment(
  input: unknown,
): Promise<CommandResult<CardBillAdjustmentPreview>> {
  const parsed = cardBillAdjustmentPayloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  let result: CommandResult<CardBillAdjustmentPreview>;
  try {
    const { client } = await access();
    const response = await client.rpc('preview_card_bill_adjustment', { p_payload: parsed.data });
    result = parseResult(response.error ? null : response.data, cardBillAdjustmentPreviewSchema);
    if (
      result.ok &&
      (result.version !== parsed.data.billVersion ||
        !matchesCardBillAdjustmentPreview(parsed.data, result.data))
    )
      result = parseResult(null, cardBillAdjustmentPreviewSchema);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'card_bill.adjustment_preview')));
  return result;
}

export async function recordCardBillAdjustment(
  input: unknown,
): Promise<CommandResult<{ id: string }>> {
  const parsed = cardBillAdjustmentCommandSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, expectedVersion, idempotencyKey, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const { client } = await access();
    const response = await client.rpc('record_card_bill_adjustment', {
      p_payload: payload,
      p_preview: preview,
      p_version: expectedVersion,
      p_key: idempotencyKey,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (
      result.ok &&
      result.version !== expectedVersion + 1 &&
      (payload.kind !== 'REFUND' || result.version !== expectedVersion)
    )
      result = parseResult(null, saved);
    if (result.ok) revalidatePath(`/app/contas/faturas/${payload.billId}`);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'card_bill.adjustment_record')));
  return result;
}
