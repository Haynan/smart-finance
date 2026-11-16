'use server';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import {
  cardBillPayloadSchema,
  cardBillPreviewSchema,
  cardBillSaveSchema,
  validateCardBillPreview,
  type CardBillPreview,
} from '@/domain/card-bills';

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
