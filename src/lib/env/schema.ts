import { z } from 'zod';

const ingressSecret = z.string().min(32).max(256).regex(/^\S+$/).optional();
const schema = z.object({
  APP_ENV: z.enum(['local', 'test', 'preview', 'production']).default('local'),
  APP_BASE_URL: z.url().default('http://127.0.0.1:3000'),
  PLUGGY_MODE: z.enum(['mock', 'sandbox', 'personal']).default('mock'),
  PLUGGY_DAILY_CALL_LIMIT: z.coerce.number().int().positive().max(2147483647).optional(),
  NEXT_PUBLIC_SUPABASE_URL: z.url().default('http://127.0.0.1:54321'),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().optional(),
  SUPABASE_SECRET_KEY: z.string().optional(),
  PLUGGY_A_CLIENT_ID: z.string().optional(),
  PLUGGY_A_CLIENT_SECRET: z.string().optional(),
  PLUGGY_B_CLIENT_ID: z.string().optional(),
  PLUGGY_B_CLIENT_SECRET: z.string().optional(),
  PLUGGY_A_WEBHOOK_SECRET: ingressSecret,
  PLUGGY_B_WEBHOOK_SECRET: ingressSecret,
  CRON_SECRET: ingressSecret,
});

export function readEnv(source: Record<string, string | undefined>) {
  const publicKeys = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'];
  if (
    Object.keys(source).some((key) => key.startsWith('NEXT_PUBLIC_') && !publicKeys.includes(key))
  ) {
    throw new Error('Variável pública não autorizada; segredos devem permanecer no servidor.');
  }
  const parsed = schema.safeParse(source);
  if (!parsed.success)
    throw new Error(
      'Configuração inválida: ' +
        parsed.error.issues.map((issue) => issue.path.join('.')).join(', '),
    );
  const env = parsed.data;
  const secrets = [
    env.PLUGGY_A_WEBHOOK_SECRET,
    env.PLUGGY_B_WEBHOOK_SECRET,
    env.CRON_SECRET,
  ].filter(Boolean);
  if (new Set(secrets).size !== secrets.length)
    throw new Error('Webhooks e cron exigem segredos distintos.');
  if ((source.CI || env.APP_ENV === 'test') && env.PLUGGY_MODE !== 'mock') {
    throw new Error('CI e testes exigem Pluggy mock.');
  }
  if (
    ['local', 'test'].includes(env.APP_ENV) &&
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname)
  ) {
    throw new Error('Desenvolvimento e testes exigem Supabase local.');
  }
  if (env.PLUGGY_MODE === 'personal' && env.APP_ENV !== 'production') {
    throw new Error('Contas pessoais não são permitidas neste ambiente.');
  }
  if (env.APP_ENV === 'production' && env.PLUGGY_MODE !== 'personal') {
    throw new Error('Produção exige configuração pessoal validada; não promover dados sintéticos.');
  }
  if (env.PLUGGY_MODE !== 'mock' && (!env.PLUGGY_A_CLIENT_ID || !env.PLUGGY_A_CLIENT_SECRET)) {
    throw new Error('Aplicação Pluggy não configurada para este modo.');
  }
  if (
    env.APP_ENV === 'production' &&
    (!env.PLUGGY_B_CLIENT_ID ||
      !env.PLUGGY_B_CLIENT_SECRET ||
      !env.SUPABASE_SECRET_KEY ||
      !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
  ) {
    throw new Error('Credenciais pessoais e Supabase de produção incompletas.');
  }
  if (env.PLUGGY_MODE === 'mock') {
    env.PLUGGY_A_CLIENT_ID = undefined;
    env.PLUGGY_A_CLIENT_SECRET = undefined;
    env.PLUGGY_B_CLIENT_ID = undefined;
    env.PLUGGY_B_CLIENT_SECRET = undefined;
  }
  return env;
}
