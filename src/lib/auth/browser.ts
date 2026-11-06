'use client';
import { createBrowserClient } from '@supabase/ssr';
import type { Database } from '@/server/db/database.types';
import { authCookieOptions } from './cookies';

export function createAuthBrowser() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('Autenticação indisponível.');
  return createBrowserClient<Database>(url, key, {
    cookieOptions: authCookieOptions(globalThis.location?.origin),
  });
}
