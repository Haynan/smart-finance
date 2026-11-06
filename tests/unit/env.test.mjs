import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'vitest';

test('US-00-02 / CT-40,57,58: ambiente falha fechado e não publica segredos', async () => {
  assert.ok(existsSync('src/lib/env/schema.ts'), 'Schema de ambiente ainda ausente');
  const { readEnv } = await import('../../src/lib/env/schema.ts');
  const local = readEnv({});
  assert.equal(local.APP_ENV, 'local');
  assert.equal(local.PLUGGY_MODE, 'mock');
  assert.throws(() => readEnv({ APP_ENV: 'invalid' }));
  assert.throws(() => readEnv({ APP_ENV: 'test', PLUGGY_MODE: 'sandbox' }));
  assert.throws(() => readEnv({ CI: 'true', PLUGGY_MODE: 'sandbox' }));
  assert.throws(() => readEnv({ PLUGGY_MODE: 'personal' }));
  assert.throws(() => readEnv({ APP_ENV: 'production', PLUGGY_MODE: 'sandbox' }));
  assert.throws(() => readEnv({ NEXT_PUBLIC_PLUGGY_CLIENT_SECRET: 'synthetic-secret' }));
  assert.throws(() => readEnv({ NEXT_PUBLIC_SUPABASE_SECRET_KEY: 'synthetic-secret' }));
  assert.throws(() => readEnv({ NEXT_PUBLIC_UNKNOWN_TOKEN: 'synthetic-secret' }));
  assert.throws(() => readEnv({ NEXT_PUBLIC_SUPABASE_URL: 'https://remote.supabase.co' }));
  assert.throws(() => readEnv({ APP_ENV: 'production', PLUGGY_MODE: 'personal' }));
  const sandbox = {
    PLUGGY_MODE: 'sandbox',
    PLUGGY_A_CLIENT_ID: 'synthetic-id',
    PLUGGY_A_CLIENT_SECRET: 'synthetic-secret',
  };
  assert.equal(readEnv(sandbox).PLUGGY_MODE, 'sandbox');
  assert.throws(() => readEnv({ PLUGGY_MODE: 'sandbox' }));
  const mock = readEnv({ PLUGGY_A_CLIENT_ID: 'residual', PLUGGY_A_CLIENT_SECRET: 'residual' });
  assert.equal(mock.PLUGGY_MODE, 'mock');
  assert.equal(mock.PLUGGY_A_CLIENT_SECRET, undefined);
});
