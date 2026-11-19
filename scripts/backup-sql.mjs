const schemaFingerprint = 'e53f387139eb7cd32cb4ef5d71d6e4f6bf70ebdc5dfa2f8d2e4c280d11b6637b';
const captureLock = '7077312314191102';
// The sync batch receipt can carry a lease token and the others reference excluded jobs.
const syncOperations = "'commit_sync_batch', 'request_connection_sync', 'resume_sync_job'";

export const backupTables = Object.freeze([
  'public.households',
  'public.period_closures',
  'public.profiles',
  'private.allowed_identities',
  'private.categories',
  'private.classification_identity_keys',
  'private.expected_incomes',
  'private.monthly_limits',
  'private.operational_plan_checks',
  'private.third_parties',
  'public.household_members',
  'public.onboarding_progress',
  'private.accounts',
  'private.bank_connections',
  'private.classification_rules',
  'private.commitments',
  'private.debt_agreement_versions',
  'private.external_account_refs',
  'private.financial_evidence',
  'private.import_batches',
  'private.imported_bills',
  'private.income_periods',
  'private.obligations',
  'private.opening_balances',
  'private.operation_keys',
  'private.purchase_funding_reviews',
  'private.recurrences',
  'private.third_party_card_terms',
  'public.audit_events',
  'private.amount_versions',
  'private.bank_transactions',
  'private.card_bills',
  'private.card_purchase_occurrences',
  'private.card_purchase_retirements',
  'private.classification_rule_applications',
  'private.debt_agreement_offsets',
  'private.debt_terms',
  'private.duplicate_candidates',
  'private.external_transaction_refs',
  'private.funding_links',
  'private.import_rows',
  'private.obligation_components',
  'private.payment_match_evidence',
  'private.period_closure_history',
  'private.recurrence_charges',
  'private.recurrence_occurrences',
  'private.recurrence_payment_reports',
  'private.transaction_duplicate_merges',
  'private.transaction_identity_aliases',
  'private.transaction_obligation_links',
  'private.transfer_links',
  'private.card_bill_items',
  'private.card_purchase_matches',
  'private.component_shares',
  'private.couple_reimbursement_versions',
  'private.payments',
  'private.settlement_postings',
  'private.bank_difference_versions',
  'private.bank_reconciliation_reversals',
  'private.bank_reconciliation_versions',
  'private.card_bill_adjustments',
  'private.card_bill_refund_parts',
  'private.card_payment_versions',
  'private.payment_allocations',
  'private.payment_contributions',
  'private.payment_funding',
  'private.bank_reconciliation_reports',
  'private.bank_reconciliation_reversal_parts',
]);

const tableList = backupTables.map((name) => `'${name}'`).join(', ');
const excludedTables = [
  'private.daily_operation_state',
  'private.financial_evidence_download_keys',
  'private.financial_export_rate_limits',
  'private.financial_export_reservations',
  'private.pluggy_call_budgets',
  'private.sync_jobs',
  'private.sync_job_tasks',
  'private.webhook_receipts',
];
const knownTables = [tableList, ...excludedTables.map((name) => `'${name}'`)].join(', ');

const catalogCheck = `
  if exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','private') and c.relkind in ('r','p')
      and n.nspname||'.'||c.relname not in (${knownTables})
  ) then
    raise exception 'Tabela de domínio não reconhecida pelo formato do backup.';
  end if;
  if (select encode(extensions.digest(string_agg(
    format('%s|%s|%s|%s|%s|%s', n.nspname||'.'||c.relname, a.attname,
      format_type(a.atttypid,a.atttypmod), a.attgenerated, a.attnotnull, a.attidentity),
    E'\\n' order by (n.nspname||'.'||c.relname) collate "C", a.attname collate "C"),
    'sha256'),'hex')
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    join pg_attribute a on a.attrelid=c.oid
    where n.nspname||'.'||c.relname in (${tableList}) and a.attnum>0 and not a.attisdropped
  ) is distinct from '${schemaFingerprint}' then
    raise exception 'Estrutura do banco incompatível com o formato do backup.';
  end if;`;

const sqlString = (value) => `'${value.replaceAll("'", "''")}'`;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const suppressDataInLogs = `set local log_statement = 'none';
set local log_min_messages = 'panic';
set local log_min_error_statement = 'panic';`;

function validateHeader(household, migration) {
  if (!uuidPattern.test(household) || !/^[0-9]{12}$/.test(migration)) {
    throw new Error('Identificador da família ou versão de migração inválidos.');
  }
}

