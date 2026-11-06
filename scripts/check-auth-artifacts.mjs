import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { assertLocalDatabase } from './local-database.mjs';

assertLocalDatabase(process.env);
const root = resolve('test-results', `auth-privacy-${crypto.randomUUID()}`);
mkdirSync(root, { recursive: true });
const canary = 'SYNTHETIC_TOTP_CANARY_' + crypto.randomUUID();
let unsafe = false;
for (const mode of ['boolean', 'locator', 'url']) {
  const caseRoot = join(root, mode);
  mkdirSync(caseRoot, { recursive: true });
  const run = spawnSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve('@playwright/test/cli'),
      'test',
      'tests/e2e/identity.spec.ts',
      '--grep',
      'CT-40: falha controlada',
      '--output',
      join(caseRoot, 'results'),
    ],
    {
      env: {
        ...process.env,
        AUTH_ARTIFACT_PROBE: '1',
        AUTH_ARTIFACT_CASE: mode,
        AUTH_ARTIFACT_CANARY: canary,
        PLAYWRIGHT_HTML_OUTPUT_DIR: join(caseRoot, 'report'),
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
    if (/\.(zip|png|webm)$/i.test(entry.name)) unsafe = true;
    contents.push(readFileSync(join(entry.parentPath, entry.name), 'utf8'));
  }
  if (
    contents.some(
      (text) =>
        text.includes(canary) || /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(text),
    )
  )
    unsafe = true;
}
if (unsafe) throw new Error('Falha controlada reteve segredo, JWT ou mídia.');
mkdirSync('coverage', { recursive: true });
writeFileSync(
  'coverage/auth-artifacts-check.json',
  JSON.stringify({
    ok: true,
    probe: 'controlled-auth-failure',
    cases: ['boolean', 'locator', 'url'],
    mediaRetained: false,
    secretsDetected: false,
  }) + '\n',
);
console.log(
  'CT-40: falhas controladas de boolean, locator e URL sem segredo, JWT ou mídia em artefatos/logs.',
);
