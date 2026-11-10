import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { after } from 'next/server';
import { env } from '@/lib/env/server';
import { requireAccess } from '@/server/auth/access';
import { createServiceClient } from '@/server/db/service';
import { parseResult } from '@/server/commands/result';
import { civilDate } from '@/domain/dates/civil';
import { syncJobResultSchema } from '@/domain/sync';
import { runSyncSlice } from './worker';

export function syncJson(value: unknown, status: number) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
export function scheduleSync(jobId?: string) {
  after(async () => {
    try {
      await runSyncSlice(jobId);
    } catch {
      console.error(JSON.stringify({ event: 'sync.worker', code: 'PROVIDER_UNAVAILABLE' }));
    }
  });
}
const commandSchema = z
  .strictObject({
    version: z.number().int().positive(),
    key: z.uuid(),
    from: civilDate.optional(),
    to: civilDate.optional(),
  })
  .refine(
    (value) => !!value.from === !!value.to && (!value.from || !value.to || value.from <= value.to),
  );
export async function authenticatedSync(
  request: Request,
  id: string,
  operation: 'REQUEST' | 'RESUME',
) {
  if (request.headers.get('origin') !== new URL(env.APP_BASE_URL).origin)
    return syncJson({ code: 'FORBIDDEN' }, 403);
  if (!z.uuid().safeParse(id).success) return syncJson({ code: 'VALIDATION_ERROR' }, 400);
  try {
    const signal = AbortSignal.timeout(8000);
    const session = await requireAccess();
    if (
      !session.membership.shared_policy_accepted_at ||
      session.membership.accepted_policy_version !== session.membership.shared_policy_version
    )
      return syncJson({ code: 'FORBIDDEN' }, 403);
    const input = commandSchema.parse(await boundedJson(request, signal));
    if (operation === 'RESUME' && (input.from || input.to))
      return syncJson({ code: 'VALIDATION_ERROR' }, 400);
    const base = {
      p_actor_user_id: session.membership.user_id,
      p_session_aal: session.claims.aal ?? '',
      p_version: input.version,
      p_key: input.key,
    };
    const response =
      operation === 'REQUEST'
        ? await createServiceClient()
            .rpc('request_connection_sync', {
              ...base,
              p_connection_id: id,
              p_from: input.from,
              p_to: input.to,
            })
            .abortSignal(signal)
        : await createServiceClient()
            .rpc('resume_sync_job', { ...base, p_job_id: id })
            .abortSignal(signal);
    const result = parseResult(response.error ? null : response.data, syncJobResultSchema);
    if (!result.ok) {
      const status =
        result.code === 'RATE_LIMITED'
          ? 429
          : result.code === 'FORBIDDEN' || result.code === 'MFA_REQUIRED'
            ? 403
            : result.code === 'VERSION_CONFLICT' || result.code === 'IDEMPOTENCY_CONFLICT'
              ? 409
              : 503;
      const output = syncJson(result, status);
      if (result.retryAfterSeconds !== undefined)
        output.headers.set('Retry-After', String(result.retryAfterSeconds));
      return output;
    }
    scheduleSync(result.data.jobId);
    return syncJson(result, 202);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'AUTH_REQUIRED') return syncJson({ code }, 401);
    if (code === 'MFA_REQUIRED' || code === 'FORBIDDEN') return syncJson({ code }, 403);
    if (error instanceof z.ZodError || code === 'INVALID_PAYLOAD')
      return syncJson({ code: 'VALIDATION_ERROR' }, 400);
    if (code === 'PAYLOAD_TOO_LARGE') return syncJson({ code: 'VALIDATION_ERROR' }, 413);
    if (code === 'UNSUPPORTED_MEDIA_TYPE') return syncJson({ code: 'VALIDATION_ERROR' }, 415);
    return syncJson({ code: 'PROVIDER_UNAVAILABLE' }, 503);
  }
}

export function secretMatches(sent: string | null, expected: string | undefined) {
  if (!sent || !expected || sent.length > 512 || expected.length > 512) return false;
  const actual = Buffer.from(sent),
    configured = Buffer.from(expected);
  return actual.length === configured.length && timingSafeEqual(actual, configured);
}

export async function boundedJson(request: Request, signal: AbortSignal): Promise<unknown> {
  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new Error('UNSUPPORTED_MEDIA_TYPE');
  const declared = request.headers.get('content-length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > 65536))
    throw new Error('PAYLOAD_TOO_LARGE');
  if (!request.body) throw new Error('INVALID_PAYLOAD');
  if (signal.aborted) throw new Error('INGRESS_TIMEOUT');
  const reader = request.body.getReader();
  let abort: () => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => {
      reject(new Error('INGRESS_TIMEOUT'));
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), interrupted]);
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 65536) throw new Error('PAYLOAD_TOO_LARGE');
      chunks.push(chunk.value);
    }
    try {
      return JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)),
      );
    } catch {
      throw new Error('INVALID_PAYLOAD');
    }
  } finally {
    signal.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
