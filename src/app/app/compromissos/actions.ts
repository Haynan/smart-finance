'use server';
import { z } from 'zod';
import {
  approvePurchase,
  approvalSchema,
  purchaseSchema,
  type PurchaseApproval,
} from '@/domain/money/responsibility';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const createdSchema = z.object({ id: z.uuid() });
const createInput = z.object({
  payload: purchaseSchema,
  preview: approvalSchema,
  key: z.uuid(),
  reason: z.string().trim().min(3).max(500),
});
export async function previewCommitment(value: unknown): Promise<CommandResult<PurchaseApproval>> {
  const parsed = purchaseSchema.safeParse(value);
  let result: CommandResult<PurchaseApproval>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise os campos da compra antes de continuar.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const response = await client.rpc('preview_commitment', { p_payload: parsed.data });
      result = parseResult(response.error ? null : response.data, approvalSchema);
      if (result.ok)
        result = {
          ...result,
          data: approvePurchase(
            parsed.data,
            result.data.incomeBasis ?? {
              status: 'unavailable',
              period: parsed.data.period,
              sourcePeriod: null,
              reason: 'MISSING',
            },
            result.data.members,
          ),
        };
    } catch {
      result = parseResult(null, approvalSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'commitment.preview')));
  return result;
}
export async function createCommitment(value: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = createInput.safeParse(value);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a compra, a prévia e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { payload, preview, key, reason } = parsed.data;
      const response = await client.rpc('create_commitment', {
        p_payload: payload,
        p_preview: preview,
        p_version: 0,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, createdSchema);
    } catch {
      result = parseResult(null, createdSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'commitment.create')));
  return result;
}
