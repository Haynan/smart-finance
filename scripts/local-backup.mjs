import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { link, mkdtemp, open, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip, createGzip } from 'node:zlib';
import { createClient } from '@supabase/supabase-js';
import { assertLocalDatabase } from './local-database.mjs';
import { localBackupStatus, localDockerHost, restoreProjectId } from './backup-environment.mjs';
import { backupTables, captureSql, restoreSql } from './backup-sql.mjs';
import { encodeBackup, validateBackup } from './backup-format.mjs';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const supabaseCli = join(projectRoot, 'node_modules', 'supabase', 'dist', 'supabase.js');
const migration = '202611190053';
const bucket = 'financial-evidence';
const backupSuffix = '.jsonl.gz.age';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

class BackupError extends Error {}

const shutdown = new AbortController();
const interrupt = () => shutdown.abort(new BackupError('Operação interrompida.'));
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);

function command(program, args, reason, env = process.env) {
  const result = spawnSync(program, args, {
    env,
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new BackupError(reason);
  return result.stdout.trim();
}

function subprocess(program, args, reason, { tty = false, postgres = false } = {}) {
  const child = spawn(program, args, {
    stdio: ['pipe', 'pipe', tty ? 'inherit' : postgres ? 'pipe' : 'ignore'],
    signal: shutdown.signal,
  });
  let diagnostics = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk) => {
    diagnostics = (diagnostics + chunk).slice(-512);
  });
  const done = new Promise((finish, reject) => {
    child.once('error', () => reject(new BackupError(reason)));
    child.once('close', (code) => {
      if (code === 0) return finish();
      const state = /^ERROR:\s+([A-Z0-9]{5})\s*$/m.exec(diagnostics)?.[1];
      reject(new BackupError(state ? reason + ' Código SQL ' + state + '.' : reason));
    });
  });
  void done.catch(() => {});
  child.stdin.on('error', () => {});
  return { child, done };
}

async function localProject(directory, purpose, host) {
  const workdir = await realpath(directory);
  const config = await readFile(join(workdir, 'supabase', 'config.toml'), 'utf8');
  const linked = existsSync(join(workdir, 'supabase', '.temp', 'project-ref'));
  let id;
  if (purpose === 'source') {
    assertLocalDatabase(process.env);
    if (linked || !/^project_id = "smart-finance"\r?$/m.test(config))
      throw new BackupError('A origem precisa ser o projeto smart-finance local.');
    id = 'smart-finance';
  } else {
    id = restoreProjectId(config, linked);
  }
  const status = JSON.parse(
    command(
      process.execPath,
      [supabaseCli, 'status', '--workdir', workdir, '-o', 'json'],
      'Inicie a stack Supabase local antes do backup ou da restauração.',
      { ...process.env, DOCKER_HOST: host, SUPABASE_TELEMETRY_DISABLED: '1' },
    ),
  );
  const { url, key } = localBackupStatus(status, purpose);
  const container = 'supabase_db_' + id;
  const label = command(
    'docker',
    [
      '--host',
      host,
      'inspect',
      '--type',
      'container',
      '--format',
      '{{ index .Config.Labels "com.supabase.cli.project" }} {{ .State.Running }}',
      container,
    ],
    'O banco local do projeto não está ativo.',
  );
  if (label !== id + ' true') throw new BackupError('O contêiner ativo pertence a outro projeto.');
  const storage = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(30000)]),
        }),
    },
  }).storage.from(bucket);
  return { id, container, storage, host };
}

function postgres(project) {
  return subprocess(
    'docker',
    [
      '--host',
      project.host,
      'exec',
      '-e',
      'PGCLIENTENCODING=UTF8',
      '-i',
      project.container,
      'psql',
      '-X',
      '-qAt',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'VERBOSITY=sqlstate',
    ],
    'O banco recusou a operação. Confira a versão, a integridade e o estado do projeto isolado.',
    { postgres: true },
  );
}

function send(stream, text) {
  return new Promise((finish, reject) =>
    stream.write(text, 'utf8', (error) => (error ? reject(error) : finish())),
  );
}

async function ask(prompt, answer) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  terminal.on('SIGINT', interrupt);
  try {
    if ((await terminal.question(prompt + '\n', { signal: shutdown.signal })) !== answer)
      throw new BackupError('Operação cancelada.');
  } finally {
    terminal.close();
    process.stdin.pause();
  }
}

async function archivePath(value) {
  if (!isAbsolute(value) || !value.endsWith(backupSuffix))
    throw new BackupError('Informe um caminho absoluto com extensão .jsonl.gz.age.');
  const folder = await realpath(dirname(value));
  const fromProject = relative(await realpath(projectRoot), folder);
  if (!isAbsolute(fromProject) && !/^\.\.(?:[\\/]|$)/.test(fromProject))
    throw new BackupError('Guarde o backup fora do repositório.');
  return resolve(folder, relative(dirname(value), value));
}

