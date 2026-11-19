import assert from 'node:assert/strict';
import test from 'node:test';
import {
  localDockerHost,
  localBackupStatus,
  restoreProjectId,
} from '../../scripts/backup-environment.mjs';

test('US-11-02: usa somente transporte Docker local e reconhece Desktop Windows', () => {
  assert.equal(
    localDockerHost('npipe:////./pipe/dockerDesktopLinuxEngine'),
    'npipe:////./pipe/dockerDesktopLinuxEngine',
  );
  assert.equal(localDockerHost('unix:///var/run/docker.sock'), 'unix:///var/run/docker.sock');
  for (const host of [
    'tcp://127.0.0.1:2375',
    'ssh://example.test',
    'npipe:////external/pipe/docker_engine',
    'unix://example.test/var/run/docker.sock',
    'unix:///var/run/docker.sock?other=true',
  ]) {
    assert.throws(() => localDockerHost(host), /Docker local/);
  }
});

test('US-11-02: restauração exige projeto distinto, seed desabilitado e sem vínculo remoto', () => {
  const config =
    'project_id = "smart-finance-restore-ct43"\n[db.seed]\nenabled = false\n[studio]\nenabled = true\n';
  assert.equal(restoreProjectId(config, false), 'smart-finance-restore-ct43');
  assert.throws(() => restoreProjectId(config, true), /projeto isolado/);
  assert.throws(
    () => restoreProjectId(config.replace('-restore-ct43', ''), false),
    /projeto isolado/,
  );
  assert.throws(() => restoreProjectId(config.replace('false', 'true'), false), /projeto isolado/);
});

test('US-11-02: endereços da restauração usam loopback e portas distintas da fonte', () => {
  const status = {
    API_URL: 'http://127.0.0.1:55321',
    DB_URL: 'postgresql://postgres:synthetic@127.0.0.1:55322/postgres',
    SECRET_KEY: 'local-fixture-key',
  };
  assert.deepEqual(localBackupStatus(status, 'restore'), {
    url: 'http://127.0.0.1:55321',
    key: 'local-fixture-key',
  });
  for (const patch of [
    { API_URL: 'http://example.test:55321' },
    { API_URL: 'http://127.0.0.1:55321@other.invalid' },
    { API_URL: 'https://127.0.0.1:55321' },
    { API_URL: 'http://127.0.0.1:54321' },
    { API_URL: 'http://127.0.0.1:55321/storage/v1' },
    { DB_URL: status.DB_URL.replace('55322', '54322') },
    { DB_URL: status.DB_URL.replace('127.0.0.1', 'external.invalid') },
    { DB_URL: status.DB_URL.replace(/\/postgres$/, '/other') },
    { DB_URL: status.DB_URL.replace('postgres:synthetic', 'other:synthetic') },
    { SECRET_KEY: undefined },
  ]) {
    assert.throws(() => localBackupStatus({ ...status, ...patch }, 'restore'), /Supabase local/);
  }
});
