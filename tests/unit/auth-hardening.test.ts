import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { createServerClient } from '@supabase/ssr';

it('cookies PKCE usam Secure em HTTPS e preservam HTTP local', async () => {
  expect(existsSync('src/lib/auth/cookies.ts')).toBe(true);
  const { authCookieOptions } = await import('../../src/lib/auth/cookies');
  for (const origin of [undefined, 'http://127.0.0.1:3000', 'https://financas.example.test']) {
    const flags: boolean[] = [];
    const client = createServerClient('http://127.0.0.1:54321', 'synthetic-public-key', {
      cookieOptions: authCookieOptions(origin),
      cookies: {
        getAll: () => [],
        setAll: (values) => values.forEach((c) => flags.push(c.options.secure === true)),
      },
    });
    await client.auth.signInWithOAuth({
      provider: 'google',
      options: { skipBrowserRedirect: true },
    });
    expect(flags.length).toBeGreaterThan(0);
    expect(flags.every((flag) => flag === (origin?.startsWith('https:') ?? false))).toBe(true);
  }
});