async function* lines(stream) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let rest = '';
  for await (const bytes of stream) {
    const parts = (rest + decoder.decode(bytes, { stream: true })).split('\n');
    rest = parts.pop();
    if (rest.length > 16 * 1024 * 1024) throw new BackupError('Registro de backup fora do limite.');
    for (const line of parts) {
      if (line.includes('\r')) throw new BackupError('Use o formato JSONL com quebras LF.');
      yield line;
    }
  }
  if (rest + decoder.decode()) throw new BackupError('O backup terminou antes de uma quebra LF.');
}

async function* capture(database, household) {
  await send(database.child.stdin, captureSql(household, migration) + '\n');
  const records = lines(database.child.stdout.iterator({ destroyOnReturn: false }));
  for await (const line of records) {
    if (JSON.parse(line).type === 'rows-end') return;
    yield line;
  }
  throw new BackupError('O banco interrompeu a captura antes de concluir os registros.');
}

async function openObject(project, path) {
  const { data, error } = await project.storage.download(path).asStream();
  if (error || !data) throw new BackupError('Um comprovante não pôde ser lido do Storage local.');
  return Readable.fromWeb(data);
}

async function exportBackup(project, household, path, age) {
  await ask(
    `Origem ${project.id}, família ${household}. Digite EXPORTAR para confirmar.`,
    'EXPORTAR',
  );
  const partial = path + '.' + randomUUID() + '.partial';
  const encryption = subprocess(age, ['-p'], 'O age não concluiu a criptografia.', { tty: true });
  const header = once(encryption.child.stdout, 'data');
  const output = pipeline(
    encryption.child.stdout,
    createWriteStream(partial, { flags: 'wx', mode: 0o600 }),
  );
  void output.catch(() => {});
  let database;
  try {
    // O age escreve o cabeçalho cifrado após confirmar a senha, antes de ler o banco.
    await Promise.race([
      header,
      encryption.done.then(() => {
        throw new BackupError('O age encerrou antes de emitir o cabeçalho cifrado.');
      }),
      output.then(() => {
        throw new BackupError('O arquivo cifrado encerrou antes do início da captura.');
      }),
    ]);
    database = postgres(project);
    const body = encodeBackup({
      rows: capture(database, household),
      openAttachment: ({ path: object }) => openObject(project, object),
      tables: backupTables,
      household,
      migration,
    });
    await pipeline(Readable.from(body), createGzip(), encryption.child.stdin);
    database.child.stdin.end('commit;\n');
    await Promise.all([database.done, encryption.done, output]);
    shutdown.signal.throwIfAborted();
    try {
      await link(partial, path);
    } catch (error) {
      if (error.code === 'EEXIST') throw new BackupError('Já existe um arquivo com esse nome.');
      throw new BackupError('O diretório não aceitou a publicação atômica do arquivo cifrado.');
    }
  } finally {
    database?.child.kill();
    encryption.child.kill();
    await unlink(partial).catch(() => {});
  }
}

async function stageArchive(path, dir, age, staged) {
  const rows = await open(join(dir, 'rows'), 'wx', 0o600);
  const decryption = subprocess(age, ['-d', path], 'O age recusou a senha ou o arquivo.', {
    tty: true,
  });
  decryption.child.stdin.end();
  const gunzip = createGunzip();
  const decoded = pipeline(decryption.child.stdout, gunzip);
  void decoded.catch(() => {});
  let attachment;
  try {
    const validated = await validateBackup(lines(gunzip), {
      migration,
      tables: backupTables,
      stageRow: async (line) => {
        await rows.writeFile(Buffer.from(line).toString('base64') + '\n');
      },
      stageAttachment: async (record, bytes) => {
        if (record.type === 'attachment-start') {
          const file = join(dir, record.id);
          attachment = await open(file, 'wx', 0o600);
          staged.set(record.id, { ...record, file });
        } else if (record.type === 'attachment-chunk') {
          await attachment.writeFile(bytes);
        } else {
          await attachment.close();
          attachment = undefined;
        }
      },
    });
    await Promise.all([decoded, decryption.done]);
    return validated;
  } catch {
    throw new BackupError(
      'O arquivo não passou na verificação de senha, versão, dados ou integridade.',
    );
  } finally {
    await rows.close();
    await attachment?.close();
    decryption.child.kill();
  }
}

