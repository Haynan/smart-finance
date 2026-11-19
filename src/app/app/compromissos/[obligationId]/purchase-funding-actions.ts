'use server';

import { isDeepStrictEqual } from 'node:util';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  purchaseFundingPayloadSchema,
  purchaseFundingPreviewSchema,
} from '@/domain/purchase-funding';
import { purchaseFields } from '@/domain/purchase-fields';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const saved = z.object({ id: z.uuid() });
const command = z
  .strictObject({
    payload: purchaseFundingPayloadSchema,
    preview: purchaseFundingPreviewSchema,
    version: z.number().int().nonnegative(),
    key: z.uuid(),
    reason: purchaseFields.shape.reason,
  })
  .refine(
    ({ payload, preview, version }) =>
      version === payload.fundingVersion &&
      isDeepStrictEqual(payload, preview.payload) &&
      (payload.action !== 'LINK' || !preview.shareDifference || payload.confirmShareDifference),
  );
const eventNames = {
  LINK: 'funding.link',
  CLEAR: 'funding.clear',
  OWN_FUNDS: 'funding.own_funds',
} as const;

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise os dados e a justificativa da origem.',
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

export async function previewPurchaseFunding(input: unknown) {
  const parsed = purchaseFundingPayloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_purchase_funding', { p_payload: parsed.data });
    const result = parseResult(response.error ? null : response.data, purchaseFundingPreviewSchema);
    return result.ok && !isDeepStrictEqual(parsed.data, result.data.payload)
      ? parseResult(null, purchaseFundingPreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function recordPurchaseFunding(input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, version, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('record_purchase_funding', {
      p_payload: payload,
      p_preview: preview,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (result.ok && (result.data.id !== payload.obligationId || result.version !== version + 1))
      result = parseResult(null, saved);
  } catch (error) {
    result = failure(error);
  }
  if (result.ok) {
    revalidatePath('/app/compromissos');
    revalidatePath(`/app/compromissos/${payload.obligationId}`);
  }
  console.info(JSON.stringify(commandLog(result, eventNames[payload.action])));
  return result;
}
