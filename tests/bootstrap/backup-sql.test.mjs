import assert from 'node:assert/strict';
import test from 'node:test';

const backupSql = await import('../../scripts/backup-sql.mjs').catch(() => ({}));
const householdId = '34a30000-0000-4000-8000-000000000001';
const memberId = '34a30000-0000-4000-8000-000000000002';
const userId = '34a30000-0000-4000-8000-000000000003';
const identities = [{ memberId, userId, email: 'restored-a@example.test' }];
const migration = '202611190052';

test('captures financial history and proof using an explicit allowlist', () => {
  assert.ok(Array.isArray(backupSql.backupTables), 'Expected explicit backup table list');
  assert.equal(new Set(backupSql.backupTables).size, backupSql.backupTables.length);
  for (const name of [
    'public.audit_events',
    'public.period_closures',
    'private.period_closure_history',
    'private.amount_versions',
    'private.bank_reconciliation_versions',
    'private.import_rows',
    'private.financial_evidence',
    'private.classification_identity_keys',
  ]) {
    assert.ok(backupSql.backupTables.includes(name), name);
  }
  for (const name of backupSql.backupTables) {
    assert.doesNotMatch(
      name,
      /^(auth|storage)[.]|daily_operation_state|sync_job|webhook_receipts|download_keys|call_budgets/,
    );
  }
});

