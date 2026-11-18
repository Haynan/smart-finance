import { z } from 'zod';
import { env } from '@/lib/env/server';
import { createServiceClient } from '@/server/db/service';
import { parseResult } from '@/server/commands/result';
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

export async function GET(request: Request) {
  const authorization = request.headers.get('authorization');
  if (!secretMatches(authorization, env.CRON_SECRET ? 'Bearer ' + env.CRON_SECRET : undefined))
    return syncJson({ accepted: false }, 401);
  if (new URL(request.url).search) return syncJson({ accepted: false }, 400);
  try {
    const client = createServiceClient();
    const [sync, calendar] = await Promise.allSettled([
      client
        .rpc('enqueue_daily_sync', { p_mode: env.PLUGGY_MODE })
        .abortSignal(AbortSignal.timeout(8000)),
      advanceCalendar(client),
    ]);
    const scheduled = parseResult(
      sync.status === 'fulfilled' && !sync.value.error ? sync.value.data : null,
      z.object({ scheduled: z.number().int().nonnegative() }),
    );
    if (scheduled.ok) scheduleSync();
    if (!scheduled.ok || calendar.status !== 'fulfilled' || !calendar.value)
      return syncJson({ accepted: false }, 503);
    return syncJson({ accepted: true }, 202);
  } catch {
    return syncJson({ accepted: false }, 503);
  }
}
