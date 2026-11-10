import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../../scripts/check-security.mjs', import.meta.url));
const secretNames = ['PLUGGY_A_WEBHOOK_SECRET', 'PLUGGY_B_WEBHOOK_SECRET', 'CRON_SECRET'];

function inspect(bundle, secrets) {
  const root = realpathSync(tmpdir());
  const prefix = 'smart-finance-security-';
  const directory = mkdtempSync(join(root, prefix));
  try {
    mkdirSync(join(directory, '.next', 'static'), { recursive: true });
    writeFileSync(join(directory, '.next', 'static', 'canary.js'), bundle);
    return spawnSync(process.execPath, [script], {
      cwd: directory,
      encoding: 'utf8',
      env: { SystemRoot: process.env.SystemRoot, ...secrets },
    });
  } finally {
    const target = realpathSync(directory);
    assert.equal(dirname(target), root, 'A limpeza deve permanecer no diretório temporário.');
    assert.ok(basename(target).startsWith(prefix), 'A limpeza exige o prefixo da fixture.');
    rmSync(target, { recursive: true });
  }
}

for (const name of secretNames) {
  test(`US-04-04 / CT-40: CLI rejeita vazamento de ${name} sem exibir o valor`, () => {
    const canary = randomBytes(32).toString('hex');
    const result = inspect(`globalThis.canary = '${canary}';`, { [name]: canary });
    assert.equal(result.error === undefined, true, 'O processo do verificador deve executar.');
    assert.equal(result.status, 1, 'O CLI deve recusar o segredo presente no bundle.');
    assert.equal(
      result.stderr.trim() === 'Segredo encontrado no bundle cliente.',
      true,
      'O diagnóstico deve ser redigido.',
    );
    assert.equal(
      (result.stdout + result.stderr).includes(canary),
      false,
      'O valor não deve sair no log.',
    );
  });
}

test('US-04-04 / CT-40: CLI aceita bundle sem os segredos configurados', () => {
  const secrets = Object.fromEntries(
    secretNames.map((name) => [name, randomBytes(32).toString('hex')]),
  );
  const result = inspect('globalThis.title = "Demonstração sintética";', secrets);
  assert.equal(result.error === undefined, true, 'O processo do verificador deve executar.');
  assert.equal(result.status, 0, 'Um bundle sem vazamentos deve ser aceito.');
  assert.equal(
    result.stdout.includes('1 arquivos cliente inspecionados; nenhum segredo detectado.'),
    true,
    'O CLI deve comprovar que inspecionou o bundle.',
  );
  for (const value of Object.values(secrets))
    assert.equal(
      (result.stdout + result.stderr).includes(value),
      false,
      'O valor não deve sair no log.',
    );
});