function captureTable(name, household) {
  let source = `${name} t where t.household_id='${household}'`;
  let projection = 'to_jsonb(t)';
  let order;
  if (name === 'public.households') {
    source = `public.households t where t.id='${household}'`;
  } else if (name === 'public.profiles') {
    source = `public.profiles t join public.household_members m on m.user_id=t.auth_user_id
      where m.household_id='${household}'`;
    projection += " || jsonb_build_object('auth_user_id',m.id)";
    order = 'm.id';
  } else if (name === 'public.household_members') {
    projection += " || jsonb_build_object('user_id',t.id)";
  } else if (name === 'private.allowed_identities') {
    projection += " - 'email'";
    order = 't.member_order';
  } else if (name === 'private.operation_keys') {
    source += ` and t.operation not in (${syncOperations})`;
  }
  return `select * from pg_temp.capture_rows('${name}', ${sqlString(source)},
    ${sqlString(projection)}, ${order ? sqlString(order) : 'null'});`;
}

export function captureSql(household, migration) {
  validateHeader(household, migration);
  return `begin isolation level repeatable read;
${suppressDataInLogs}
set local lock_timeout = '3s';
set local transaction_timeout = '5min';
set local timezone = 'UTC';
set local search_path = pg_catalog, pg_temp;
lock table ${backupTables.join(', ')}, storage.objects in share mode;
do $guard$ begin
  if not pg_try_advisory_xact_lock(${captureLock}) then
    raise exception 'Captura ou início de sincronização em andamento.';
  end if;
  if exists(select from private.sync_jobs where household_id='${household}'
      and state='RUNNING' and lease_until>clock_timestamp()) then
    raise exception 'Sincronização em andamento. Aguarde sua conclusão e tente a captura novamente.';
  end if;
  if private.backup_schema_version() is distinct from '${migration}'
     or (select max(version) from supabase_migrations.schema_migrations)>'${migration}' then
    raise exception 'Versão de banco incompatível com a captura.';
  end if;
  ${catalogCheck}
  if not exists(select from public.households where id='${household}') then
    raise exception 'Família indisponível para captura.';
  end if;
  if exists(select from private.financial_evidence e where e.household_id='${household}' and e.state='ACTIVE'
     and not exists(select from storage.objects o where o.bucket_id='financial-evidence' and o.name=e.path
       and o.metadata->>'size'=e.size_bytes::text)) then
    raise exception 'Comprovante ativo ausente ou com tamanho divergente.';
  end if;
end $guard$;
create function pg_temp.capture_rows(relation text, source text, projection text, ordering text)
returns setof text language plpgsql as $capture$
declare bigint_keys text[];
begin
  select array_agg(a.attname) into bigint_keys from pg_attribute a
    where a.attrelid=relation::regclass and a.atttypid='bigint'::regtype and a.attnum>0 and not a.attisdropped;
  if ordering is null then
    select string_agg(format('t.%I',a.attname),',' order by k.position) into strict ordering
    from pg_index i cross join lateral unnest(i.indkey) with ordinality k(attnum,position)
    join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum
    where i.indrelid=relation::regclass and i.indisprimary;
  end if;
  return query execute format('select jsonb_build_object(''type'',''row'',''table'',%L,''row'',
    (%s) || coalesce((select jsonb_object_agg(key,value#>>''{}'') from jsonb_each(to_jsonb(t))
      where key=any($1) and value<>''null''::jsonb),''{}''::jsonb))::text
    from %s order by %s',relation,projection,source,ordering) using bigint_keys;
end $capture$;
${backupTables.map((name) => captureTable(name, household)).join('\n')}
select '{"type":"rows-end"}';
`;
}

