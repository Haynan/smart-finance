'use server';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { accountSchema, categorySchema, manualEntrySchema } from '@/domain/manual-entry';
import { purchaseFields } from '@/domain/purchase-fields';
import { parseResult, commandLog, type CommandResult } from '@/server/commands/result';
import type { Json } from '@/server/db/database.types';

const created = z.object({ id: z.uuid() });
const envelope = z.object({ key: z.uuid(), reason: purchaseFields.shape.reason });
async function create(
  value: unknown,
  schema: z.ZodType,
  operation: 'create_manual_account' | 'create_category' | 'record_manual_entry',
): Promise<CommandResult<{ id: string }>> {
  const parsed = envelope.extend({ payload: schema }).safeParse(value);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise os campos e o motivo do registro.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const response = await client.rpc(operation, {
        p_payload: parsed.data.payload as Json,
        p_version: 0,
        p_key: parsed.data.key,
        p_reason: parsed.data.reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch {
      result = parseResult(null, created);
    }
  console.info(JSON.stringify(commandLog(result, operation)));
  return result;
}
export async function createManualAccount(value: unknown) {
  return create(value, accountSchema, 'create_manual_account');
}
export async function createCategory(value: unknown) {
  return create(value, categorySchema, 'create_category');
}
export async function recordManualEntry(value: unknown) {
  return create(value, manualEntrySchema, 'record_manual_entry');
}
export async function setCategoryArchived(value: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = envelope
    .extend({ id: z.uuid(), archived: z.boolean(), version: z.number().int().positive() })
    .safeParse(value);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a categoria e sua versão.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { id, archived, version, key, reason } = parsed.data;
      const response = await client.rpc('set_category_archived', {
        p_id: id,
        p_archived: archived,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch {
      result = parseResult(null, created);
    }
  console.info(JSON.stringify(commandLog(result, 'category.archive')));
  return result;
}
