import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('US-00-04: workflow manual exige verificações, congela dependências e não publica', () => {
  assert.ok(existsSync('.github/workflows/ci.yml'), 'Workflow de qualidade ausente');
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(workflow, /^on:\r?\n  workflow_dispatch:\r?\n\r?\npermissions:/m);
  for (const command of [
    'contents: read',
    'persist-credentials: false',
    'pnpm install --frozen-lockfile',
    'pnpm db:start',
    'pnpm verify',
    'retention-days: 3',
  ]) {
    assert.ok(workflow.includes(command), `Contrato de CI ausente: ${command}`);
  }
  const actions = [...workflow.matchAll(/uses:\s+([^\s]+)/g)].map((match) => match[1]);
  assert.ok(
    actions.length >= 3 && actions.every((action) => /@[a-f0-9]{40}$/.test(action)),
    'Actions devem ser fixadas por SHA',
  );
  assert.doesNotMatch(
    workflow,
    /secrets\.|pull_request_target|continue-on-error|vercel deploy|supabase db push/,
  );
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  for (const command of [
    'env:check',
    'lint',
    'format:check',
    'typecheck',
    'test:bootstrap',
    'test:coverage',
    'test:db',
    'test:artifacts',
    'test:e2e',
    'build',
    'test:security',
  ]) {
    assert.ok(scripts.verify?.includes(`pnpm ${command}`), `verify não executa ${command}`);
  }
  for (const browserCheck of ['test:artifacts', 'test:e2e'])
    assert.ok(
      scripts.verify.indexOf('pnpm build') < scripts.verify.indexOf(`pnpm ${browserCheck}`),
      'Testes de navegador devem exercitar a build otimizada já concluída',
    );
  assert.doesNotMatch(
    workflow,
    /^\s+(?:playwright-report\/|test-results\/)\s*$/m,
    'CI não publica diagnósticos brutos de autenticação',
  );
});

test('US-00-04 / CT-40: verificador rejeita segredo em bundle', async () => {
  assert.ok(existsSync('scripts/check-security.mjs'), 'Inspeção de bundle ausente');
  const { assertClientSafe } = await import('../../scripts/check-security.mjs');
  assert.doesNotThrow(() =>
    assertClientSafe('const title = "Finanças do Casal";', ['synthetic-secret-sentinel']),
  );
  assert.throws(() =>
    assertClientSafe('const leak = "synthetic-secret-sentinel";', ['synthetic-secret-sentinel']),
  );
  assert.throws(() => assertClientSafe('const token = "sb_secret_SYNTHETIC_ONLY_EXAMPLE";'));
  assert.throws(() => assertClientSafe('NEXT_PUBLIC_PLUGGY_CLIENT_SECRET'));
});

test('US-00-04: CI e configuração executam somente Chromium', async () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(workflow, /^\s+- run: pnpm exec playwright install --with-deps chromium$/m);
  const { default: config } = await import('../../playwright.config.ts');
  assert.deepEqual(
    config.projects.map((project) => project.name),
    ['chromium'],
  );
  assert.equal(
    config.webServer.command,
    'pnpm start',
    'E2E não deve compilar rotas durante a navegação',
  );
  assert.equal(
    config.webServer.reuseExistingServer,
    false,
    'E2E não deve usar servidor de outro candidato',
  );
});
