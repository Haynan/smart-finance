'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { monthlyPlanEntrySchema } from '@/domain/monthly-plan';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

const saved = z.object({ id: z.uuid() });
const inputSchema = z
  .strictObject({
    payload: monthlyPlanEntrySchema,
    version: z.number().int().min(0).max(2147483646),
    key: z.uuid(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine(
    ({ payload, version }) => payload.kind === 'LIMIT' || (payload.id === null) === (version === 0),
  );

export async function saveMonthlyPlanEntry(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise os dados do planejamento.',
      correlationId: crypto.randomUUID(),
    };

  let result: CommandResult<{ id: string }>;
  const { payload, version, key, reason } = parsed.data;
  try {
    const { client, membership } = await requireAccess();
    if (
      !membership.shared_policy_accepted_at ||
      membership.accepted_policy_version !== membership.shared_policy_version
    )
      throw new Error('FORBIDDEN');
    const response = await client.rpc('save_monthly_plan_entry', {
      p_payload: payload,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, saved);
    if (
      result.ok &&
      (result.version !== version + 1 ||
        (payload.kind === 'INCOME' && payload.id !== null && result.data.id !== payload.id))
    )
      result = parseResult(null, saved);
  } catch (error) {
    const code = z
      .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
      .safeParse(error instanceof Error ? error.message : null);
    result = code.success
      ? {
          ok: false,
          code: code.data,
          message: 'A sessão precisa de acesso vigente às finanças.',
          correlationId: crypto.randomUUID(),
        }
      : parseResult(null, saved);
  }
  if (result.ok) revalidatePath('/app/compromissos/orcamento');
  console.info(JSON.stringify(commandLog(result, 'monthly_plan.save')));
  return result;
}
