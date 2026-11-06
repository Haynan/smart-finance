import { NextResponse } from 'next/server';
import { createAuthClient } from '@/server/auth/client';
import { safeDestination } from '@/server/auth/policy';
import { requireAccess } from '@/server/auth/access';
import { env } from '@/lib/env/server';

export async function GET(request: Request) {
  const url = new URL(request.url);
  let next: string;
  try {
    next = safeDestination(url.searchParams.get('next'));
  } catch {
    return NextResponse.json(
      { code: 'VALIDATION_ERROR' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
  const code = url.searchParams.get('code');
  if (code && code.length <= 2048) {
    const client = await createAuthClient();
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (!error) {
      try {
        await requireAccess(false);
        return NextResponse.redirect(new URL(next, env.APP_BASE_URL));
      } catch {
        await client.auth.signOut();
      }
    }
  }
  return NextResponse.redirect(new URL('/login?error=callback', env.APP_BASE_URL));
}