function restoreInputs(household, identities, counts) {
  if (
    !Array.isArray(identities) ||
    identities.length === 0 ||
    identities.some(
      ({ memberId, userId, email }) =>
        !uuidPattern.test(memberId) ||
        !uuidPattern.test(userId) ||
        userId === memberId ||
        !/^[a-z0-9._+-]+@[a-z0-9.-]+\.(test|invalid)$/.test(email) ||
        email.length > 254,
    ) ||
    ['memberId', 'userId', 'email'].some(
      (key) => new Set(identities.map((item) => item[key])).size !== identities.length,
    )
  ) {
    throw new Error('Mapeamento sintético de identidades inválido.');
  }
  if (
    !counts ||
    Object.keys(counts).length !== backupTables.length ||
    backupTables.some((name) => !Number.isSafeInteger(counts[name]) || counts[name] < 0)
  ) {
    throw new Error('Contagens por tabela inválidas.');
  }
  return `insert into backup_identity_map(member_id,user_id,email) values
    ${identities.map(({ memberId, userId, email }) => `('${memberId}','${userId}','${email}')`).join(',\n')};
update backup_data d set row_data=jsonb_set(d.row_data,
  case when d.relation='public.profiles' then '{auth_user_id}'::text[] else '{user_id}'::text[] end, to_jsonb(m.user_id))
from backup_identity_map m
where (d.relation='public.profiles' and d.row_data->>'auth_user_id'=m.member_id::text)
   or (d.relation='public.household_members' and d.row_data->>'id'=m.member_id::text);
update backup_data d set row_data=row_data || jsonb_build_object('email',coalesce(
  (select m.email from backup_data person join backup_identity_map m on m.member_id=(person.row_data->>'id')::uuid
   where person.relation='public.household_members' and (person.row_data->>'active')::boolean
     and person.row_data->>'member_order'=d.row_data->>'member_order'),
  'restored-${household}-'||(d.row_data->>'member_order')||'@restore.invalid'))
where d.relation='private.allowed_identities';
update backup_data set row_data=row_data || jsonb_build_object(
  'status',case when row_data->>'status'='ACTIVE' then 'PAUSED' else row_data->>'status' end,
  'sync_authorized_at',null,'sync_authorized_by',null,'sync_policy_version',null)
where relation='private.bank_connections';
`;
}

const sourceAliases = new Map(backupTables.map((name, index) => [name, `backup_stage_${index}`]));
const alias = (name) => sourceAliases.get(name);

const insertAuth = `
insert into auth.users(
  instance_id,id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,
  confirmation_token,recovery_token,email_change,email_change_token_new
)
  select '00000000-0000-0000-0000-000000000000',user_id,'authenticated','authenticated',
    email,statement_timestamp(),'{"provider":"email","providers":["email"]}','{}',
    statement_timestamp(),statement_timestamp(),'','','','' from backup_identity_map;`;

function loadDomain(name) {
  const clauses = {
    'private.duplicate_candidates': "jsonb_build_object('merge_id',null)",
    'private.bank_transactions': "jsonb_build_object('import_undone_at',null)",
    'private.card_purchase_occurrences':
      "jsonb_build_object('effective_obligation_id',t.original_obligation_id, 'forecast_version',o.version)",
  };
  const order = name === 'private.settlement_postings' ? 't.reverses is not null, t.id' : 'null';
  const join =
    name === 'private.card_purchase_occurrences'
      ? ` join ${alias('private.obligations')} o on o.household_id=t.household_id and o.id=t.original_obligation_id`
      : '';
  return `do $write$ begin perform pg_temp.load_backup_table(
    '${name}',${sqlString(join)},${sqlString(clauses[name] || "'{}'::jsonb")},
    ${order === 'null' ? order : sqlString(order)}); end $write$;`;
}

const restoreDeferredOrder = new Set([
  'public.period_closures',
  'private.period_closure_history',
  'private.transaction_duplicate_merges',
  'private.transfer_links',
  'private.couple_reimbursement_versions',
  'private.payments',
  'private.settlement_postings',
  'private.bank_difference_versions',
  'private.bank_reconciliation_reversals',
  'private.bank_reconciliation_versions',
  'private.card_bill_adjustments',
  'private.card_bill_refund_parts',
  'private.card_payment_versions',
  'private.payment_allocations',
  'private.payment_contributions',
  'private.payment_funding',
  'private.bank_reconciliation_reports',
  'private.bank_reconciliation_reversal_parts',
]);

