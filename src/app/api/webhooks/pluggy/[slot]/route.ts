import { createHash } from 'node:crypto';
import { z } from 'zod';
import { env } from '@/lib/env/server';
import { parseWebhook } from '@/domain/sync';
import { createServiceClient } from '@/server/db/service';
import { parseResult } from '@/server/commands/result';
import { boundedJson, secretMatches, syncJson, scheduleSync } from '@/server/pluggy/sync';

export const maxDuration = 300;
export async function POST(request: Request, context: { params: Promise<{ slot: string }> }) {
  const signal = AbortSignal.timeout(8000);
  const { slot: rawSlot } = await context.params;
  const slot = z.enum(['A', 'B']).safeParse(rawSlot);
  if (!slot.success) return syncJson({ accepted: false }, 404);
  if (
    !secretMatches(
      request.headers.get('x-pluggy-secret'),
      env[`PLUGGY_${slot.data}_WEBHOOK_SECRET`],
    )
  )
    return syncJson({ accepted: false }, 401);
  const clientId =
    env.PLUGGY_MODE === 'mock' ? `mock-${slot.data}` : env[`PLUGGY_${slot.data}_CLIENT_ID`];
  if (!clientId) return syncJson({ accepted: false }, 503);
  let notification;
  try {
    notification = parseWebhook(await boundedJson(request, signal), clientId);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    return syncJson(
      { accepted: false },
      signal.aborted || code === 'INGRESS_TIMEOUT'
        ? 503
        : code === 'PAYLOAD_TOO_LARGE'
          ? 413
          : code === 'UNSUPPORTED_MEDIA_TYPE'
            ? 415
            : 400,
    );
  }
  if (notification.kind === 'IGNORED') return syncJson({ accepted: true }, 202);
  try {
    const response = await createServiceClient()
      .rpc('receive_pluggy_event', {
        p_slot: slot.data,
        p_mode: env.PLUGGY_MODE,
        p_item_id: notification.itemId,
        p_event: notification.event,
        p_event_id: notification.eventId ?? undefined,
        p_resource_ids: notification.filter.ids ?? [],
        p_account_external_id: notification.filter.accountId,
        p_fingerprint: createHash('sha256').update(JSON.stringify(notification)).digest('hex'),
        p_created_at_from: notification.filter.createdAtFrom,
      })
      .abortSignal(signal);
    const result = parseResult(
      response.error ? null : response.data,
      z.object({ jobId: z.uuid(), receiptId: z.uuid(), duplicate: z.boolean() }),
    );
    if (!result.ok) return syncJson({ accepted: false }, result.code === 'FORBIDDEN' ? 202 : 503);
    scheduleSync(result.data.jobId);
    return syncJson({ accepted: true }, 202);
  } catch {
    return syncJson({ accepted: false }, 503);
  }
}
