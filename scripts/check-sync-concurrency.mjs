import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { assertLocalDatabase } from './local-database.mjs';

assertLocalDatabase(process.env, process.argv.slice(2));
if (
  (process.env.PLUGGY_MODE ?? 'mock') !== 'mock' ||
  existsSync('supabase/.temp/project-ref') ||
  !/^project_id\s*=\s*"smart-finance"$/m.test(readFileSync('supabase/config.toml', 'utf8'))
)
  throw new Error('A prova exige o projeto local smart-finance em mock, sem vínculo remoto.');

const args = [
  'exec',
  '-i',
  'supabase_db_smart-finance',
  'psql',
  '-XqAt',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-v',
  'ON_ERROR_STOP=1',
];
const ids = Object.fromEntries(
  ['household', 'user', 'member', 'account', 'connection', 'item', 'alias', 'key'].map((name) => [
    name,
    randomUUID(),
  ]),
);
const email = `sync-race-${ids.user}@example.test`;
const fixtureName = `Prova sync ${ids.household}`;
const prefix = `sync-race-${randomUUID()}`;
const sessions = new Set();
const auth = `select set_config('request.jwt.claims','{"role":"service_role"}',true);set local role service_role;`;
let interrupted = false;
let attemptedFixture = false;

function sql(input) {
  try {
    return execFileSync('docker', args, {
      input,
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error('Falha na prova SQL local; saída bruta foi omitida.');
  }
}

function openSession(name) {
  const child = spawn('docker', args, { windowsHide: true });
  const session = { child, output: '', closed: false };
  sessions.add(session);
  child.stdout.on('data', (data) => (session.output += data.toString()));
  child.stderr.on('data', () => {});
  child.stdin.on('error', () => {});
  session.done = new Promise((resolve) => {
    child.once('error', () => resolve(-1));
    child.once('close', (code) => {
      session.closed = true;
      resolve(code);
    });
  });
  child.stdin.write(
    `begin;set local application_name='${name}';set local statement_timeout='15s';`,
  );
  return session;
}

async function until(check, message) {
  const deadline = Date.now() + 10000;
  while (!check()) {
    if (interrupted) throw new Error('Prova interrompida.');
    assert.ok(Date.now() < deadline, message);
    await pause(50);
  }
}

function result(output) {
  const line = output.split('\n').find((value) => value.startsWith('{"result":'));
  assert.ok(line, 'A sessão não devolveu o resultado esperado.');
  return JSON.parse(line).result;
}

async function race(name, left, right) {
  const label = `${prefix}-${name}`;
  const a = openSession(`${label}-A`);
  a.child.stdin.write(`${left}select 'PROBE_READY';\n`);
  await until(
    () => a.output.includes('PROBE_READY'),
    'A primeira sessão não alcançou o ponto de sincronização.',
  );
  const b = openSession(`${label}-B`);
  b.child.stdin.end(`${right}commit;\n`);
  await until(
    () =>
      sql(`select count(*) from pg_stat_activity
        where application_name='${label}-B' and wait_event_type='Lock'
          and cardinality(pg_blocking_pids(pid))>0;`) === '1',
    'A segunda sessão não esperou o lock da primeira.',
  );
  a.child.stdin.end('commit;\n');
  const codes = await Promise.all([a.done, b.done]);
  assert.deepEqual(codes, [0, 0], 'Uma sessão da prova falhou.');
  sessions.delete(a);
  sessions.delete(b);
  return { a: a.output, b: b.output };
}

function setup() {
  assert.equal(
    sql("select count(*) from private.bank_connections where mode='sandbox';"),
    '0',
    'A prova exige ausência de outras conexões sandbox na stack local.',
  );
  attemptedFixture = true;
  const created = sql(`begin;
    insert into public.households(id,name) values('${ids.household}','${fixtureName}');
    insert into private.allowed_identities(email,household_id,member_order,role)
      values('${email}','${ids.household}',0,'owner');
    insert into auth.users(instance_id,id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
      values('00000000-0000-0000-0000-000000000000','${ids.user}','authenticated','authenticated','${email}',now(),'{"provider":"email","providers":["email"]}','{"name":"Prova sintética de concorrência"}',now(),now());
    insert into public.profiles(auth_user_id,display_name) values('${ids.user}','Prova sintética de concorrência');
    insert into public.household_members(id,household_id,user_id,member_order,role,shared_policy_accepted_at,accepted_policy_version)
      values('${ids.member}','${ids.household}','${ids.user}',0,'owner',now(),'shared-v1');
    insert into private.accounts(id,household_id,name,type,ownership,owner_id)
      values('${ids.account}','${ids.household}','Conta sintética da prova','BANK','INDIVIDUAL','${ids.member}');
    insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
      values('${ids.connection}','${ids.household}','${ids.member}','A','sandbox','${ids.item}',10,true,'UPDATED');
    insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
      values('${ids.alias}','${ids.household}','${ids.connection}','${ids.account}','race-account');
    ${auth}
    select jsonb_build_object('result',public.request_connection_sync('${ids.user}','aal2','${ids.connection}',1,'${ids.key}',null,null)->>'ok');
    commit;`);
  assert.equal(result(created), 'true', 'A fixture sintética não autorizou a sincronização.');
}

async function run() {
  setup();
  const generation = Number(
    sql(
      `select requested_generation from private.sync_jobs where connection_id='${ids.connection}';`,
    ),
  );
  const daily = await race(
    'daily',
    `${auth}select jsonb_build_object('result',public.enqueue_daily_sync('sandbox')->'data'->'scheduled');`,
    `${auth}select jsonb_build_object('result',public.enqueue_daily_sync('sandbox')->'data'->'scheduled');`,
  );
  assert.equal(result(daily.a), 1, 'A primeira rotina deveria agendar uma passagem.');
  assert.equal(result(daily.b), 0, 'A rotina concorrente não pode agendar o mesmo dia novamente.');
  assert.equal(
    Number(
      sql(
        `select requested_generation from private.sync_jobs where connection_id='${ids.connection}';`,
      ),
    ),
    generation + 1,
    'A rotina diária duplicou a geração.',
  );
  for (const [name, change, expected] of [
    ['status', "status='PAUSED'", 'FORBIDDEN'],
    [
      'grant',
      'sync_authorized_at=null,sync_authorized_by=null,sync_policy_version=null',
      'AUTHORIZATION_REQUIRED',
    ],
  ]) {
    sql(`update private.bank_connections set status='ACTIVE',sync_authorized_at=now(),sync_authorized_by=owner_id,sync_policy_version='shared-v1' where id='${ids.connection}';
      update private.sync_jobs set state='PENDING',last_error_code=null where connection_id='${ids.connection}';`);
    const blocked = await race(
      name,
      `select id from public.households where id='${ids.household}' for update;
       update private.bank_connections set ${change} where id='${ids.connection}';`,
      `${auth}select jsonb_build_object('result',public.receive_pluggy_event('A','sandbox','${ids.item}','item/updated','${randomUUID()}')->>'ok');`,
    );
    assert.equal(
      result(blocked.b),
      'true',
      'O evento deve ser persistido mesmo enquanto bloqueado.',
    );
    const job = JSON.parse(
      sql(
        `select jsonb_build_object('state',state,'error',last_error_code) from private.sync_jobs where connection_id='${ids.connection}';`,
      ),
    );
    assert.deepEqual(
      job,
      { state: 'BLOCKED', error: expected },
      'O job validou autorização anterior ao lock.',
    );
  }
}

function cleanup() {
  try {
    sql(`select pg_terminate_backend(pid) from pg_stat_activity
      where left(application_name,${prefix.length})='${prefix}' and pid<>pg_backend_pid();`);
  } finally {
    for (const session of sessions) if (!session.closed) session.child.kill();
  }
  if (!attemptedFixture) return;
  sql(`begin;
    do $$begin
      if exists(select 1 from public.households where id='${ids.household}' and name<>'${fixtureName}')
        or exists(select 1 from auth.users where id='${ids.user}' and email<>'${email}') then
        raise exception 'Namespace inesperado; limpeza recusada';end if;
    end$$;
    delete from private.webhook_receipts where household_id='${ids.household}';
    delete from private.sync_job_tasks where household_id='${ids.household}';
    delete from private.sync_jobs where household_id='${ids.household}';
    delete from private.external_account_refs where household_id='${ids.household}';
    delete from private.bank_connections where household_id='${ids.household}';
    delete from private.accounts where household_id='${ids.household}';
    delete from private.operation_keys where household_id='${ids.household}';
    delete from public.household_members where household_id='${ids.household}';
    delete from public.profiles where auth_user_id='${ids.user}';
    delete from auth.users where id='${ids.user}' and email='${email}';
    delete from private.allowed_identities where household_id='${ids.household}';
    delete from public.households where id='${ids.household}' and name='${fixtureName}';
    commit;`);
  assert.equal(sql(`select count(*) from public.households where id='${ids.household}';`), '0');
  assert.equal(sql(`select count(*) from auth.users where id='${ids.user}';`), '0');
}

function stop() {
  interrupted = true;
  for (const session of sessions) if (!session.closed) session.child.kill();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Falha na prova de concorrência.');
  process.exitCode = 1;
} finally {
  try {
    cleanup();
  } catch {
    console.error('A limpeza da fixture sintética não foi concluída; verifique a stack local.');
    process.exitCode = 1;
  }
  await Promise.all([...sessions].map((session) => session.done));
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
if (!process.exitCode)
  console.log(
    'PASS: 3 corridas reais com duas sessões; cron 1/0, pausa/grant bloqueados, fixture removida.',
  );