async function* storedObjects(project) {
  const read = postgres(project);
  read.child.stdin.end(
    "select to_jsonb(name)::text from storage.objects where bucket_id='financial-evidence' order by name;\n",
  );
  try {
    for await (const line of lines(read.child.stdout)) yield JSON.parse(line);
    await read.done;
  } finally {
    read.child.kill();
  }
}

async function verifyObject(project, path, expected) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of await openObject(project, path)) {
    bytes += chunk.length;
    if (bytes > expected.sizeBytes) throw new BackupError('O tamanho do comprovante divergiu.');
    hash.update(chunk);
  }
  if (bytes !== expected.sizeBytes || hash.digest('hex') !== expected.sha256)
    throw new BackupError('O comprovante armazenado difere do manifesto.');
}

async function restoreBackup(project, archive, age) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-finance-restore-'));
  const staged = new Map();
  let database;
  try {
    const manifest = await stageArchive(archive, dir, age, staged);
    await ask(
      `Destino ${project.id}, família ${manifest.household}. Digite RESTAURAR para confirmar.`,
      'RESTAURAR',
    );
    const expected = new Map(
      [...staged].map(([id, file]) => [manifest.household + '/' + id, file]),
    );
    database = postgres(project);
    const identities = manifest.members.map(({ id, slot }) => ({
      memberId: id,
      userId: randomUUID(),
      email: `integrante-${slot}-${id}@restore.invalid`,
    }));
    const sql = restoreSql(manifest.household, migration, identities, manifest.rows);
    await send(database.child.stdin, sql.beforeRows + '\n');
    await pipeline(createReadStream(join(dir, 'rows')), database.child.stdin, { end: false });
    await send(database.child.stdin, '\\.\n' + sql.afterRows + '\n');
    const status = lines(database.child.stdout.iterator({ destroyOnReturn: false }));
    const checked = await status.next();
    await status.return();
    if (checked.done) await database.done;
    if (checked.done || JSON.parse(checked.value).type !== 'restore-ready') {
      throw new BackupError('O banco de destino não validou os registros.');
    }
    const existing = new Set();
    for await (const path of storedObjects(project)) {
      const file = expected.get(path);
      if (!file) throw new BackupError('O destino contém um comprovante de outra restauração.');
      await verifyObject(project, path, file);
      existing.add(path);
    }
    for (const [path, file] of expected) {
      if (existing.has(path)) continue;
      const upload = await project.storage.upload(path, await readFile(file.file), {
        upsert: false,
        contentType: file.mimeType,
      });
      if (upload.error) throw new BackupError('O destino não confirmou o envio do comprovante.');
      await verifyObject(project, path, file);
    }
    shutdown.signal.throwIfAborted();
    database.child.stdin.end('commit;\n');
    await database.done;
  } finally {
    database?.child.kill();
    await unlink(join(dir, 'rows')).catch(() => {});
    for (const { file } of staged.values()) await unlink(file).catch(() => {});
    await rmdir(dir);
  }
}

async function main([mode, first, second, ...extra]) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new BackupError('Abra um terminal interativo para o prompt protegido do age.');
  if (
    !['local', 'test'].includes(process.env.APP_ENV || 'local') ||
    (process.env.PLUGGY_MODE || 'mock') !== 'mock' ||
    process.env.SUPABASE_PROJECT_REF
  )
    throw new BackupError('Use a stack sintética local com a integração em mock.');
  if (!first || !second || extra.length || !['export', 'restore'].includes(mode))
    throw new BackupError('Informe a família e o arquivo, ou o arquivo e o diretório do destino.');
  const age = process.env.BACKUP_AGE_BIN || 'age';
  if (command(age, ['--version'], 'Instale o age oficial na versão v1.3.2.') !== 'v1.3.2')
    throw new BackupError('O procedimento requer o age v1.3.2.');
  const host = localDockerHost(
    process.env.DOCKER_HOST ||
      command(
        'docker',
        ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
        'Docker local indisponível.',
      ),
  );
  if (mode === 'export') {
    const household = first.toLowerCase();
    if (!uuid.test(household)) throw new BackupError('Informe o UUID da família sintética.');
    const path = await archivePath(second);
    if (existsSync(path)) throw new BackupError('Já existe um arquivo com esse nome.');
    await exportBackup(await localProject(projectRoot, 'source', host), household, path, age);
    console.log('Backup cifrado criado.');
  } else {
    await restoreBackup(await localProject(second, 'restore', host), await archivePath(first), age);
    console.log('Registros e comprovantes restaurados e verificados no Supabase local.');
  }
}

main(process.argv.slice(2)).catch((error) => {
  const reason = shutdown.signal.reason ?? error;
  console.error(
    reason instanceof BackupError ? reason.message : 'Não foi possível concluir o backup local.',
  );
  process.exitCode = 1;
});
