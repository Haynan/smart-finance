'use server';
import { redirect } from 'next/navigation';
import { createAuthClient } from '@/server/auth/client';
import { env } from '@/lib/env/server';

export async function signInGoogle() {
  const client = await createAuthClient();
  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: new URL('/auth/callback', env.APP_BASE_URL).href,
      scopes: 'openid email profile',
    },
  });
  if (error || !data.url) redirect('/login?error=provider');
  redirect(data.url);
}
