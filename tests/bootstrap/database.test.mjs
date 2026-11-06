import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

test('US-00-03: reset recusa hosts, referências e argumentos remotos', async () => {
  assert.ok(existsSync('scripts/local-database.mjs'), 'Proteção de banco local ainda ausente');
  const { assertLocalDatabase } = await import('../../scripts/local-database.mjs');
  assert.doesNotThrow(() => assertLocalDatabase({}));
  assert.doesNotThrow(() =>
    assertLocalDatabase({
      DATABASE_URL: 'postgresql://postgres:synthetic@127.0.0.1:54322/postgres',
    }),
  );
  for (const env of [
    { APP_ENV: 'production' },
    { APP_ENV: 'preview' },
    { SUPABASE_PROJECT_REF: 'remote-project' },
    { DATABASE_URL: 'postgresql://postgres:synthetic@db.remote.supabase.co:5432/postgres' },
    { DATABASE_URL: 'postgresql://postgres:synthetic@127.0.0.1:5432/other' },
    { NEXT_PUBLIC_SUPABASE_URL: 'https://remote.supabase.co' },
  ])
    assert.throws(() => assertLocalDatabase(env));
  assert.throws(() => assertLocalDatabase({}, ['--linked']));
  assert.throws(() => assertLocalDatabase({}, ['--db-url', 'postgresql://remote/postgres']));
});
