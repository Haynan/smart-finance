'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { incomePeriod } from '@/domain/money/income';
import { civilDate } from '@/domain/dates/civil';
import {
  matchesRecurrenceRevision,
  recurrenceCents,
  recurrenceRevisionInput,
  recurrenceRevisionPreview,
  recurrenceSchema,
  type RecurrenceRevisionPreview,
} from '@/domain/recurrences';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const created = z.strictObject({ id: z.uuid() });
const newRecurrence = z.strictObject({ payload: recurrenceSchema, key: z.uuid() });
const charge = z.strictObject({
  id: z.uuid(),
  period: incomePeriod,
  cents: recurrenceCents,
  version: z.number().int().positive().max(2147483646),
  key: z.uuid(),
  reason: z.string().trim().min(3).max(500),
});

function invalid(): CommandResult<never> {
  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: 'Revise os dados da recorrência.',
    correlationId: crypto.randomUUID(),
  };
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

function accessFailure(error: unknown): CommandResult<never> {
  const code = z
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
    .safeParse(error instanceof Error ? error.message : null);
  return code.success
    ? {
        ok: false,
        code: code.data,
        message: 'A sessão precisa de acesso vigente às finanças.',
        correlationId: crypto.randomUUID(),
      }
    : parseResult(null, z.never());
}

async function save(
  event: string,
  version: number,
  id: string | null,
  write: (
    client: Awaited<ReturnType<typeof requireAccess>>['client'],
  ) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<CommandResult<{ id: string }>> {
  let result: CommandResult<{ id: string }>;
  try {
    const client = await authorizedClient();
    const response = await write(client);
    result = parseResult(response.error ? null : response.data, created);
    if (result.ok && (result.version !== version || (id !== null && result.data.id !== id)))
      result = parseResult(null, created);
  } catch (error) {
    result = accessFailure(error);
  }
  if (result.ok) revalidatePath('/app/compromissos', 'layout');
  console.info(JSON.stringify(commandLog(result, event)));
  return result;
}

export async function createRecurrence(input: unknown) {
  const parsed = newRecurrence.safeParse(input);
  if (!parsed.success) return invalid();
  return save('recurrence.create', 1, null, (client) =>
    client.rpc('create_recurrence', { p_payload: parsed.data.payload, p_key: parsed.data.key }),
  );
}

export async function setRecurrenceCharge(input: unknown) {
  const parsed = charge.safeParse(input);
  if (!parsed.success) return invalid();
  const { id, period, cents, version, key, reason } = parsed.data;
  return save('recurrence.charge', version + 1, id, (client) =>
    client.rpc('set_recurrence_charge', {
      p_id: id,
      p_period: period,
      p_cents: cents,
      p_version: version,
      p_key: key,
      p_reason: reason,
    }),
  );
}

const revisionCommand = z
  .strictObject({
    payload: recurrenceRevisionInput,
    preview: recurrenceRevisionPreview,
    key: z.uuid(),
    reason: charge.shape.reason,
  })
  .refine(({ payload, preview }) => matchesRecurrenceRevision(payload, preview));

export async function previewRecurrenceRevision(input: unknown) {
  const payload = recurrenceRevisionInput.safeParse(input);
  if (!payload.success) return invalid();
  let result: CommandResult<RecurrenceRevisionPreview>;
  try {
    const client = await authorizedClient();
    const response = await client.rpc('preview_recurrence_revision', { p_payload: payload.data });
    result = parseResult(response.error ? null : response.data, recurrenceRevisionPreview);
    if (
      result.ok &&
      (result.data.version !== result.version ||
        !matchesRecurrenceRevision(payload.data, result.data))
    )
      result = parseResult(null, recurrenceRevisionPreview);
  } catch (error) {
    result = accessFailure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'recurrence.preview_revision')));
  return result;
}

export async function saveRecurrenceRevision(input: unknown) {
  const parsed = revisionCommand.safeParse(input);
  if (!parsed.success) return invalid();
  const { payload, preview, reason, key } = parsed.data;
  return save('recurrence.revise', preview.version + 1, payload.id, (client) =>
    client.rpc('save_recurrence_revision', {
      p_payload: payload,
      p_preview: preview,
      p_version: preview.version,
      p_key: key,
      p_reason: reason,
    }),
  );
}

const paymentReport = charge.omit({ period: true }).extend({ paidOn: civilDate });

export async function reportOccurrencePayment(input: unknown) {
  const parsed = paymentReport.safeParse(input);
  if (!parsed.success) return invalid();
  const { id, paidOn, cents, version, key, reason } = parsed.data;
  return save('recurrence.payment_report', version + 1, id, (client) =>
    client.rpc('report_occurrence_payment', {
      p_id: id,
      p_paid_on: paidOn,
      p_cents: cents,
      p_version: version,
      p_key: key,
      p_reason: reason,
    }),
  );
}
