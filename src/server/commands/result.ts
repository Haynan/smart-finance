import { z } from 'zod';

const codes = z.enum([
  'AUTH_REQUIRED',
  'MFA_REQUIRED',
  'FORBIDDEN',
  'VALIDATION_ERROR',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'PROVIDER_UNAVAILABLE',
]);
const resultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    data: z.object({ name: z.string() }),
    version: z.number().int().positive(),
    correlationId: z.uuid(),
  }),
  z.object({ ok: z.literal(false), code: codes, message: z.string(), correlationId: z.uuid() }),
]);
export type CommandResult = z.infer<typeof resultSchema>;
export function parseResult(value: unknown): CommandResult {
  const result = resultSchema.safeParse(value);
  return result.success
    ? result.data
    : {
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Não foi possível concluir. Tente novamente.',
        correlationId: crypto.randomUUID(),
      };
}
export function commandLog(result: CommandResult) {
  return {
    event: 'household.rename',
    ok: result.ok,
    ...(!result.ok ? { code: result.code } : {}),
    correlationId: result.correlationId,
  };
}
