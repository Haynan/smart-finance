import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import type { BrowserContext, Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createHmac } from 'node:crypto';
import { assertLocalDatabase } from '../../scripts/local-database.mjs';

if (process.env.SMART_FINANCE_PERFORMANCE_LAB === '1') {
  if (
    process.env.APP_ENV !== 'test' ||
    process.env.PLUGGY_MODE !== 'mock' ||
    process.env.SUPABASE_PROJECT_REF ||
    process.env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:55321' ||
    !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    !process.env.SUPABASE_SECRET_KEY
  )
    throw new Error('Sessão do laboratório exige a API sintética 127.0.0.1:55321 e chaves locais.');
} else {
  if (existsSync('.env.local')) loadEnvFile('.env.local');
  assertLocalDatabase(process.env);
}

const fixtures = {
  A: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'a@example.test' },
  B: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'b@example.test' },
  external: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'externo@example.test' },
};

export async function copyEnrollment(page: Page, context: BrowserContext) {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: 'http://127.0.0.1:3000',
  });
  await page.getByRole('button', { name: 'Copiar chave para cadastro manual' }).click();
  await page.getByText('Chave copiada. Cole no seu autenticador.', { exact: true }).waitFor();
  const secret = await page.evaluate(() => navigator.clipboard.readText());
  if (!secret) throw new Error('A cópia da chave não foi concluída.');
  return secret;
}

export async function clearFixtureMfa(member: keyof typeof fixtures = 'B') {
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const userId = fixtures[member].id;
  const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
  if (error) throw new Error('Não foi possível preparar MFA da fixture sintética.');
  for (const factor of data.factors) {
    const { error } = await admin.auth.admin.mfa.deleteFactor({ userId, id: factor.id });
    if (error) throw new Error('Não foi possível limpar MFA da fixture sintética.');
  }
}

export function browserSession(context: BrowserContext) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: async () => context.cookies(),
        setAll: async (values) => {
          await context.addCookies(
            values.map((c) => ({
              name: c.name,
              value: c.value,
              domain: '127.0.0.1',
              path: '/',
              sameSite: 'Lax' as const,
            })),
          );
        },
      },
    },
  );
}

export async function privateSession(
  context: BrowserContext,
  fixture: keyof typeof fixtures = 'B',
) {
  await clearFixtureMfa(fixture);
  await localSession(context, fixtures[fixture].email);
  const client = browserSession(context);
  const enrolled = await client.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: 'Fixture de navegação',
  });
  if (enrolled.error) throw new Error('Não foi possível preparar o segundo fator da fixture.');
  const verified = await client.auth.mfa.challengeAndVerify({
    factorId: enrolled.data.id,
    code: totp(enrolled.data.totp.secret),
  });
  if (verified.error) throw new Error('Não foi possível confirmar o segundo fator da fixture.');
  const member = await client.from('my_membership').select('*').single();
  if (member.error) throw new Error('Membership da fixture indisponível.');
  if (!member.data.shared_policy_accepted_at) {
    const accepted = await client.rpc('accept_shared_policy', { p_version: member.data.version });
    if (accepted.error) throw new Error('Aceite da fixture indisponível.');
  }
  return client;
}

// Apenas o runner pode usar a senha da fixture; o produto oferece somente Google.
export async function localSession(context: BrowserContext, email = 'b@example.test') {
  const stored = new Map<string, string>();
  const client = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => Array.from(stored, ([name, value]) => ({ name, value })),
        setAll: (values) => {
          for (const c of values) stored.set(c.name, c.value);
        },
      },
    },
  );
  const result = await client.auth.signInWithPassword({ email, password: 'synthetic-local-only' });
  if (result.error) throw new Error(`Login da fixture falhou: ${result.error.code}`);
  await context.addCookies(
    Array.from(stored, ([name, value]) => ({
      name,
      value,
      domain: '127.0.0.1',
      path: '/',
      sameSite: 'Lax' as const,
    })),
  );
  return client;
}

export function totp(secret: string, time = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.toUpperCase()]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
}
