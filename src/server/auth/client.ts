import 'server-only';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { env } from '@/lib/env/server';
import type { Database } from '@/server/db/database.types';
import { authCookieOptions } from '@/lib/auth/cookies';

export async function createAuthClient() {
  if (!env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) throw new Error('AUTH_UNAVAILABLE');
  const jar = await cookies();
  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: authCookieOptions(env.APP_BASE_URL),
      cookies: {
        getAll: () => jar.getAll(),
        setAll(values) {
          try {
            values.forEach(({ name, value, options }) => jar.set(name, value, options));
          } catch {
            /* Proxy persiste a renovação; Server Components não podem escrever cookies. */
          }
        },
      },
    },
  );
}
