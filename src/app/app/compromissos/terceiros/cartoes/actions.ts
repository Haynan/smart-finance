'use server';

import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  thirdPartyCardPayloadSchema,
  thirdPartyCardPreviewSchema,
} from '@/domain/third-party-card';
import { purchaseFields } from '@/domain/purchase-fields';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const saved = z.object({ id: z.uuid() });
const command = z
  .strictObject({
    payload: thirdPartyCardPayloadSchema,
    preview: thirdPartyCardPreviewSchema,
    version: z.literal(0),
    key: z.uuid(),
    reason: purchaseFields.shape.reason,
  })
  .refine(({ payload, preview }) => isDeepStrictEqual(payload, preview.payload));

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise a compra, os calendários e a justificativa.',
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

export async function previewThirdPartyCard(input: unknown) {
  const parsed = thirdPartyCardPayloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_third_party_card', { p_payload: parsed.data });
    const result = parseResult(response.error ? null : response.data, thirdPartyCardPreviewSchema);
    return result.ok && !isDeepStrictEqual(parsed.data, result.data.payload)
      ? parseResult(null, thirdPartyCardPreviewSchema)
      : result;
  } catch (error) {
    return failure(error);
  }
}

export async function createThirdPartyCard(input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, version, key, reason } = parsed.data;
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('create_third_party_card', {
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
  console.info(JSON.stringify(commandLog(result, 'third_party_card.create')));
  return result;
}