function restoreDomain(household) {
  const order = backupTables.filter((name) => !restoreDeferredOrder.has(name));
  // A confirmed charge is restored before its occurrence so the charge hook leaves the archive intact.
  return `
    ${insertAuth}
    alter table private.import_batches disable trigger operational_file_import_quota;
    alter table private.financial_evidence disable trigger operational_evidence_quota;
    ${order
      .map((name) => {
        const apply = loadDomain(name);
        if (name !== 'private.card_purchase_retirements') return apply;
        return `${apply}
      update private.card_purchase_occurrences a
        set effective_obligation_id=s.effective_obligation_id, forecast_version=s.forecast_version
        from ${alias('private.card_purchase_occurrences')} s where a.id=s.id
          and (a.effective_obligation_id,a.forecast_version) is distinct from (s.effective_obligation_id,s.forecast_version);`;
      })
      .join('\n')}
    ${loadDomain('private.transaction_duplicate_merges')}
    update private.duplicate_candidates c set merge_id=s.merge_id from ${alias('private.duplicate_candidates')} s
      where c.id=s.id and s.merge_id is not null;
    update private.bank_transactions t set import_undone_at=s.import_undone_at from ${alias('private.bank_transactions')} s
      where t.id=s.id and s.import_undone_at is not null;
    ${[...restoreDeferredOrder]
      .filter((name) => name !== 'private.transaction_duplicate_merges')
      .map(loadDomain)
      .join('\n')}
    alter table private.import_batches enable trigger operational_file_import_quota;
    alter table private.financial_evidence enable trigger operational_evidence_quota;
    insert into private.financial_evidence_download_keys(household_id,secret)
      values('${household}',extensions.gen_random_bytes(32));
    set constraints all immediate;
    do $sequence$ declare next_event bigint;
    begin
      select coalesce(max(event_order),0)+1 into next_event from private.card_payment_versions;
      execute format('alter table private.card_payment_versions alter column event_order restart with %s',next_event);
    end $sequence$;
    do $guard$
    declare r record; differs boolean;
    begin
      for r in select * from backup_relation loop
        execute format('select exists((select to_jsonb(t) from %s t except select to_jsonb(s) from %s s)
          union all (select to_jsonb(s) from %s s except select to_jsonb(t) from %s t))',
          r.original,r.stage,r.stage,r.original) into differs;
        if differs then raise exception 'Registros restaurados divergentes em %.',r.original; end if;
      end loop;
    end $guard$;
    select '{"type":"restore-ready"}';
  `;
}

