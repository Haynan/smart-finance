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
const startResult = z.object({ runId: z.uuid() });
const finishResult = z.object({ finished: z.literal(true) });
const retentionResult = z.object({
  removed: z.number().int().nonnegative(),
  redacted: z.number().int().nonnegative(),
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
        finishReadyFinancialEvidenceRemoval(row, AbortSignal.timeout(8000)),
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
  let runId: string | undefined;
  try {
    const client = createServiceClient();
    const start = await client.rpc('begin_daily_operation').abortSignal(AbortSignal.timeout(8000));
    const started = parseResult(start.error ? null : start.data, startResult);
    if (!started.ok) return syncJson({ accepted: false }, 503);
    runId = started.data.runId;
    let success = false;
    try {
      const [sync, calendar, evidence, retention] = await Promise.allSettled([
        client
          .rpc('enqueue_daily_sync', { p_mode: env.PLUGGY_MODE })
          .abortSignal(AbortSignal.timeout(8000)),
        advanceCalendar(client),
        cleanupEvidence(client),
        client
          .rpc('clean_operational_history', { p_limit: 100 })
          .abortSignal(AbortSignal.timeout(8000)),
      ]);
      const scheduled = parseResult(
        sync.status === 'fulfilled' && !sync.value.error ? sync.value.data : null,
        z.object({ scheduled: z.number().int().nonnegative() }),
      );
      const cleaned = parseResult(
        retention.status === 'fulfilled' && !retention.value.error ? retention.value.data : null,
        retentionResult,
      );
      if (scheduled.ok) scheduleSync();
      success =
        scheduled.ok &&
        calendar.status === 'fulfilled' &&
        calendar.value &&
        evidence.status === 'fulfilled' &&
        evidence.value &&
        cleaned.ok;
    } finally {
      const finish = await client
        .rpc('finish_daily_operation', { p_run_id: runId, p_success: success })
        .abortSignal(AbortSignal.timeout(8000));
      const finished = parseResult(finish.error ? null : finish.data, finishResult);
      if (!finished.ok) throw new Error('DAILY_CHECKPOINT_FAILED');
    }
    if (!success) console.warn(JSON.stringify({ event: 'cron.daily', runId, state: 'PARTIAL' }));
    return syncJson({ accepted: success }, success ? 202 : 503);
  } catch {
    console.warn(JSON.stringify({ event: 'cron.daily', runId, code: 'PROVIDER_UNAVAILABLE' }));
    return syncJson({ accepted: false }, 503);
  }
}
