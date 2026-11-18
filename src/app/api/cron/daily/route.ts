import { z } from 'zod';
import { env } from '@/lib/env/server';
import { createServiceClient } from '@/server/db/service';
import { parseResult } from '@/server/commands/result';
import { finishReadyFinancialEvidenceRemoval } from '@/server/evidence';
import { secretMatches, syncJson, scheduleSync } from '@/server/pluggy/sync';

export const maxDuration = 300;
const calendarResult = z.object({
  generated: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

async function advanceCalendar(client: ReturnType<typeof createServiceClient>) {
  for (let batch = 0; batch < 10; batch += 1) {
    const response = await client
      .rpc('advance_recurrence_horizons')
      .abortSignal(AbortSignal.timeout(8000));
    const progress = parseResult(response.error ? null : response.data, calendarResult);
    if (!progress.ok) return false;
    if (!progress.data.hasMore) return true;
  }
  return false;
}

const cleanupBatchSize = 20;
const cleanupBatch = z.object({
  rows: z
    .array(
      z
        .object({ id: z.uuid(), version: z.number().int().positive(), path: z.string() })
        .refine(({ id, path }) => {
          const [family, object, ...extra] = path.split('/');
          return extra.length === 0 && object === id && z.uuid().safeParse(family).success;
        }),
    )
    .max(cleanupBatchSize),
});

async function cleanupEvidence(client: ReturnType<typeof createServiceClient>) {
  for (let batch = 0; batch < 10; batch += 1) {
    const response = await client
      .rpc('claim_financial_evidence_cleanup', { p_limit: cleanupBatchSize })
      .abortSignal(AbortSignal.timeout(8000));
    const claimed = parseResult(response.error ? null : response.data, cleanupBatch);
    if (!claimed.ok) return false;
    const results = await Promise.allSettled(
      claimed.data.rows.map((row) =>
        finishReadyFinancialEvidenceRemoval(client, row, AbortSignal.timeout(8000)),
      ),
    );
    if (results.some((result) => result.status !== 'fulfilled' || !result.value.ok)) return false;
    if (claimed.data.rows.length < cleanupBatchSize) return true;
  }
  return false;
}

export async function GET(request: Request) {
  const authorization = request.headers.get('authorization');
  if (!secretMatches(authorization, env.CRON_SECRET ? 'Bearer ' + env.CRON_SECRET : undefined))
    return syncJson({ accepted: false }, 401);
  if (new URL(request.url).search) return syncJson({ accepted: false }, 400);
  try {
    const client = createServiceClient();
    const [sync, calendar, evidence] = await Promise.allSettled([
      client
        .rpc('enqueue_daily_sync', { p_mode: env.PLUGGY_MODE })
        .abortSignal(AbortSignal.timeout(8000)),
      advanceCalendar(client),
      cleanupEvidence(client),
    ]);
    const scheduled = parseResult(
      sync.status === 'fulfilled' && !sync.value.error ? sync.value.data : null,
      z.object({ scheduled: z.number().int().nonnegative() }),
    );
    if (scheduled.ok) scheduleSync();
    if (
      !scheduled.ok ||
      calendar.status !== 'fulfilled' ||
      !calendar.value ||
      evidence.status !== 'fulfilled' ||
      !evidence.value
    )
      return syncJson({ accepted: false }, 503);
    return syncJson({ accepted: true }, 202);
  } catch {
    return syncJson({ accepted: false }, 503);
  }
}
