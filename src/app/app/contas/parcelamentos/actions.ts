'use server';

import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import {
  cardPurchasePlanTermsSchema,
  previewCardPurchasePlan as calculate,
  type CardPurchasePlanPreview,
  type CardPurchasePlanTerms,
} from '@/domain/card-purchase-plans';
import { incomeBasisSchema, resolveIncomeBasis } from '@/domain/money/income';
import { purchaseFields } from '@/domain/purchase-fields';

const payloadSchema = cardPurchasePlanTermsSchema.extend({ adoptOccurrences: z.tuple([]) });
const termsOnly = cardPurchasePlanTermsSchema.strip();
const saveSchema = z.strictObject({
  payload: payloadSchema,
  preview: z.unknown(),
  version: z.literal(0),
  key: z.uuid(),
  reason: purchaseFields.shape.reason,
});
const idSchema = z.strictObject({ id: z.uuid() });
const previewBasisSchema = z.object({
  approval: z.object({
    members: z.tuple([z.uuid(), z.uuid()]),
    incomeBasis: incomeBasisSchema.nullable(),
  }),
});

function exactPreview(terms: CardPurchasePlanTerms, value: unknown) {
  const { approval } = previewBasisSchema.parse(value);
  const period = `${terms.contractDate.slice(0, 7)}-01`;
  const expected = calculate(
    terms,
    approval.incomeBasis ?? resolveIncomeBasis(period, approval.members, []),
    approval.members,
  );
  if (!isDeepStrictEqual(value, expected)) throw new Error('Prévia inconsistente.');
  return expected;
}

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise os dados e gere uma nova prévia do parcelamento.',
    correlationId: crypto.randomUUID(),
  };
}

function failure(error: unknown): CommandResult<never> {
  const parsed = z
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
    .safeParse(error instanceof Error ? error.message : null);
  return parsed.success
    ? {
        ok: false,
        code: parsed.data,
        message: 'A sessão precisa estar autorizada para conferir o parcelamento.',
        correlationId: crypto.randomUUID(),
      }
    : parseResult(null, z.never());
}

async function planClient() {
  const { membership, client } = await requireAccess();
  if (
    !membership.shared_policy_accepted_at ||
    membership.accepted_policy_version !== membership.shared_policy_version
  )
    throw new Error('FORBIDDEN');
  return client;
}

export async function previewCardPurchasePlan(
  input: unknown,
): Promise<CommandResult<CardPurchasePlanPreview>> {
  const parsed = payloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  let result: CommandResult<CardPurchasePlanPreview>;
  try {
    const client = await planClient();
    const response = await client.rpc('preview_card_purchase_plan', { p_payload: parsed.data });
    const value = parseResult(response.error ? null : response.data, z.unknown());
    result = value.ok
      ? {
          ...value,
          data: exactPreview(termsOnly.parse(parsed.data), value.data),
        }
      : value;
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'card_purchase.preview')));
  return result;
}

export async function createCardPurchasePlan(
  input: unknown,
): Promise<CommandResult<{ id: string }>> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, key, preview, reason, version } = parsed.data;
  let approved: CardPurchasePlanPreview;
  try {
    approved = exactPreview(termsOnly.parse(payload), preview);
  } catch {
    return invalid();
  }
  let result: CommandResult<{ id: string }>;
  try {
    const client = await planClient();
    const response = await client.rpc('create_card_purchase_plan', {
      p_payload: payload,
      p_preview: approved,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, idSchema);
    if (result.ok && result.version !== 1) result = parseResult(null, idSchema);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'card_purchase.create')));
  return result;
}
