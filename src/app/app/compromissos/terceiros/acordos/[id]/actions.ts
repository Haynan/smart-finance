'use server';

import { isDeepStrictEqual } from 'node:util';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { debtAgreementPayloadSchema, debtAgreementPreviewSchema } from '@/domain/debt-agreement';
import { purchaseFields } from '@/domain/purchase-fields';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const saved = z.object({ id: z.uuid() });
const command = z
  .strictObject({
    payload: debtAgreementPayloadSchema,
    preview: debtAgreementPreviewSchema,
    version: z.number().int().nonnegative(),
    key: z.uuid(),
    reason: purchaseFields.shape.reason,
  })
  .refine(
    ({ payload, preview, version }) =>
      version === payload.debtVersion && isDeepStrictEqual(payload, preview.payload),
  );
const actions = {
  RENEGOTIATE: 'debt.renegotiate',
  FORGIVE: 'debt.forgive',
  CANCEL: 'debt.cancel',
} as const;

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise os dados e a justificativa do acordo.',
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

export async function previewDebtAgreement(input: unknown) {
  const parsed = debtAgreementPayloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_debt_agreement', { p_payload: parsed.data });
    const result = parseResult(response.error ? null : response.data, debtAgreementPreviewSchema);
    return result.ok && !isDeepStrictEqual(parsed.data, result.data.payload)
      ? parseResult(null, debtAgreementPreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function recordDebtAgreement(input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, version, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('record_debt_agreement', {
      p_payload: payload,
      p_preview: preview,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (result.ok && (result.data.id !== payload.debtId || result.version !== version + 1))
      result = parseResult(null, saved);
  } catch (error) {
    result = failure(error);
  }
  if (result.ok) {
    const base = '/app/compromissos/terceiros';
    revalidatePath(`${base}/acordos/${payload.debtId}`);
    revalidatePath(
      `${base}${preview.kind === 'THIRD_PARTY_CARD' ? '/cartoes' : ''}/${payload.debtId}`,
    );
  }
  console.info(JSON.stringify(commandLog(result, actions[payload.action])));
  return result;
}