export function restoreSql(household, migration, identities, counts) {
  validateHeader(household, migration);
  const inputs = restoreInputs(household, identities, counts);
  const beforeRows = `begin;
${suppressDataInLogs}
set local lock_timeout = '3s';
set local transaction_timeout = '5min';
set local timezone = 'UTC';
set local search_path = pg_catalog, pg_temp;
lock table auth.users, ${backupTables.join(', ')} in share row exclusive mode;
do $guard$
declare relation text; occupied boolean;
begin
  if private.backup_schema_version() is distinct from '${migration}'
     or (select max(version) from supabase_migrations.schema_migrations) is distinct from '${migration}' then
    raise exception 'Versão do destino incompatível com a restauração.';
  end if;
  ${catalogCheck}
  foreach relation in array array['auth.users', ${tableList}] loop
    execute format('select exists(select from %s)',relation::regclass) into occupied;
    if occupied then raise exception 'Destino com dados em %.',relation; end if;
  end loop;
end $guard$;
create temporary table backup_identity_map(member_id uuid primary key,user_id uuid not null unique,email text not null unique) on commit drop;
create temp table backup_input(line text not null) on commit drop;
copy backup_input(line) from stdin;`;

  const afterRows = `
create temp table backup_data(envelope jsonb not null, relation text, row_data jsonb) on commit drop;
insert into backup_data(envelope) select convert_from(decode(line, 'base64'),'UTF8')::jsonb from backup_input;
update backup_data set relation=envelope->>'table', row_data=envelope->'row';
create index on backup_data(relation);
create temp table backup_relation(original regclass primary key, stage regclass not null, expected bigint not null) on commit drop;
${backupTables.map((name) => `create temp table ${alias(name)} (like ${name} including constraints including indexes) on commit drop;`).join('\n')}
insert into backup_relation values
  ${backupTables.map((name) => `('${name}','pg_temp.${alias(name)}',${counts[name]})`).join(',\n  ')};
do $guard$
begin
  if exists(select from backup_data where envelope->>'type' is distinct from 'row'
      or (envelope - array['type','table','row'])<>'{}'::jsonb
      or jsonb_typeof(row_data) is distinct from 'object'
      or not coalesce(relation in (${tableList}),false)
      or (case when relation='public.households' then row_data->>'id'
            when relation='public.profiles' then '${household}' else row_data->>'household_id' end) is distinct from '${household}'
      or (relation='public.household_members' and row_data->>'user_id' is distinct from row_data->>'id')
      or (relation='private.allowed_identities' and row_data ? 'email')
      or (relation='private.operation_keys' and row_data->>'operation' in (${syncOperations})))
    or (select count(*) from backup_data where relation='public.households')<>1 then
    raise exception 'Registro do backup fora do escopo permitido.';
  end if;
end $guard$;
${inputs}
do $stage$
declare r record; keys text[]; bigint_keys text[]; invalid boolean;
begin
  for r in select * from backup_relation loop
    select array_agg(attname::text),array_agg(attname::text) filter(where atttypid='bigint'::regtype)
    into keys,bigint_keys from pg_attribute where attrelid=r.original and attnum>0 and not attisdropped;
    select exists(select from backup_data where relation=r.original::text
      and (not row_data ?& keys or row_data - keys <> '{}'::jsonb or exists(
        select from unnest(bigint_keys) k where jsonb_typeof(row_data->k) not in('string','null'))))
    into invalid;
    if invalid or (select count(*) from backup_data where relation=r.original::text)<>r.expected then
      raise exception 'Colunas ou contagem incompatíveis em %.',r.original;
    end if;
    execute format('insert into %s select (jsonb_populate_record(null::%s,row_data)).*
      from backup_data where relation=$1',r.stage,r.original) using r.original::text;
  end loop;
  if (select count(*) from ${alias('public.household_members')})<>(select count(*) from backup_identity_map)
     or exists(select from backup_identity_map i
       where not exists(select from ${alias('public.household_members')} m where m.id=i.member_id and m.user_id=i.user_id))
     or exists(select from ${alias('public.profiles')} p
       where not exists(select from ${alias('public.household_members')} m where m.user_id=p.auth_user_id)) then
    raise exception 'O mapeamento não cobre os integrantes do backup.';
  end if;
  for r in select f.conrelid,f.confrelid,f.conkey,f.confkey,child.stage as child_table,
      coalesce(parent.stage,case when f.confrelid='auth.users'::regclass then 'pg_temp.backup_identity_map'::regclass end) as parent_table
      from pg_constraint f join backup_relation child on child.original=f.conrelid
      left join backup_relation parent on parent.original=f.confrelid where f.contype='f'
  loop
    if r.parent_table is null then raise exception 'Relação externa ausente no backup.';end if;
    execute format('alter table %s add foreign key (%s) references %s(%s)',
      r.child_table, (select string_agg(quote_ident(a.attname),',' order by num)
        from unnest(r.conkey) with ordinality k(attnum,num) join pg_attribute a on a.attnum=k.attnum and a.attrelid=r.conrelid),
      r.parent_table, case when r.confrelid='auth.users'::regclass then 'user_id'
        else (select string_agg(quote_ident(a.attname),',' order by num) from unnest(r.confkey) with ordinality k(attnum,num)
          join pg_attribute a on a.attnum=k.attnum and a.attrelid=r.confrelid) end);
  end loop;
  if exists(select from ${alias('private.financial_evidence')} e
      where e.path is distinct from e.household_id::text||'/'||e.id::text
        or (e.target_kind='OBLIGATION' and not exists(select from ${alias('private.obligations')} o
          where o.id=e.target_id and o.version>=e.target_version))
        or (e.target_kind='PAYMENT' and not exists(select from ${alias('private.payments')} p
          where p.id=e.target_id and p.version>=e.target_version))
        or (e.target_kind='JUSTIFICATION' and not exists(select from ${alias('public.audit_events')} a
          where a.id=e.target_id and a.action='reconciliation.explain' and
           a.changes#>>'{after,after,explanationVersion}'=e.target_version::text))) then
    raise exception 'Referência de comprovante inválida.';
  end if;
end $stage$;
create function pg_temp.load_backup_table(relation regclass, extra_join text, row_overlay text, ordering text)
returns void language plpgsql as $load$
declare columns text; staging regclass; preserves_identity boolean;
begin
  select stage into strict staging from backup_relation where original=relation;
  select string_agg(format('%I',attname),',' order by attnum),bool_or(attidentity='a')
  into columns,preserves_identity from pg_attribute
    where attrelid=relation and attnum>0 and not attisdropped and attgenerated='';
  execute format('insert into %s(%s)%s select %s from %s t %s
    cross join lateral jsonb_populate_record(null::%s, to_jsonb(t)||(%s)) typed%s',
    relation,columns,case when preserves_identity then ' overriding system value' else '' end,
    (select string_agg(format('typed.%I',attname),',' order by attnum) from pg_attribute
       where attrelid=relation and attnum>0 and not attisdropped and attgenerated=''),
    staging, extra_join, relation,row_overlay,case when ordering is null then '' else ' order by '||ordering end);
end $load$;
${restoreDomain(household)}
`;
  return { beforeRows, afterRows };
}
