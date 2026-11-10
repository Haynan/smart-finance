import { z } from 'zod';

const codes = z.enum([
  'AUTH_REQUIRED',
  'MFA_REQUIRED',
  'FORBIDDEN',
  'VALIDATION_ERROR',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'PERIOD_CLOSED',
  'ALLOCATION_EXCEEDS_BALANCE',
  'PROVIDER_UNAVAILABLE',
  'CONSENT_EXPIRED',
  'RATE_LIMITED',
  'LEASE_LOST',
  'RETRY_EXHAUSTED',
  'MAPPING_REQUIRED',
  'CREDENTIALS_REQUIRED',
  'AUTHORIZATION_REQUIRED',
  'PROVIDER_REJECTED',
  'QUOTA_BLOCKED',
]);
const failureSchema = z.object({
  ok: z.literal(false),
  code: codes,
  message: z.string(),
  correlationId: z.uuid(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
});
export type CommandResult<T = { name: string }> =
  { ok: true; data: T; version: number; correlationId: string } | z.infer<typeof failureSchema>;
export function parseResult(value: unknown): CommandResult;
export function parseResult<T extends z.ZodType>(
  value: unknown,
  dataSchema: T,
): CommandResult<z.output<T>>;
export function parseResult(
  value: unknown,
  dataSchema: z.ZodType = z.object({ name: z.string() }),
): CommandResult<unknown> {
  const resultSchema = z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      data: dataSchema,
      version: z.number().int().positive(),
      correlationId: z.uuid(),
    }),
    failureSchema,
  ]);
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
export function commandLog(result: CommandResult<unknown>, event = 'household.rename') {
  return {
    event,
    ok: result.ok,
    ...(!result.ok ? { code: result.code } : {}),
    correlationId: result.correlationId,
  };
}
