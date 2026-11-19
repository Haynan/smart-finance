import { z } from 'zod';
import { syncStateSchema } from './sync';

const id = z.uuid();
const count = z.number().int().nonnegative();
const instant = z.iso.datetime({ offset: true }).nullable();
const slot = z.enum(['A', 'B']);
const errorCode = z
  .enum([
    'PROVIDER_UNAVAILABLE',
    'RATE_LIMITED',
    'QUOTA_BLOCKED',
    'CREDENTIALS_REQUIRED',
    'CONSENT_EXPIRED',
    'FORBIDDEN',
    'MAPPING_REQUIRED',
    'AUTHORIZATION_REQUIRED',
    'VALIDATION_ERROR',
    'VERSION_CONFLICT',
    'PROVIDER_REJECTED',
    'RETRY_EXHAUSTED',
  ])
  .nullable();

export const operationalPageSize = 20;
export const operationalPlatformSchema = z.enum(['VERCEL', 'SUPABASE', 'PLUGGY', 'GITHUB']);
const planFields = z.object({
  platform: operationalPlatformSchema,
  confirmed: z.boolean(),
  confirmedAt: instant,
});
export const operationalPlanResultSchema = planFields.refine(
  ({ confirmed, confirmedAt }) => confirmed === (confirmedAt !== null),
);
const plan = planFields
  .extend({ version: count })
  .refine(
    ({ confirmed, confirmedAt, version }) =>
      confirmed === (confirmedAt !== null) && (version > 0 || !confirmed),
  );
export const operationalPlanReason = z.string().trim().min(3).max(500);
export const operationalPlanInputSchema = z.strictObject({
  platform: operationalPlatformSchema,
  confirmed: z.boolean(),
  version: count,
  key: id,
  reason: operationalPlanReason,
});

export const operationalStatusSchema = z
  .object({
    jobs: z.object({
      page: count.positive(),
      total: count,
      counts: z.record(syncStateSchema, count),
      rows: z
        .array(
          z.object({
            id,
            connectionId: id,
            slot,
            state: syncStateSchema,
            updatedAt: z.iso.datetime({ offset: true }),
            nextAttemptAt: instant,
            lastProgressAt: instant,
            lastCompletedAt: instant,
            errorCode,
          }),
        )
        .max(operationalPageSize),
    }),
    connections: z.object({
      total: count,
      rows: z
        .array(
          z.object({
            id,
            slot,
            mode: z.enum(['mock', 'sandbox', 'personal']),
            status: z.enum(['ACTIVE', 'PAUSED']),
            providerStatus: z
              .enum(['UPDATED', 'UPDATING', 'WAITING_USER_INPUT', 'LOGIN_ERROR', 'OUTDATED'])
              .nullable(),
            consentExpiresAt: instant,
            lastSuccessAt: instant,
            errorCode,
          }),
        )
        .max(20),
    }),
    plans: z
      .array(plan)
      .length(4)
      .refine((plans) => new Set(plans.map(({ platform }) => platform)).size === 4),
    usage: z.object({
      databaseBytes: z
        .string()
        .regex(/^(0|[1-9]\d{0,18})$/)
        .nullable(),
      attachmentBytes: count,
      attachmentStoredBytes: count,
      attachmentLimitBytes: count.positive(),
      importRows: count,
      importLimitRows: count.positive(),
    }),
    cron: z.object({
      state: z.enum(['NEVER', 'RUNNING', 'INTERRUPTED', 'PARTIAL', 'SUCCEEDED', 'OVERDUE']),
      startedAt: instant,
      finishedAt: instant,
      lastSuccessAt: instant,
    }),
  })
  .refine(
    ({ jobs, connections }) =>
      jobs.total === Object.values(jobs.counts).reduce((sum, value) => sum + value, 0) &&
      jobs.rows.length <= jobs.total &&
      connections.rows.length <= connections.total,
  );

export type OperationalStatus = z.infer<typeof operationalStatusSchema>;
export type OperationalPlan = z.infer<typeof plan>;
export type OperationalPlanInput = z.infer<typeof operationalPlanInputSchema>;

export function capacityLevel(used: number, limit: number) {
  const percent = (BigInt(used) * 100n) / BigInt(limit);
  const label =
    percent >= 100n
      ? 'Limite atingido'
      : percent >= 95n
        ? 'Crítico'
        : percent >= 85n
          ? 'Alerta'
          : percent >= 70n
            ? 'Atenção'
            : 'Dentro do limite';
  return { percent: percent.toString(), label };
}
