import { NextResponse } from 'next/server';
import { createAuthClient } from '@/server/auth/client';
import { env } from '@/lib/env/server';

export async function POST(request: Request) {
  if (request.headers.get('origin') !== new URL(env.APP_BASE_URL).origin)
    return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
  const client = await createAuthClient();
  const { error } = await client.auth.signOut();
  if (error) return NextResponse.json({ error: 'SIGN_OUT_FAILED' }, { status: 503 });
  const response = NextResponse.redirect(new URL('/login', env.APP_BASE_URL), 303);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Clear-Site-Data', '"cache", "storage"');
  return response;
}
