'use server';

import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import { closePeriodSchema, reopenPeriodSchema } from '@/domain/period-closure';

const receipt = z.object({ id: z.uuid() });
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('CLOSE'), input: closePeriodSchema }),
  z.object({ action: z.literal('REOPEN'), input: reopenPeriodSchema }),
]);

async function transition(action: 'CLOSE' | 'REOPEN', input: unknown) {
  const parsed = command.safeParse({ action, input });
  if (!parsed.success) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a competência, o checklist e a justificativa.',
      correlationId: crypto.randomUUID(),
    } as const;
  }

  const { input: data } = parsed.data;
  const args = {
    p_period: data.period,
    p_version: data.version,
    p_key: data.key,
    p_reason: data.reason,
  };
  let result: CommandResult<{ id: string }>;
  try {
    const { client, membership } = await requireAccess();
    if (
      !membership.shared_policy_accepted_at ||
      membership.accepted_policy_version !== membership.shared_policy_version
    )
      throw new Error('FORBIDDEN');
    const response =
      parsed.data.action === 'CLOSE'
        ? await client.rpc('close_period', {
            ...args,
            p_acceptances: parsed.data.input.acceptances,
            p_stamp: parsed.data.input.stamp,
          })
        : await client.rpc('reopen_period', args);
    result = parseResult(response.error ? null : response.data, receipt);
    if (result.ok && result.version !== data.version + 1) result = parseResult(null, receipt);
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
      : parseResult(null, receipt);
  }
  console.info(
    JSON.stringify(commandLog(result, action === 'CLOSE' ? 'period.close' : 'period.reopen')),
  );
  return result;
}

export async function closePeriod(input: unknown) {
  return transition('CLOSE', input);
}

export async function reopenPeriod(input: unknown) {
  return transition('REOPEN', input);
}
