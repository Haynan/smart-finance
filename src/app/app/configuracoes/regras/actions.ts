'use server';
import { z } from 'zod';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import { requireAccess } from '@/server/auth/access';
import { purchaseFields } from '@/domain/purchase-fields';
import {
  rulePayloadSchema,
  ruleApplicationInputSchema,
  ruleApplicationPreviewSchema,
  ruleUndoPreviewSchema,
  validateRuleApplicationPreview,
  type RuleApplicationPreview,
  type RuleUndoPreview,
} from '@/domain/classification-rules';

const envelope = { key: z.uuid(), reason: purchaseFields.shape.reason };
const version = z.number().int().positive();
const savedSchema = z.object({ id: z.uuid() });
const appliedSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(50),
    applicationIds: z.array(z.uuid()).min(1).max(50),
    count: z.number().int().min(1).max(50),
  })
  .refine(
    (value) => value.count === value.ids.length && value.count === value.applicationIds.length,
  );
const undoneSchema = savedSchema.extend({ transactionId: z.uuid() });
const saveSchema = z
  .strictObject({
    ...envelope,
    id: z.uuid().nullable(),
    payload: rulePayloadSchema,
    version: z.number().int().nonnegative(),
  })
  .refine((value) => (value.id === null ? value.version === 0 : value.version > 0));
const activeSchema = z.strictObject({ ...envelope, id: z.uuid(), active: z.boolean(), version });
const applySchema = ruleApplicationInputSchema
  .extend({ ...envelope, preview: ruleApplicationPreviewSchema })
  .superRefine((value, ctx) => {
    try {
      validateRuleApplicationPreview(
        { ruleId: value.ruleId, records: value.records },
        value.preview,
      );
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['preview'],
        message: 'Revise a prévia e os lançamentos selecionados.',
      });
    }
  });
const undoSchema = z
  .strictObject({ ...envelope, id: z.uuid(), version, preview: ruleUndoPreviewSchema })
  .refine((value) => value.id === value.preview.id && value.version === value.preview.version);
const invalid = (): CommandResult<never> => ({
  ok: false,
  code: 'VALIDATION_ERROR',
  message: 'Revise os campos, a seleção e a prévia antes de confirmar.',
  correlationId: crypto.randomUUID(),
});
function failure<T extends z.ZodType>(error: unknown, schema: T): CommandResult<z.output<T>> {
  const code = z
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
    .safeParse(error instanceof Error ? error.message : null);
  return code.success
    ? {
        ok: false,
        code: code.data,
        message:
          code.data === 'AUTH_REQUIRED'
            ? 'Entre novamente para continuar. Seus campos foram preservados.'
            : code.data === 'MFA_REQUIRED'
              ? 'Confirme o segundo fator para continuar. Seus campos foram preservados.'
              : 'Seu acesso não permite continuar com esta regra.',
        correlationId: crypto.randomUUID(),
      }
    : parseResult(null, schema);
}

export async function saveRule(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = saveSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await requireAccess();
      const { id, payload, version, key, reason } = parsed.data;
      const response = await client.rpc('save_classification_rule', {
        ...(id ? { p_id: id } : {}),
        p_payload: payload,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, savedSchema);
    } catch (error) {
      result = failure(error, savedSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'classification.rule.save')));
  return result;
}
export async function setRuleActive(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = activeSchema.safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await requireAccess();
      const { id, active, version, key, reason } = parsed.data;
      const response = await client.rpc('set_classification_rule_active', {
        p_id: id,
        p_active: active,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, savedSchema);
    } catch (error) {
      result = failure(error, savedSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'classification.rule.active')));
  return result;
}
export async function previewRuleApplication(
  input: unknown,
): Promise<CommandResult<RuleApplicationPreview>> {
  const parsed = ruleApplicationInputSchema.safeParse(input);
  let result: CommandResult<RuleApplicationPreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await requireAccess();
      const response = await client.rpc('preview_classification_rule_application', {
        p_rule_id: parsed.data.ruleId,
        p_records: parsed.data.records,
      });
      result = parseResult(response.error ? null : response.data, ruleApplicationPreviewSchema);
      if (result.ok)
        result = { ...result, data: validateRuleApplicationPreview(parsed.data, result.data) };
    } catch (error) {
      result = failure(error, ruleApplicationPreviewSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'classification.rule.preview')));
  return result;
}
export async function applyRule(
  input: unknown,
): Promise<CommandResult<{ ids: string[]; applicationIds: string[]; count: number }>> {
  const parsed = applySchema.safeParse(input);
  let result: CommandResult<{ ids: string[]; applicationIds: string[]; count: number }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await requireAccess();
      const { ruleId, records, preview, key, reason } = parsed.data;
      const response = await client.rpc('apply_classification_rule', {
        p_rule_id: ruleId,
        p_records: records,
        p_preview: preview,
        p_version: preview.rule.version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, appliedSchema);
    } catch (error) {
      result = failure(error, appliedSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'classification.rule.apply')));
  return result;
}
export async function previewRuleUndo(input: unknown): Promise<CommandResult<RuleUndoPreview>> {
  const parsed = z.uuid().safeParse(input);
  let result: CommandResult<RuleUndoPreview>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await requireAccess();
      const response = await client.rpc('preview_undo_classification_rule_application', {
        p_id: parsed.data,
      });
      result = parseResult(response.error ? null : response.data, ruleUndoPreviewSchema);
      if (result.ok && result.data.id !== parsed.data)
        result = parseResult(null, ruleUndoPreviewSchema);
    } catch (error) {
      result = failure(error, ruleUndoPreviewSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'classification.rule.undo.preview')));
  return result;
}
export async function undoRuleApplication(
  input: unknown,
): Promise<CommandResult<{ id: string; transactionId: string }>> {
  const parsed = undoSchema.safeParse(input);
  let result: CommandResult<{ id: string; transactionId: string }>;
  if (!parsed.success) result = invalid();
  else
    try {
      const { client } = await requireAccess();
      const { id, preview, version, key, reason } = parsed.data;
      const response = await client.rpc('undo_classification_rule_application', {
        p_id: id,
        p_preview: preview,
        p_version: version,
        p_key: key,
        p_reason: reason,
      });
      result = parseResult(response.error ? null : response.data, undoneSchema);
    } catch (error) {
      result = failure(error, undoneSchema);
    }
  console.info(JSON.stringify(commandLog(result, 'classification.rule.undo')));
  return result;
}
