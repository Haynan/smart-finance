import 'server-only';
import { z } from 'zod';
import type { PostgrestSingleResponse } from '@supabase/supabase-js';
import type { CredentialSlot } from '@/domain/connections';
import type { readEnv } from '@/lib/env/schema';
import { parseResult } from '@/server/commands/result';
import type { Json } from '@/server/db/database.types';
import { createServiceClient } from '@/server/db/service';
import { PluggyError, PluggyRateLimitError, type PluggyCallBudget } from './client';

export class PluggyBudgetYield extends Error {}
type Capability = { jobId: string; leaseToken: string; version: number };
const reservation = z
  .object({
    used: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    remaining: z.number().int().nonnegative(),
  })
  .refine((value) => value.used + value.remaining === value.limit);

async function check(request: PromiseLike<PostgrestSingleResponse<Json>>, schema: z.ZodType) {
  let response: PostgrestSingleResponse<Json>;
  try {
    response = await request;
  } catch {
    throw new PluggyError('PROVIDER_UNAVAILABLE');
  }
  const result = parseResult(response?.error ? null : response?.data, schema);
  if (result.ok) return;
  if (result.code === 'RATE_LIMITED')
    throw new PluggyRateLimitError(result.retryAfterSeconds ?? 60);
  if (result.code === 'QUOTA_BLOCKED')
    throw new PluggyError('QUOTA_BLOCKED', result.retryAfterSeconds ?? null);
  if (
    result.code === 'CREDENTIALS_REQUIRED' ||
    result.code === 'PROVIDER_REJECTED' ||
    result.code === 'AUTHORIZATION_REQUIRED'
  )
    throw new PluggyError(result.code);
  if (['LEASE_LOST', 'VERSION_CONFLICT', 'FORBIDDEN', 'CONSENT_EXPIRED'].includes(result.code))
    throw new Error(result.code);
  throw new PluggyError('PROVIDER_UNAVAILABLE');
}

export function createPluggyBudget(
  slot: CredentialSlot,
  config: ReturnType<typeof readEnv>,
  db?: Pick<ReturnType<typeof createServiceClient>, 'rpc'>,
  capability?: () => Capability | null,
): PluggyCallBudget {
  return {
    async reserve() {
      const lease = capability?.();
      if (capability && !lease) throw new PluggyBudgetYield();
      if (config.PLUGGY_MODE === 'mock') return;
      if (!config.PLUGGY_DAILY_CALL_LIMIT) throw new PluggyError('QUOTA_BLOCKED');
      await check(
        (db ?? createServiceClient())
          .rpc('reserve_pluggy_call', {
            p_mode: config.PLUGGY_MODE,
            p_slot: slot,
            p_daily_limit: config.PLUGGY_DAILY_CALL_LIMIT,
            ...(lease
              ? { p_job_id: lease.jobId, p_lease_token: lease.leaseToken, p_version: lease.version }
              : {}),
          })
          .abortSignal(AbortSignal.timeout(5000)),
        reservation,
      );
    },
    async defer(seconds) {
      if (config.PLUGGY_MODE === 'mock') return;
      await check(
        (db ?? createServiceClient())
          .rpc('defer_pluggy_calls', {
            p_mode: config.PLUGGY_MODE,
            p_slot: slot,
            p_retry_after_seconds: seconds,
          })
          .abortSignal(AbortSignal.timeout(5000)),
        z.unknown(),
      );
    },
  };
}
