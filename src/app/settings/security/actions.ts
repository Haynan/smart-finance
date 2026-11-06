'use server';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { parseResult, commandLog, type CommandResult } from '@/server/commands/result';

const input = z.object({
  name: z.string().trim().min(1).max(100),
  reason: z.string().trim().min(3).max(500),
  expectedVersion: z.coerce.number().int().positive(),
  idempotencyKey: z.uuid(),
});
export async function renameHousehold(
  _previous: CommandResult | null,
  form: FormData,
): Promise<CommandResult> {
  let result: CommandResult;
  const parsed = input.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise o nome e o motivo (mínimo de três caracteres).',
      correlationId: crypto.randomUUID(),
    };
  else {
    try {
      const { client } = await requireAccess();
      const data = parsed.data;
      const response = await client.rpc('update_household_name', {
        p_name: data.name,
        p_reason: data.reason,
        p_version: data.expectedVersion,
        p_key: data.idempotencyKey,
      });
      result = parseResult(response.error ? null : response.data);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      result = {
        ok: false,
        code:
          code === 'AUTH_REQUIRED' || code === 'MFA_REQUIRED' || code === 'FORBIDDEN'
            ? code
            : 'PROVIDER_UNAVAILABLE',
        message: 'Entre novamente para continuar.',
        correlationId: crypto.randomUUID(),
      };
    }
  }
  console.info(JSON.stringify(commandLog(result)));
  return result;
}
