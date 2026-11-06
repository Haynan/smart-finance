'use server';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { parseResult, commandLog, type CommandResult } from '@/server/commands/result';
import { householdNameFields } from '@/domain/household';

const input = householdNameFields.extend({
  expectedVersion: z.coerce.number().int().positive(),
  idempotencyKey: z.uuid(),
  reverseCorrelationId: z.uuid().optional(),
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
      const { client, membership } = await requireAccess();
      const data = parsed.data;
      let targetName = data.name;
      let reverses: string | undefined;
      if (data.reverseCorrelationId) {
        const event = await client
          .from('audit_events')
          .select('id,changes')
          .eq('household_id', membership.household_id!)
          .eq('actor_id', membership.member_id!)
          .eq('correlation_id', data.reverseCorrelationId)
          .eq('action', 'household.rename')
          .single();
        const previous = z
          .object({ before: z.object({ name: z.string() }) })
          .safeParse(event.data?.changes);
        if (event.error || !event.data || !previous.success) throw new Error('FORBIDDEN');
        targetName = previous.data.before.name;
        reverses = event.data.id;
      }
      const response = await client.rpc('update_household_name', {
        p_name: targetName,
        p_reason: data.reason,
        p_version: data.expectedVersion,
        p_key: data.idempotencyKey,
        p_reverses: reverses,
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
