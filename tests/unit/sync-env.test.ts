import { expect, test } from 'vitest';
import { readEnv } from '@/lib/env/schema';

const a = 'synthetic-header-secret-for-slot-A-12345';
const b = 'synthetic-header-secret-for-slot-B-12345';
const cron = 'synthetic-private-secret-for-daily-job-12345';
test('US-04-04: webhooks e cron são opcionais localmente, privados e isolados por slot', () => {
  const local = readEnv({});
  expect(local.PLUGGY_A_WEBHOOK_SECRET).toBeUndefined();
  expect(local.PLUGGY_B_WEBHOOK_SECRET).toBeUndefined();
  expect(local.CRON_SECRET).toBeUndefined();
  expect(
    readEnv({ PLUGGY_A_WEBHOOK_SECRET: a, PLUGGY_B_WEBHOOK_SECRET: b, CRON_SECRET: cron }),
  ).toMatchObject({ PLUGGY_A_WEBHOOK_SECRET: a, PLUGGY_B_WEBHOOK_SECRET: b, CRON_SECRET: cron });
  for (const source of [
    { PLUGGY_A_WEBHOOK_SECRET: 'short' },
    { CRON_SECRET: 'short' },
    { PLUGGY_B_WEBHOOK_SECRET: 'bad secret with spaces'.repeat(2) },
    { PLUGGY_A_WEBHOOK_SECRET: a, PLUGGY_B_WEBHOOK_SECRET: a },
    { PLUGGY_A_WEBHOOK_SECRET: a, CRON_SECRET: a },
    { PLUGGY_B_WEBHOOK_SECRET: b, CRON_SECRET: b },
    { NEXT_PUBLIC_PLUGGY_A_WEBHOOK_SECRET: a },
    { NEXT_PUBLIC_CRON_SECRET: a },
  ])
    expect(() => readEnv(source)).toThrow();
});
