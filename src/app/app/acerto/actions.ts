'use server';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import {
  paymentPayloadSchema,
  paymentPreviewSchema,
  validatePaymentPreview,
  reversalPreviewSchema,
  type ReversalPreview,
  type PaymentPreview,
} from '@/domain/money/payments';
import { civilDate } from '@/domain/dates/civil';
import { purchaseFields } from '@/domain/purchase-fields';
import { openingPayloadSchema } from '@/domain/money/opening';
import { parseResult, commandLog, type CommandResult } from '@/server/commands/result';

const created = z.object({ id: z.uuid() });
const envelope = z.object({ key: z.uuid(), reason: purchaseFields.shape.reason });
export async function previewPayment(input: unknown): Promise<CommandResult<PaymentPreview>> {
  const parsed = paymentPayloadSchema.safeParse(input);
  let result: CommandResult<PaymentPreview>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a data e as contribuições do pagamento.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const response = await client.rpc('preview_payment', { p_payload: parsed.data });
      result = parseResult(response.error ? null : response.data, paymentPreviewSchema);
      if (result.ok) result = { ...result, data: validatePaymentPreview(result.data) };
    } catch {
      result = parseResult(null, paymentPreviewSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'payment.preview')));
  return result;
}
export async function recordPayment(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = envelope
    .extend({ payload: paymentPayloadSchema, preview: paymentPreviewSchema })
    .safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise o pagamento, a prévia e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { payload, preview, key, reason } = parsed.data;
      const response = await client.rpc('record_payment', {
        p_payload: payload,
        p_preview: preview,
        p_version: preview.paymentVersion,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch {
      result = parseResult(null, created);
    }
  console.info(JSON.stringify(commandLog(result, 'payment.record')));
  return result;
}
export async function reversePayment(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = envelope
    .extend({
      id: z.uuid(),
      date: civilDate,
      version: z.number().int().positive(),
      preview: reversalPreviewSchema,
    })
    .safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a data, a versão e o motivo da reversão.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { id, date, version, key, reason, preview } = parsed.data;
      const response = await client.rpc('reverse_payment', {
        p_id: id,
        p_date: date,
        p_version: version,
        p_key: key,
        p_reason: reason,
        p_preview: preview,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch {
      result = parseResult(null, created);
    }
  console.info(JSON.stringify(commandLog(result, 'payment.reverse')));
  return result;
}

export async function previewPaymentReversal(
  input: unknown,
): Promise<CommandResult<ReversalPreview>> {
  const parsed = z
    .object({ id: z.uuid(), date: civilDate, version: z.number().int().positive() })
    .safeParse(input);
  let result: CommandResult<ReversalPreview>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a data e a origem da reversão.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { id, date, version } = parsed.data;
      const response = await client.rpc('preview_payment_reversal', {
        p_id: id,
        p_date: date,
        p_version: version,
      });
      result = parseResult(response.error ? null : response.data, reversalPreviewSchema);
    } catch {
      result = parseResult(null, reversalPreviewSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'payment.reversal_preview')));
  return result;
}

export async function proposeOpening(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = envelope.extend({ payload: openingPayloadSchema }).safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise o saldo inicial e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { payload, key, reason } = parsed.data;
      const response = await client.rpc('propose_opening_balance', {
        p_payload: payload,
        p_version: 0,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch {
      result = parseResult(null, created);
    }
  console.info(JSON.stringify(commandLog(result, 'opening.propose')));
  return result;
}
const openingChange = envelope.extend({ id: z.uuid(), version: z.number().int().positive() });
export async function acceptOpening(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = openingChange.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise o aceite e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { id, version, key, reason } = parsed.data;
      const response = await client.rpc('accept_opening_balance', {
        p_id: id,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch {
      result = parseResult(null, created);
    }
  console.info(JSON.stringify(commandLog(result, 'opening.accept')));
  return result;
}
export async function reverseOpening(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = openingChange.extend({ date: civilDate }).safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a reversão do saldo inicial.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { id, date, version, key, reason } = parsed.data;
      const response = await client.rpc('reverse_opening_balance', {
        p_id: id,
        p_date: date,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch {
      result = parseResult(null, created);
    }
  console.info(JSON.stringify(commandLog(result, 'opening.reverse')));
  return result;
}
