'use server';
import { z } from 'zod';
import { incomeFields } from '@/domain/income-fields';
import { incomeDataSchema, incomePeriod } from '@/domain/money/income';
import { requireAccess } from '@/server/auth/access';
import { parseResult, commandLog, type CommandResult } from '@/server/commands/result';

const input = z.object({
  fields: incomeFields,
  memberId: z.uuid(),
  period: incomePeriod,
  version: z.number().int().nonnegative(),
  key: z.uuid(),
});
export async function confirmIncome(
  value: unknown,
): Promise<CommandResult<z.infer<typeof incomeDataSchema>>> {
  const parsed = input.safeParse(value);
  let result: CommandResult<z.infer<typeof incomeDataSchema>>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a renda e o motivo antes de confirmar.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { client } = await requireAccess();
      const { fields, memberId, period, version, key } = parsed.data;
      const response = await client.rpc('set_income_period', {
        p_member: memberId,
        p_period: period,
        p_cents: fields.amount,
        p_version: version,
        p_key: key,
        p_reason: fields.reason,
        p_confirmed: true,
      });
      result = parseResult(response.error ? null : response.data, incomeDataSchema);
    } catch {
      result = {
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Não foi possível confirmar. Confira sua sessão e tente novamente.',
        correlationId: crypto.randomUUID(),
      };
    }
  console.info(JSON.stringify(commandLog(result, 'income.confirm')));
  return result;
}
