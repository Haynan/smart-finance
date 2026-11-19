import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { env } from '@/lib/env/server';
import type { Database } from './database.types';

export function createServiceClient(deadline?: AbortSignal) {
  if (!env.SUPABASE_SECRET_KEY) throw new Error('PROVIDER_UNAVAILABLE');
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    ...(deadline && {
      global: {
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
          }),
      },
    }),
  });
}
