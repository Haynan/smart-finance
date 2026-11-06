import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { assertLocalDatabase } from './local-database.mjs';

assertLocalDatabase(process.env);
const root = resolve('test-results', `auth-privacy-${crypto.randomUUID()}`);
mkdirSync(root, { recursive: true });
const canary = 'SYNTHETIC_TOTP_CANARY_' + crypto.randomUUID();
const run = spawnSync(
  process.execPath,
  [
    createRequire(import.meta.url).resolve('@playwright/test/cli'),
    'test',
    'tests/e2e/identity.spec.ts',
    '--grep',
    'CT-40: falha controlada',
    '--output',
    join(root, 'results'),
  ],
  {
    env: {
      ...process.env,
      AUTH_ARTIFACT_PROBE: '1',
      AUTH_ARTIFACT_CANARY: canary,
      PLAYWRIGHT_HTML_OUTPUT_DIR: join(root, 'report'),
    },
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 5 * 1024 * 1024,
    windowsHide: true,
  },
);
const log = (run.stdout ?? '') + (run.stderr ?? '');
if (run.status !== 1 || !log.includes('AUTH_ARTIFACT_PROBE_EXPOSED'))
  throw new Error('A prova de privacidade não chegou à falha controlada.');
const contents = [log];
for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  if (/\.(zip|png|webm)$/i.test(entry.name))
    throw new Error('Falha controlada reteve mídia ou trace de autenticação.');
  contents.push(readFileSync(join(entry.parentPath, entry.name), 'utf8'));
}
if (
  contents.some(
    (text) =>
      text.includes(canary) || /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(text),
  )
)
  throw new Error('Falha controlada reteve segredo ou JWT.');
writeFileSync(
  'test-results/auth-artifacts-check.json',
  JSON.stringify({
    ok: true,
    probe: 'controlled-auth-failure',
    mediaRetained: false,
    secretsDetected: false,
  }) + '\n',
);
console.log(
  'CT-40: falha controlada expôs apenas canário sintético na página; artefatos/logs sem segredo, JWT ou mídia.',
);
