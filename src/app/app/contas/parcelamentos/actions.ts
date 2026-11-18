'use server';

import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import {
  cardPurchasePlanTermsSchema,
  cardPurchasePlanPayloadSchema,
  cardPurchaseAdoptionSchema,
  previewCardPurchasePlan as calculate,
  type CardPurchasePlanPayload,
  type CardPurchasePlanPreview,
} from '@/domain/card-purchase-plans';
import { incomeBasisSchema, resolveIncomeBasis } from '@/domain/money/income';
import { purchaseFields } from '@/domain/purchase-fields';
import {
  cardPurchaseMatchPayloadSchema,
  cardPurchaseMatchPreviewSchema,
  cardPurchaseMatchCommandSchema,
  releaseCardPurchaseMatchPreviewSchema,
  releaseCardPurchaseMatchCommandSchema,
} from '@/domain/card-purchase-matches';

const termsOnly = cardPurchasePlanTermsSchema.strip();
const saveSchema = z.strictObject({
  payload: cardPurchasePlanPayloadSchema,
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
  adoptOccurrences: z.array(cardPurchaseAdoptionSchema).max(1200).optional(),
});

function exactPreview(payload: CardPurchasePlanPayload, value: unknown) {
  const terms = termsOnly.parse(payload);
  const { approval, adoptOccurrences } = previewBasisSchema.parse(value);
  const period = `${terms.contractDate.slice(0, 7)}-01`;
  const expected: CardPurchasePlanPreview = calculate(
    terms,
    approval.incomeBasis ?? resolveIncomeBasis(period, approval.members, []),
    approval.members,
  );
  const chosen = payload.adoptOccurrences;
  if ((adoptOccurrences?.length ?? 0) !== chosen.length) throw new Error('Adoções inconsistentes.');
  if (chosen.length && adoptOccurrences) {
    for (const [index, item] of adoptOccurrences.entries()) {
      const input = chosen[index];
      const part = expected.occurrences[input.number - 1].approval;
      const { transaction, approval: actual } = item;
      const link = transaction.obligations[0];
      if (
        item.number !== input.number ||
        item.transactionId !== input.transactionId ||
        item.transactionVersion !== input.transactionVersion ||
        item.obligationId !== input.obligationId ||
        item.obligationVersion !== input.obligationVersion ||
        transaction.accountId !== payload.accountId ||
        transaction.transactionId !== input.transactionId ||
        transaction.canonicalId !== input.transactionId ||
        transaction.version !== input.transactionVersion ||
        transaction.cents !== part.total ||
        transaction.obligations.length !== 1 ||
        link.id !== input.obligationId ||
        link.version !== input.obligationVersion ||
        link.cents !== part.total ||
        actual.period !== part.period ||
        actual.total !== part.total ||
        !isDeepStrictEqual(actual.shares, part.shares) ||
        !isDeepStrictEqual(actual.members, part.members)
      )
        throw new Error('A primeira compra vinculada diverge da prévia.');
    }
    expected.adoptOccurrences = adoptOccurrences;
  }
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
  const parsed = cardPurchasePlanPayloadSchema.safeParse(input);
  if (!parsed.success) return invalid();
  let result: CommandResult<CardPurchasePlanPreview>;
  try {
    const client = await planClient();
    const response = await client.rpc('preview_card_purchase_plan', { p_payload: parsed.data });
    const value = parseResult(response.error ? null : response.data, z.unknown());
    result = value.ok
      ? {
          ...value,
          data: exactPreview(parsed.data, value.data),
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
    approved = exactPreview(payload, preview);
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

const matchReceipt = z.strictObject({ id: z.uuid(), occurrenceId: z.uuid() });

async function matchCommand<T>(
  event: string,
  run: (client: Awaited<ReturnType<typeof planClient>>) => Promise<CommandResult<T>>,
): Promise<CommandResult<T>> {
  let result: CommandResult<T>;
  try {
    result = await run(await planClient());
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, event)));
  return result;
}

export async function previewCardPurchaseMatch(input: unknown) {
  const payload = cardPurchaseMatchPayloadSchema.safeParse(input);
  if (!payload.success) return invalid();
  return matchCommand('card_purchase.match_preview', async (client) => {
    const response = await client.rpc('preview_card_purchase_match', { p_payload: payload.data });
    const result = parseResult(
      response.error ? null : response.data,
      cardPurchaseMatchPreviewSchema,
    );
    if (
      result.ok &&
      !cardPurchaseMatchCommandSchema.safeParse({
        payload: payload.data,
        preview: result.data,
        version: result.data.occurrenceVersion,
        key: result.correlationId,
        reason: 'Prévia de vínculo',
      }).success
    )
      return parseResult(null, cardPurchaseMatchPreviewSchema);
    return result;
  });
}

export async function saveCardPurchaseMatch(input: unknown) {
  const command = cardPurchaseMatchCommandSchema.safeParse(input);
  if (!command.success) return invalid();
  const { payload, preview, version, key, reason } = command.data;
  return matchCommand('card_purchase.match', async (client) => {
    const response = await client.rpc('save_card_purchase_match', {
      p_payload: payload,
      p_preview: preview,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    const result = parseResult(response.error ? null : response.data, matchReceipt);
    return result.ok &&
      (result.version !== version + 1 || result.data.occurrenceId !== payload.occurrenceId)
      ? parseResult(null, matchReceipt)
      : result;
  });
}

export async function previewReleaseCardPurchaseMatch(input: unknown) {
  const id = z.uuid().safeParse(input);
  if (!id.success) return invalid();
  return matchCommand('card_purchase.release_preview', async (client) => {
    const response = await client.rpc('preview_release_card_purchase_match', {
      p_match_id: id.data,
    });
    const result = parseResult(
      response.error ? null : response.data,
      releaseCardPurchaseMatchPreviewSchema,
    );
    return result.ok && result.data.matchId !== id.data
      ? parseResult(null, releaseCardPurchaseMatchPreviewSchema)
      : result;
  });
}

export async function releaseCardPurchaseMatch(input: unknown) {
  const command = releaseCardPurchaseMatchCommandSchema.safeParse(input);
  if (!command.success) return invalid();
  const { payload, preview, version, key, reason } = command.data;
  return matchCommand('card_purchase.release', async (client) => {
    const response = await client.rpc('release_card_purchase_match', {
      p_match_id: payload,
      p_preview: preview,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    const result = parseResult(response.error ? null : response.data, matchReceipt);
    return result.ok &&
      (result.version !== version + 1 ||
        result.data.id !== payload ||
        result.data.occurrenceId !== preview.occurrenceId)
      ? parseResult(null, matchReceipt)
      : result;
  });
}
