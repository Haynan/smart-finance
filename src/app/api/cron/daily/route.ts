import { z } from 'zod';
import { env } from '@/lib/env/server';
import { createServiceClient } from '@/server/db/service';
import { parseResult } from '@/server/commands/result';
import { secretMatches, syncJson, scheduleSync } from '@/server/pluggy/sync';

export const maxDuration = 300;
export async function GET(request: Request) {
  const authorization = request.headers.get('authorization');
  if (!secretMatches(authorization, env.CRON_SECRET ? `Bearer ${env.CRON_SECRET}` : undefined))
    return syncJson({ accepted: false }, 401);
  if (new URL(request.url).search) return syncJson({ accepted: false }, 400);
  try {
    const response = await createServiceClient()
      .rpc('enqueue_daily_sync', { p_mode: env.PLUGGY_MODE })
      .abortSignal(AbortSignal.timeout(8000));
    const result = parseResult(
      response.error ? null : response.data,
      z.object({ scheduled: z.number().int().nonnegative() }),
    );
    if (!result.ok) return syncJson({ accepted: false }, 503);
    scheduleSync();
    return syncJson({ accepted: true }, 202);
  } catch {
    return syncJson({ accepted: false }, 503);
  }
}
