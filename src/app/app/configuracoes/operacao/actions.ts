'use server';

import { z } from 'zod';
import { operationalPlanInputSchema, operationalPlanResultSchema } from '@/domain/operations';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';

export async function confirmOperationalPlan(input: unknown) {
  const parsed = operationalPlanInputSchema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a situação do plano e a justificativa.',
      correlationId: crypto.randomUUID(),
    } as const;
  const { platform, confirmed, version, key, reason } = parsed.data;
  let result: CommandResult<z.infer<typeof operationalPlanResultSchema>>;
  try {
    const { client, membership } = await requireAccess();
    if (
      membership.role !== 'owner' ||
      !membership.shared_policy_accepted_at ||
      membership.accepted_policy_version !== membership.shared_policy_version
    )
      throw new Error('FORBIDDEN');
    const response = await client.rpc('confirm_operational_plan', {
      p_platform: platform,
      p_confirmed: confirmed,
      p_version: version,
      p_key: key,
      p_reason: reason,
    });
    result = parseResult(response.error ? null : response.data, operationalPlanResultSchema);
    if (
      result.ok &&
      (result.data.platform !== platform ||
        result.data.confirmed !== confirmed ||
        result.version !== version + 1)
    )
      result = parseResult(null, operationalPlanResultSchema);
  } catch (error) {
    const code = z
      .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])
      .safeParse(error instanceof Error ? error.message : null);
    result = code.success
      ? {
          ok: false,
          code: code.data,
          message: 'A sessão precisa de acesso vigente como proprietário.',
          correlationId: crypto.randomUUID(),
        }
      : parseResult(null, operationalPlanResultSchema);
  }
  console.info(JSON.stringify(commandLog(result, 'operation.plan')));
  return result;
}
