'use server';

import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  cashLoanPayloadSchema,
  cashLoanPreviewSchema,
  cashLoanReceiptOptionSchema,
} from '@/domain/cash-loans';
import { incomePeriod } from '@/domain/money/income';
import { purchaseFields } from '@/domain/purchase-fields';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const receipts = z.object({
  page: z.number().int().positive(),
  pageSize: z.literal(20),
  total: z.number().int().nonnegative(),
  rows: z.array(cashLoanReceiptOptionSchema).max(20),
});
const lookup = z.strictObject({ period: incomePeriod, page: z.number().int().min(1).max(99999) });
const saved = z.object({ id: z.uuid() });
const command = z
  .strictObject({
    payload: cashLoanPayloadSchema,
    preview: cashLoanPreviewSchema,
    version: z.literal(0),
    key: z.uuid(),
    reason: purchaseFields.shape.reason,
  })
  .refine(({ payload, preview }) => isDeepStrictEqual(payload, preview.payload));
export type CashLoanReceiptPage = z.infer<typeof receipts>;

function invalid(message = 'Revise os dados do empréstimo.'): CommandResult<never> {
  return { ok: false, code: 'VALIDATION_ERROR', message, correlationId: crypto.randomUUID() };
}

function failure(error: unknown): CommandResult<never> {
  const code = z
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
    .safeParse(error instanceof Error ? error.message : null);
  return code.success
    ? {
        ok: false,
        code: code.data,
        message: 'Confirme seu acesso às finanças da família.',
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

export async function listCashLoanReceipts(input: unknown) {
  const parsed = lookup.safeParse(input);
  if (!parsed.success) return invalid('Informe uma competência válida para buscar entradas.');
  try {
    const client = await authorizedClient();
    const response = await client.rpc('list_cash_loan_receipts', {
      p_period: parsed.data.period,
      p_page: parsed.data.page,
    });
    const result = parseResult(response.error ? null : response.data, receipts);
    return result.ok &&
      (result.data.page !== parsed.data.page ||
        result.data.rows.some(
          ({ civilDate }) => civilDate.slice(0, 7) !== parsed.data.period.slice(0, 7),
        ))
      ? parseResult(null, receipts)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function previewCashLoan(input: unknown) {
  const parsed = cashLoanPayloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_cash_loan', { p_payload: parsed.data });
    const result = parseResult(response.error ? null : response.data, cashLoanPreviewSchema);
    return result.ok && !isDeepStrictEqual(parsed.data, result.data.payload)
      ? parseResult(null, cashLoanPreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function createCashLoan(input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, version, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('create_cash_loan', {
      p_payload: payload,
      p_preview: preview,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (result.ok && result.version !== 1) result = parseResult(null, saved);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'cash_loan.create')));
  return result;
}