test('keeps the SHARE snapshot open through the row boundary for attachment capture', () => {
  assert.equal(typeof backupSql.captureSql, 'function', 'Expected SQL capture entry point');
  const sql = backupSql.captureSql(householdId, migration);
  assert.match(sql, /begin isolation level repeatable read/i);
  assert.match(sql, /lock table\b[\s\S]*storage[.]objects[\s\S]*in share mode/i);
  assert.match(sql, /transaction_timeout/i);
  assert.match(sql, /rows-end/);
  assert.match(sql, /metadata->>'size'/);
  assert.match(sql, /e[.]state='ACTIVE'/);
  assert.match(
    sql,
    /lock table\b[\s\S]*in share mode;[\s\S]*pg_try_advisory_xact_lock\([\s\S]*private[.]sync_jobs[\s\S]*state='RUNNING'[\s\S]*lease_until>clock_timestamp\(\)/,
  );
  assert.doesNotMatch(sql, /\bcommit\s*;/i);
  assert.throws(() => backupSql.captureSql("' or true--", migration));
});

test('rejects later registered migrations and unrecognized domain tables at the source', () => {
  const sql = backupSql.captureSql(householdId, migration);
  assert.match(
    sql,
    /\(select max\(version\) from supabase_migrations[.]schema_migrations\)>'202611190052'/,
  );
  assert.match(sql, /c[.]relkind in \('r','p'\)[\s\S]*not in \([\s\S]*private[.]webhook_receipts/);
});

test('recognizes the new schema without exporting temporary CSV budget counters', async () => {
  const { readFile } = await import('node:fs/promises');
  const migrationSql = await readFile(
    new URL('../../supabase/migrations/202611190052_export_admission.sql', import.meta.url),
    'utf8',
  ).catch(() => '');
  assert.match(
    migrationSql,
    /function private[.]backup_schema_version\([\s\S]*select '202611190052'/,
  );
  assert.ok(!backupSql.backupTables.includes('private.financial_export_rate_limits'));
  assert.match(
    backupSql.captureSql(householdId, migration),
    /'private[.]financial_export_rate_limits'/,
  );
  assert.ok(!backupSql.backupTables.includes('private.financial_export_reservations'));
  assert.match(
    backupSql.captureSql(householdId, migration),
    /'private[.]financial_export_reservations'/,
  );
});

test('stages archived rows through COPY and leaves successful restore pending commit', () => {
  assert.equal(typeof backupSql.restoreSql, 'function', 'Expected SQL restore entry point');
  const counts = Object.fromEntries(backupSql.backupTables.map((table) => [table, 0]));
  const { beforeRows, afterRows } = backupSql.restoreSql(
    householdId,
    migration,
    identities,
    counts,
  );
  assert.match(beforeRows, /create temp table/i);
  assert.match(beforeRows.trim(), /copy\b[^;]*from stdin\s*;$/i);
  assert.equal(
    (beforeRows + '\n').endsWith(';\n'),
    true,
    'COPY must start with the first base64 row after the command newline',
  );
  assert.match(afterRows, /decode\([^,]+,\s*'base64'/i);
  assert.match(afterRows, /set constraints all immediate/i);
  assert.match(afterRows, /\bperform pg_temp[.]load_backup_table\(/i);
  assert.doesNotMatch(afterRows, /\bselect pg_temp[.]load_backup_table\(/i);
  assert.match(afterRows, /restore-ready/);
  assert.doesNotMatch(afterRows, /session_replication_role|\bcommit\s*;/i);
  assert.throws(() =>
    backupSql.restoreSql(householdId, migration, identities, { 'auth.users': 1 }),
  );
});

test('restores readable Auth identities with empty pending tokens and no password', () => {
  const counts = Object.fromEntries(backupSql.backupTables.map((table) => [table, 0]));
  const { afterRows } = backupSql.restoreSql(householdId, migration, identities, counts);
  const insert = afterRows.match(
    /insert into auth[.]users\(([^)]+)\)\s*select ([\s\S]*?) from backup_identity_map;/,
  );
  assert.ok(insert, 'Expected an Auth insert from the local identity map');
  const columns = insert[1].split(',').map((column) => column.trim());
  assert.deepEqual(columns.slice(-4), [
    'confirmation_token',
    'recovery_token',
    'email_change',
    'email_change_token_new',
  ]);
  assert.match(insert[2], /,\s*'',\s*'',\s*'',\s*''\s*$/);
  assert.ok(!columns.includes('encrypted_password'));
});

test('loads existing history without the two admission quotas, keeping other guards active', () => {
  const counts = Object.fromEntries(backupSql.backupTables.map((table) => [table, 0]));
  const { afterRows } = backupSql.restoreSql(householdId, migration, identities, counts);
  const disabled = [...afterRows.matchAll(/alter table (\S+) disable trigger (\S+);/gi)];
  const enabled = [...afterRows.matchAll(/alter table (\S+) enable trigger (\S+);/gi)];
  assert.deepEqual(
    disabled.map((match) => match.slice(1)),
    [
      ['private.import_batches', 'operational_file_import_quota'],
      ['private.financial_evidence', 'operational_evidence_quota'],
    ],
  );
  assert.deepEqual(
    enabled.map((match) => match.slice(1)),
    disabled.map((match) => match.slice(1)),
  );
  assert.ok(enabled.at(-1).index < afterRows.indexOf('restore-ready'));
});

test('suppresses bulk-load data from SQL logs and uses legal SQL parameter names', () => {
  const counts = Object.fromEntries(backupSql.backupTables.map((table) => [table, 0]));
  const { beforeRows, afterRows } = backupSql.restoreSql(
    householdId,
    migration,
    identities,
    counts,
  );
  assert.match(afterRows, /\brow_overlay text\b/);
  for (const sql of [beforeRows, backupSql.captureSql(householdId, migration)]) {
    assert.match(sql, /set local log_min_messages = 'panic'/);
    assert.match(sql, /set local log_min_error_statement = 'panic'/);
    assert.match(sql, /set local log_statement = 'none'/);
  }
});

test('preserves existing card payment event order and advances its sequence transactionally', () => {
  const counts = Object.fromEntries(backupSql.backupTables.map((table) => [table, 0]));
  const { afterRows } = backupSql.restoreSql(householdId, migration, identities, counts);
  assert.match(afterRows, /overriding system value/i);
  assert.match(
    afterRows,
    /alter table private[.]card_payment_versions alter column event_order restart with/i,
  );
  assert.doesNotMatch(afterRows, /\bsetval\(/i);
});

test('sync claiming shares the capture gate and leaves ingress queued', async () => {
  const { readFile } = await import('node:fs/promises');
  const migrationSql = await readFile(
    new URL('../../supabase/migrations/202611180050_backup_capture.sql', import.meta.url),
    'utf8',
  ).catch(() => '');
  assert.match(migrationSql, /private[.]backup_schema_version\(/);
  assert.match(migrationSql, /pg_try_advisory_xact_lock_shared\(7077312314191102\)/);
  assert.match(
    migrationSql,
    /grant execute on function public[.]claim_sync_job\(text,uuid\) to service_role/,
  );
  assert.doesNotMatch(
    migrationSql,
    /(?:create or replace|alter) function public[.]receive_pluggy_event/,
  );
});
