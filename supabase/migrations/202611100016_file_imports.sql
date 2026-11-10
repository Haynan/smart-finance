create table private.import_batches (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,account_id uuid not null,
  format text not null check(format in('CSV','OFX')),file_hash text not null check(file_hash~'^[a-f0-9]{64}$'),mapping_hash text not null check(mapping_hash~'^[a-f0-9]{64}$'),
  file_bytes integer not null check(file_bytes between 1 and 2097152),total_rows integer not null check(total_rows between 1 and 10000),
  next_ordinal integer not null default 1 check(next_ordinal between 1 and total_rows+1),
  source_account_reference text check(length(source_account_reference) between 1 and 200),source_account_type text,currency text not null check(currency~'^[A-Z]{3}$'),options jsonb not null check(jsonb_typeof(options)='object'),
  state text not null default 'APPLYING' check(state in('APPLYING','COMPLETE','UNDONE')),
  inserted integer not null default 0 check(inserted>=0),unchanged integer not null default 0 check(unchanged>=0),review integer not null default 0 check(review>=0),candidates integer not null default 0 check(candidates>=0),
  version integer not null default 1 check(version>0),created_by uuid not null,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),undone_at timestamptz,
  check(inserted+unchanged+review=next_ordinal-1),check((state='UNDONE')=(undone_at is not null)),
  check((format='CSV' and source_account_type is null) or (format='OFX' and source_account_type is not null and source_account_type in('BANK','CREDIT_CARD'))),
  unique(account_id,file_hash),unique(household_id,id),foreign key(household_id,account_id) references private.accounts(household_id,id),
  foreign key(household_id,created_by) references public.household_members(household_id,id)
);
create index import_batch_history on private.import_batches(household_id,created_at desc,id);

alter table private.bank_transactions
  add column import_batch_id uuid,
  add column file_fitid text check(length(file_fitid) between 1 and 200),
  add column import_undone_at timestamptz,
  add foreign key(household_id,import_batch_id) references private.import_batches(household_id,id),
  add constraint file_source_batch check((source in('CSV','OFX'))=(import_batch_id is not null)),
  add constraint file_undo_source check(import_undone_at is null or source in('CSV','OFX')),
  add constraint file_fitid_source check((source='OFX')=(file_fitid is not null)),
  drop constraint bank_transactions_source_check,
  drop constraint bank_transactions_cents_check,
  drop constraint bank_transactions_original_description_check,
  drop constraint bank_transactions_check,
  drop constraint imported_original_required,
  add constraint bank_transactions_source_check check(source in('MANUAL','PLUGGY','CSV','OFX')),
  add constraint bank_transactions_cents_check check((source='MANUAL' and cents is not null and cents between 1 and 999999999999999) or (source<>'MANUAL' and (cents is null or cents between 0 and 999999999999999))),
  add constraint bank_transactions_original_description_check check((source='MANUAL' and length(btrim(original_description)) between 3 and 200) or (source<>'MANUAL' and length(btrim(original_description)) between 1 and 1000)),
  add constraint bank_transactions_check check((source='MANUAL' and ((status='PENDING' and confirmed_by is null and confirmed_at is null) or (status='POSTED' and confirmed_by is not null and confirmed_at is not null))) or (source<>'MANUAL' and confirmed_by is null and confirmed_at is null)),
  add constraint imported_original_required check(source='MANUAL' or (original_cents is not null and original_currency is not null and ((date_semantic='CIVIL' and source_instant is null) or (date_semantic='INSTANT' and source_instant is not null and (source_instant at time zone 'America/Fortaleza')::date=civil_date))));
create unique index file_fitid_identity on private.bank_transactions(account_id,file_fitid) where file_fitid is not null;
create index file_batch_transactions on private.bank_transactions(household_id,import_batch_id,id) where import_batch_id is not null;

create table private.import_rows (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,batch_id uuid not null,ordinal integer not null check(ordinal between 1 and 10000),
  transaction_id uuid not null,external_id text check(length(external_id) between 1 and 200),outcome text not null check(outcome in('INSERTED','UNCHANGED','REVIEW')),
  data jsonb not null check(jsonb_typeof(data)='object'),pending_revision jsonb check(jsonb_typeof(pending_revision)='object'),created_at timestamptz not null default now(),
  check((outcome='REVIEW')=(pending_revision is not null)),unique(batch_id,ordinal),unique(household_id,id),
  foreign key(household_id,batch_id) references private.import_batches(household_id,id),foreign key(household_id,transaction_id) references private.bank_transactions(household_id,id)
);
create index file_row_transaction on private.import_rows(household_id,transaction_id,batch_id);
alter table private.import_batches enable row level security;
alter table private.import_rows enable row level security;
revoke all on private.import_batches,private.import_rows from public,anon,authenticated,service_role;
grant select on private.import_batches,private.import_rows to authenticated;
create policy import_batch_read on private.import_batches for select to authenticated using(private.financial_member(household_id));
create policy import_row_read on private.import_rows for select to authenticated using(private.financial_member(household_id));
create view public.import_batches_read with(security_invoker=true) as select * from private.import_batches;
create view public.import_rows_read with(security_invoker=true) as
  select r.id,r.household_id,r.batch_id,r.ordinal,r.transaction_id,r.external_id,r.outcome,r.data,
    jsonb_build_object('description',t.original_description,'civilDate',t.civil_date,'cents',t.cents::text,'originalCents',t.original_cents::text,'originalCurrency',t.original_currency,'direction',t.direction,'status',t.status,'version',t.version) as canonical,
    t.import_undone_at,r.created_at
  -- OFFSET 0 mantém a busca por PK correlacionada e evita reavaliar a RLS para pares sem relação, mesmo sem estatísticas.
  from private.import_rows r join lateral(
    select source.* from private.bank_transactions source where source.id=r.transaction_id offset 0
  ) t on true;
revoke all on public.import_batches_read,public.import_rows_read from public,anon,authenticated;
grant select on public.import_batches_read,public.import_rows_read to authenticated;
create or replace view public.transactions_read with(security_invoker=true) as
  select id,household_id,account_id,source,source_date_raw,date_semantic,civil_date,period,original_description as description,
    cents::text as cents,direction,currency,economic_type,status,category_id,payer_id,operational_member_id,reported_by,confirmed_by,confirmed_at,version,created_at,updated_at,import_undone_at from private.bank_transactions;
create or replace view public.duplicate_candidates_read with(security_invoker=true) as
  select c.id,c.household_id,c.account_id,c.first_transaction_id,c.second_transaction_id,c.match_kind,c.matched_value,c.created_at,
    jsonb_build_object('id',a.id,'description',a.original_description,'date',a.civil_date,'direction',a.direction,'source',a.source,'cents',a.cents::text,'originalCents',a.original_cents::text,'originalCurrency',coalesce(a.original_currency,a.currency)) as first_record,
    jsonb_build_object('id',b.id,'description',b.original_description,'date',b.civil_date,'direction',b.direction,'source',b.source,'cents',b.cents::text,'originalCents',b.original_cents::text,'originalCurrency',coalesce(b.original_currency,b.currency)) as second_record
  from private.duplicate_candidates c join private.bank_transactions a on a.id=c.first_transaction_id and a.household_id=c.household_id
    join private.bank_transactions b on b.id=c.second_transaction_id and b.household_id=c.household_id
  where a.import_undone_at is null and b.import_undone_at is null;

create function private.validate_file_manifest(p_household uuid,p jsonb) returns private.accounts language plpgsql security invoker set search_path='' as $$
declare a private.accounts;b private.import_batches;r jsonb;n integer;
begin
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p->'accountId') is distinct from 'string' or jsonb_typeof(p->'accountVersion') is distinct from 'number'
    or p->>'accountVersion'!~'^[1-9][0-9]*$' or coalesce(p->>'format','') not in('CSV','OFX') or coalesce(p->>'fileHash','')!~'^[a-f0-9]{64}$' or coalesce(p->>'mappingHash','')!~'^[a-f0-9]{64}$'
    or jsonb_typeof(p->'fileBytes') is distinct from 'number' or p->>'fileBytes'!~'^[1-9][0-9]*$' or (p->>'fileBytes')::integer>2097152
    or jsonb_typeof(p->'totalRows') is distinct from 'number' or p->>'totalRows'!~'^[1-9][0-9]*$' or (p->>'totalRows')::integer>10000
    or jsonb_typeof(p->'startOrdinal') is distinct from 'number' or p->>'startOrdinal'!~'^[1-9][0-9]*$' or coalesce(p->>'currency','')!~'^[A-Z]{3}$'
    or not(p?'sourceAccountReference') or (p->>'sourceAccountReference' is not null and (jsonb_typeof(p->'sourceAccountReference') is distinct from 'string' or length(p->>'sourceAccountReference') not between 1 and 200))
    or not(p?'sourceAccountType') or (p->>'format'='CSV' and p->>'sourceAccountType' is not null)
    or (p->>'format'='OFX' and (coalesce(p->>'sourceAccountType','') not in('BANK','CREDIT_CARD') or p->>'sourceAccountReference' is null))
    or jsonb_typeof(p->'options') is distinct from 'object' or jsonb_typeof(p->'rows') is distinct from 'array' or jsonb_array_length(p->'rows') not between 1 and 200
    or (p->>'startOrdinal')::integer+jsonb_array_length(p->'rows')-1>(p->>'totalRows')::integer then raise exception 'Manifesto inválido' using errcode='22023';end if;
  select * into a from private.accounts where household_id=p_household and id=(p->>'accountId')::uuid and type in('BANK','CREDIT_CARD');
  if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
  if p->>'format'='OFX' and p->>'sourceAccountType' is distinct from a.type then raise exception 'Tipo de conta incompatível' using errcode='22023';end if;
  if a.version<>(p->>'accountVersion')::integer then raise exception 'Conta mudou' using errcode='40001';end if;
  select * into b from private.import_batches where account_id=a.id and file_hash=p->>'fileHash';
  if found and (b.format,b.mapping_hash,b.file_bytes,b.total_rows,b.source_account_reference,b.source_account_type,b.currency,b.options)
    is distinct from (p->>'format',p->>'mappingHash',(p->>'fileBytes')::integer,(p->>'totalRows')::integer,p->>'sourceAccountReference',p->>'sourceAccountType',p->>'currency',p->'options') then raise exception 'Mapeamento mudou' using errcode='40001';end if;
  n:=(p->>'startOrdinal')::integer;
  for r in select value from jsonb_array_elements(p->'rows') loop
    if jsonb_typeof(r) is distinct from 'object' or jsonb_typeof(r->'ordinal') is distinct from 'number' or r->>'ordinal' is distinct from n::text
      or not(r?'externalId') or (p->>'format'='OFX' and r->>'externalId' is null) or (r->>'externalId' is not null and (p->>'format'='CSV' or jsonb_typeof(r->'externalId') is distinct from 'string' or length(btrim(r->>'externalId')) not between 1 and 200))
      or jsonb_typeof(r->'sourceDateRaw') is distinct from 'string' or length(r->>'sourceDateRaw') not between 1 and 100 or coalesce(r->>'dateSemantic','') not in('CIVIL','INSTANT')
      or coalesce(r->>'civilDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or jsonb_typeof(r->'description') is distinct from 'string' or length(btrim(r->>'description')) not between 1 and 1000
      or jsonb_typeof(r->'originalCents') is distinct from 'string' or coalesce(r->>'originalCents','')!~'^(0|-?[1-9][0-9]{0,14})$' or jsonb_typeof(r->'originalCurrency') is distinct from 'string' or coalesce(r->>'originalCurrency','')!~'^[A-Z]{3}$'
      or not(r?'cents') or (r->>'cents' is not null and (jsonb_typeof(r->'cents') is distinct from 'string' or r->>'cents'!~'^(0|[1-9][0-9]{0,14})$'))
      or coalesce(r->>'direction','') not in('IN','OUT') or r->>'status' is distinct from 'POSTED' or not(r?'instant') then raise exception 'Linha inválida' using errcode='22023';end if;
    if (r->>'civilDate')::date not between '0001-01-01'::date and '9999-12-31'::date
      or (r->>'originalCurrency'='BRL' and r->>'cents' is distinct from abs((r->>'originalCents')::bigint)::text)
      or (r->>'originalCurrency'<>'BRL' and r->>'cents' is not null)
      or (r->>'dateSemantic'='CIVIL' and r->>'instant' is not null)
      or (r->>'dateSemantic'='INSTANT' and (r->>'instant' is null or jsonb_typeof(r->'instant') is distinct from 'string' or r->>'instant'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+-][0-9]{2}:[0-9]{2})$' or ((r->>'instant')::timestamptz at time zone 'America/Fortaleza')::date is distinct from (r->>'civilDate')::date))
      or ((p->>'format'='OFX' or p#>>'{options,direction,mode}'='SIGNED') and r->>'direction' is distinct from case when (r->>'originalCents')::bigint<0 then 'OUT' else 'IN' end) then raise exception 'Dinheiro ou data incoerente' using errcode='22023';end if;
    n:=n+1;
  end loop;
  return a;
end;
$$;
revoke all on function private.validate_file_manifest(uuid,jsonb) from public,anon,authenticated,service_role;

create function private.file_candidate(p_household uuid,p_account uuid,p_batch uuid,p_row jsonb) returns private.bank_transactions language sql stable security invoker set search_path='' as $$
  select t.* from private.bank_transactions t where t.household_id=p_household and t.account_id=p_account and t.import_undone_at is null
    and (t.import_batch_id is null or p_batch is null or t.import_batch_id<>p_batch)
    and t.civil_date=(p_row->>'civilDate')::date and t.direction=p_row->>'direction' and lower(btrim(t.original_description))=lower(btrim(p_row->>'description'))
    and ((t.cents is not null and t.cents=(p_row->>'cents')::bigint) or (t.cents is null and p_row->>'cents' is null and t.original_currency=p_row->>'originalCurrency' and abs(t.original_cents)=abs((p_row->>'originalCents')::bigint)))
  -- shortcut: primeira coincidência por linha; ampliar na revisão paginada da Sprint 05 se a conferência exigir todos os pares.
  order by t.id limit 1;
$$;
revoke all on function private.file_candidate(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create function private.file_batch_result(b private.import_batches) returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('batchId',b.id,'state',b.state,'nextOrdinal',b.next_ordinal,'totalRows',b.total_rows,'inserted',b.inserted,'unchanged',b.unchanged,'review',b.review,'candidates',b.candidates);
$$;
revoke all on function private.file_batch_result(private.import_batches) from public,anon,authenticated,service_role;

create function private.file_preview(p_household uuid,p_payload jsonb) returns jsonb language plpgsql security invoker set search_path='' as $$
declare a private.accounts;b private.import_batches;t private.bank_transactions;c private.bank_transactions;r jsonb;inserted integer:=0;unchanged integer:=0;review integer:=0;candidates jsonb:='[]';
begin
  a:=private.validate_file_manifest(p_household,p_payload);
  select * into b from private.import_batches where account_id=a.id and file_hash=p_payload->>'fileHash';
  if b.state='UNDONE' then
    return jsonb_build_object('approval',p_payload,'batch',jsonb_build_object('id',b.id,'state',b.state,'nextOrdinal',b.next_ordinal,'version',b.version),
      'counts',jsonb_build_object('inserted',0,'unchanged',0,'review',0,'candidates',0),'candidates','[]'::jsonb);end if;
  for r in select value from jsonb_array_elements(p_payload->'rows') loop
    t:=null;
    if p_payload->>'format'='OFX' and r->>'externalId' is not null then select * into t from private.bank_transactions where account_id=a.id and file_fitid=r->>'externalId';end if;
    if t.id is not null then
      if t.import_undone_at is not null then raise exception 'FITID desfeito exige revisão explícita' using errcode='40001';end if;
      if (t.cents,t.direction,t.civil_date,t.original_cents,t.original_currency,t.status) is distinct from ((r->>'cents')::bigint,r->>'direction',(r->>'civilDate')::date,(r->>'originalCents')::bigint,r->>'originalCurrency',r->>'status') then review:=review+1;else unchanged:=unchanged+1;end if;
    elsif b.id is not null and exists(select 1 from private.import_rows where batch_id=b.id and ordinal=(r->>'ordinal')::integer) then unchanged:=unchanged+1;
    else
      inserted:=inserted+1;c:=private.file_candidate(p_household,a.id,b.id,r);
      if c.id is not null then candidates:=candidates||jsonb_build_array(jsonb_build_object('ordinal',(r->>'ordinal')::integer,'transactionId',c.id,'description',c.original_description,'civilDate',c.civil_date,'cents',c.cents::text,'direction',c.direction,'source',c.source));end if;
    end if;
  end loop;
  return jsonb_build_object('approval',p_payload,'batch',case when b.id is not null then jsonb_build_object('id',b.id,'state',b.state,'nextOrdinal',b.next_ordinal,'version',b.version) end,
    'counts',jsonb_build_object('inserted',inserted,'unchanged',unchanged,'review',review,'candidates',jsonb_array_length(candidates)),'candidates',candidates);
end;
$$;
revoke all on function private.file_preview(uuid,jsonb) from public,anon,authenticated,service_role;

create function public.preview_file_import_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;preview jsonb;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);preview:=private.file_preview(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'data',preview,'version',coalesce((preview#>>'{batch,version}')::integer,1),'correlationId',gen_random_uuid());
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Conta indisponível nesta sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT','O arquivo, a conta ou a origem mudou. Revise a importação.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise o arquivo, os limites e as linhas indicadas.');
end;
$$;
revoke all on function public.preview_file_import_batch(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.preview_file_import_batch(uuid,text,jsonb) to service_role;

create function public.commit_file_import_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_approved jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;a private.accounts;b private.import_batches;t private.bank_transactions;c private.bank_transactions;saved private.operation_keys;
  fingerprint text;result jsonb;preview jsonb;before_state jsonb;correlation uuid:=gen_random_uuid();r jsonb;outcome text;added integer:=0;same_rows integer:=0;revised integer:=0;coincidences integer:=0;new_batch boolean;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then return private.sync_error('VALIDATION_ERROR','Revise a confirmação da importação.');end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_approved,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='commit_file_import_batch' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');end if;
  a:=private.validate_file_manifest(actor.household_id,p_payload);
  select * into b from private.import_batches where account_id=a.id and file_hash=p_payload->>'fileHash' for update;
  if found and b.state in('COMPLETE','UNDONE') then return jsonb_build_object('ok',true,'data',private.file_batch_result(b),'version',b.version,'correlationId',correlation);end if;
  new_batch:=b.id is null;
  if p_version<>coalesce(b.version,0) then return private.sync_error('VERSION_CONFLICT','O lote mudou. Atualize a prévia.');end if;
  if (p_payload->>'startOrdinal')::integer<>coalesce(b.next_ordinal,1) then return private.sync_error('VERSION_CONFLICT','Retome pelo próximo ordinal do lote.');end if;
  preview:=private.file_preview(actor.household_id,p_payload);
  if preview->'approval' is distinct from p_approved then return private.sync_error('VERSION_CONFLICT','A prévia mudou. Revise novamente antes de confirmar.');end if;
  before_state:=case when b.id is not null then jsonb_build_object('state',b.state,'nextOrdinal',b.next_ordinal,'inserted',b.inserted,'unchanged',b.unchanged,'review',b.review,'candidates',b.candidates) end;
  if new_batch then
    insert into private.import_batches(household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,source_account_reference,source_account_type,currency,options,created_by)
      values(actor.household_id,a.id,p_payload->>'format',p_payload->>'fileHash',p_payload->>'mappingHash',(p_payload->>'fileBytes')::integer,(p_payload->>'totalRows')::integer,p_payload->>'sourceAccountReference',p_payload->>'sourceAccountType',p_payload->>'currency',p_payload->'options',actor.id) returning * into b;end if;
  for r in select value from jsonb_array_elements(p_payload->'rows') loop
    t:=null;c:=null;
    if b.format='OFX' and r->>'externalId' is not null then select * into t from private.bank_transactions where account_id=a.id and file_fitid=r->>'externalId';end if;
    if t.id is not null then
      if t.import_undone_at is not null then raise exception 'Origem desfeita exige revisão' using errcode='40001';end if;
      if (t.cents,t.direction,t.civil_date,t.original_cents,t.original_currency,t.status) is distinct from ((r->>'cents')::bigint,r->>'direction',(r->>'civilDate')::date,(r->>'originalCents')::bigint,r->>'originalCurrency',r->>'status') then
        outcome:='REVIEW';revised:=revised+1;update private.bank_transactions set version=version+1,updated_at=now() where id=t.id;
      else outcome:='UNCHANGED';same_rows:=same_rows+1;end if;
    else
      c:=private.file_candidate(actor.household_id,a.id,b.id,r);
      insert into private.bank_transactions(household_id,account_id,source,source_date_raw,date_semantic,civil_date,source_instant,original_description,cents,direction,status,economic_type,reported_by,original_cents,original_currency,import_batch_id,file_fitid)
        values(actor.household_id,a.id,b.format,r->>'sourceDateRaw',r->>'dateSemantic',(r->>'civilDate')::date,(r->>'instant')::timestamptz,r->>'description',(r->>'cents')::bigint,r->>'direction','POSTED','UNCLASSIFIED',actor.id,(r->>'originalCents')::bigint,r->>'originalCurrency',b.id,r->>'externalId') returning * into t;
      outcome:='INSERTED';added:=added+1;
      if c.id is not null then
        insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind) values(actor.household_id,a.id,least(c.id,t.id),greatest(c.id,t.id),'ATTRIBUTES') on conflict(household_id,first_transaction_id,second_transaction_id) do nothing;
        coincidences:=coincidences+1;end if;
    end if;
    insert into private.import_rows(household_id,batch_id,ordinal,transaction_id,external_id,outcome,data,pending_revision)
      values(actor.household_id,b.id,(r->>'ordinal')::integer,t.id,r->>'externalId',outcome,r,case when outcome='REVIEW' then r end);
  end loop;
  update private.import_batches set next_ordinal=next_ordinal+jsonb_array_length(p_payload->'rows'),inserted=import_batches.inserted+added,unchanged=import_batches.unchanged+same_rows,review=import_batches.review+revised,candidates=import_batches.candidates+coincidences,
    state=case when next_ordinal+jsonb_array_length(p_payload->'rows')>total_rows then 'COMPLETE' else 'APPLYING' end,version=version+case when new_batch then 0 else 1 end,updated_at=now() where id=b.id returning * into b;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'import.file',b.id,jsonb_build_object('before',before_state,
    'after',jsonb_build_object('state',b.state,'nextOrdinal',b.next_ordinal,'inserted',b.inserted,'unchanged',b.unchanged,'review',b.review,'candidates',b.candidates),'accountId',a.id,'fileHash',b.file_hash,'format',b.format),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',private.file_batch_result(b),'version',b.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'commit_file_import_batch',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Conta indisponível nesta sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','O lote, a conta ou o FITID mudou. Uma origem desfeita exige revisão explícita.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise o arquivo e as linhas antes de importar.');
end;
$$;
revoke all on function public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) to service_role;

create function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare b private.import_batches;ids uuid[];versions integer[];blocked jsonb;
begin
  select * into b from private.import_batches where id=p_batch and household_id=p_household;
  if not found then raise exception 'Lote indisponível' using errcode='42501';end if;
  select coalesce(array_agg(t.id order by t.id),'{}'),coalesce(array_agg(t.version order by t.id),'{}') into ids,versions from private.bank_transactions t
    where t.household_id=p_household and t.import_batch_id=b.id and t.import_undone_at is null;
  if exists(select 1 from private.bank_transactions t join public.period_closures c on c.household_id=t.household_id and c.period=t.period and c.reopened_at is null where t.household_id=p_household and t.id=any(ids)) then
    blocked:=jsonb_build_object('code','PERIOD_CLOSED','reason','Reabra a competência antes de desfazer a importação.');
  elsif exists(select 1 from private.transaction_obligation_links where household_id=p_household and transaction_id=any(ids))
    or exists(select 1 from private.payments where household_id=p_household and transaction_id=any(ids) and status<>'REVERSED')
    or exists(select 1 from private.import_rows r join private.import_batches other on other.household_id=r.household_id and other.id=r.batch_id where r.household_id=p_household and r.transaction_id=any(ids) and other.id<>b.id and other.state<>'UNDONE') then
    blocked:=jsonb_build_object('code','VALIDATION_ERROR','reason','Desfaça primeiro os vínculos, pagamentos e outros lotes que usam esta origem.');end if;
  return jsonb_build_object('approval',jsonb_build_object('batchId',b.id,'version',b.version,'transactionIds',to_jsonb(ids),'transactionVersions',to_jsonb(versions)),'rows',cardinality(ids),'blocked',blocked);
end;
$$;
revoke all on function private.file_undo_preview(uuid,uuid) from public,anon,authenticated,service_role;

create function public.preview_undo_file_import(p_actor_user_id uuid,p_session_aal text,p_batch_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;preview jsonb;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);preview:=private.file_undo_preview(actor.household_id,p_batch_id);
  return jsonb_build_object('ok',true,'data',preview,'version',(preview#>>'{approval,version}')::integer,'correlationId',gen_random_uuid());
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Lote indisponível nesta sessão.');
end;
$$;
revoke all on function public.preview_undo_file_import(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.preview_undo_file_import(uuid,text,uuid) to service_role;

create function public.undo_file_import(p_actor_user_id uuid,p_session_aal text,p_batch_id uuid,p_approved jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;b private.import_batches;saved private.operation_keys;fingerprint text;preview jsonb;result jsonb;before_state jsonb;correlation uuid:=gen_random_uuid();rows integer;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then return private.sync_error('VALIDATION_ERROR','Revise o desfazimento do lote.');end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_batch_id,p_approved,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='undo_file_import' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');end if;
  select * into b from private.import_batches where id=p_batch_id and household_id=actor.household_id for update;
  if not found then return private.sync_error('FORBIDDEN','Lote indisponível nesta sessão.');end if;
  if b.version<>p_version then return private.sync_error('VERSION_CONFLICT','O lote mudou. Atualize a prévia.');end if;
  preview:=private.file_undo_preview(actor.household_id,b.id);
  if preview->'blocked'<>'null'::jsonb then return private.sync_error(preview#>>'{blocked,code}',preview#>>'{blocked,reason}');end if;
  if preview->'approval' is distinct from p_approved then return private.sync_error('VERSION_CONFLICT','A prévia mudou. Revise novamente antes de desfazer.');end if;
  rows:=(preview->>'rows')::integer;
  if b.state='UNDONE' then return jsonb_build_object('ok',true,'data',jsonb_build_object('batchId',b.id,'state','UNDONE','rows',0),'version',b.version,'correlationId',correlation);end if;
  before_state:=jsonb_build_object('state',b.state,'nextOrdinal',b.next_ordinal,'inserted',b.inserted,'unchanged',b.unchanged,'review',b.review,'candidates',b.candidates);
  update private.bank_transactions set import_undone_at=now(),version=version+1,updated_at=now() where household_id=actor.household_id and import_batch_id=b.id and import_undone_at is null;
  update private.import_batches set state='UNDONE',undone_at=now(),version=version+1,updated_at=now() where id=b.id returning * into b;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'undo.file',b.id,jsonb_build_object('before',before_state,
    'after',jsonb_build_object('state',b.state,'nextOrdinal',b.next_ordinal,'inserted',b.inserted,'unchanged',b.unchanged,'review',b.review,'candidates',b.candidates),'accountId',b.account_id,'fileHash',b.file_hash,'format',b.format),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('batchId',b.id,'state','UNDONE','rows',rows),'version',b.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'undo_file_import',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Lote indisponível nesta sessão.');
end;
$$;
revoke all on function public.undo_file_import(uuid,text,uuid,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.undo_file_import(uuid,text,uuid,jsonb,integer,uuid,text) to service_role;

create function private.guard_undone_file_link() returns trigger language plpgsql security definer set search_path='' as $$
declare undone timestamptz;
begin
  select import_undone_at into undone from private.bank_transactions where household_id=new.household_id and id=new.transaction_id for update;
  if undone is not null then raise exception 'Origem desfeita não admite novo vínculo' using errcode='23514';end if;
  return new;
end;
$$;
revoke all on function private.guard_undone_file_link() from public,anon,authenticated,service_role;
create trigger guard_undone_file_link before insert or update on private.transaction_obligation_links for each row execute function private.guard_undone_file_link();

create or replace function private.plan_payment(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare movement private.bank_transactions;account private.accounts;payment private.payments;people uuid[];posting date;confirmed boolean;paid_a bigint;paid_b bigint;
  link record;used_a bigint;used_b bigint;pending_cents bigint;reserved bigint[];financed bigint[];total_a bigint:=0;total_b bigint:=0;total numeric:=0;number integer:=0;credit bigint[];allocations jsonb:='[]';
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'transactionId') is distinct from 'string'
    or jsonb_typeof(p_payload->'date') is distinct from 'string' or p_payload->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'confirmed') is distinct from 'boolean' or jsonb_typeof(p_payload->'contributions') is distinct from 'array' then raise exception 'Pagamento inválido' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'contributions')<>2 then raise exception 'Informe duas contribuições' using errcode='22023';end if;
  for number in 0..1 loop
    if jsonb_typeof(p_payload->'contributions'->number) is distinct from 'string' or p_payload->'contributions'->>number !~ '^(0|[1-9][0-9]{0,14})$' then raise exception 'Contribuição inválida' using errcode='22023';end if;
  end loop;
  number:=0;posting:=(p_payload->>'date')::date;confirmed:=(p_payload->>'confirmed')::boolean;
  if posting not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023';end if;
  if exists(select 1 from public.period_closures c where c.household_id=p_household and c.period=make_date(extract(year from posting)::int,extract(month from posting)::int,1) and c.reopened_at is null) then raise exception 'Competência fechada' using errcode='P0002';end if;
  select * into movement from private.bank_transactions t where t.household_id=p_household and t.id=(p_payload->>'transactionId')::uuid;
  if not found or movement.import_undone_at is not null then raise exception 'Movimento indisponível' using errcode='42501';end if;
  select * into account from private.accounts a where a.household_id=p_household and a.id=movement.account_id;
  if account.type not in('BANK','CASH') or movement.direction<>'OUT' or movement.economic_type not in('EXPENSE','FEE') or movement.source<>'MANUAL' or movement.payer_id is null then
    raise exception 'A origem não comprova pagamento elegível' using errcode='22023';end if;
  if confirmed and account.type<>'CASH' then raise exception 'Banco informado permanece provisório até evidência bancária' using errcode='22023';end if;
  select * into payment from private.payments p where p.household_id=p_household and p.transaction_id=movement.id;
  if payment.status='CONFIRMED' then raise exception 'Reverta antes de reaplicar' using errcode='22023';end if;
  select array_agg(m.id order by m.member_order) into people from public.household_members m where m.household_id=p_household and m.active;
  if cardinality(people) is distinct from 2 then raise exception 'Integrantes indisponíveis' using errcode='22023';end if;
  if payment.id is not null and (payment.member_a<>people[1] or payment.member_b<>people[2]) then raise exception 'Integrantes alterados' using errcode='22023';end if;
  paid_a:=(p_payload->'contributions'->>0)::bigint;paid_b:=(p_payload->'contributions'->>1)::bigint;
  if paid_a+paid_b<>movement.cents then raise exception 'Contribuições precisam fechar o movimento' using errcode='22023';end if;
  for link in select l.obligation_id,l.cents,o.total_cents,o.snapshot,c.kind,c.description from private.transaction_obligation_links l
    join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    where l.household_id=p_household and l.transaction_id=movement.id order by l.obligation_id loop
    number:=number+1;
    -- shortcut: até 100 alocações por movimento; ampliar somente com um fluxo de conciliação em lote.
    if number>100 or link.kind<>'ONE_OFF' or link.snapshot->'members' is distinct from to_jsonb(people) then raise exception 'Base de responsabilidade indisponível' using errcode='22023';end if;
    select coalesce(sum(a.financed_a_cents) filter(where p.status='CONFIRMED'),0)::bigint,
      coalesce(sum(a.financed_b_cents) filter(where p.status='CONFIRMED'),0)::bigint,
      coalesce(sum(a.cents) filter(where p.status='PROVISIONAL'),0)::bigint into used_a,used_b,pending_cents
      from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      where a.household_id=p_household and a.obligation_id=link.obligation_id and p.status in('CONFIRMED','PROVISIONAL') and p.id is distinct from payment.id;
    if link.cents>link.total_cents-used_a-used_b-pending_cents then raise exception 'Alocação excede o saldo do conjunto ativo' using errcode='P0003';end if;
    if not confirmed and pending_cents>0 then
      reserved:=private.funded_responsibility(pending_cents,(link.snapshot->'shares'->>0)::bigint,(link.snapshot->'shares'->>1)::bigint,used_a,used_b);
      used_a:=used_a+reserved[1];used_b:=used_b+reserved[2];
    end if;
    financed:=private.funded_responsibility(link.cents,(link.snapshot->'shares'->>0)::bigint,(link.snapshot->'shares'->>1)::bigint,used_a,used_b);
    total:=total+link.cents;total_a:=total_a+financed[1];total_b:=total_b+financed[2];
    allocations:=allocations||jsonb_build_array(jsonb_build_object('obligationId',link.obligation_id,'description',link.description,'cents',link.cents::text,
      'approved',link.snapshot->'shares','fundedBefore',jsonb_build_array(used_a::text,used_b::text),'financed',jsonb_build_array(financed[1]::text,financed[2]::text),'basis','CASH_PURCHASE'));
  end loop;
  if total<>movement.cents or number=0 then raise exception 'Vincule todo o valor a obrigações existentes antes de confirmar' using errcode='22023';end if;
  credit:=private.contribution_credits(paid_a,paid_b,total_a,total_b);
  return jsonb_build_object('transactionId',movement.id,'transactionVersion',movement.version,'paymentId',payment.id,'paymentVersion',coalesce(payment.version,0),
    'paidOn',movement.civil_date,'date',posting,'amount',movement.cents::text,'accountType',account.type,'members',to_jsonb(people),'contributions',jsonb_build_array(paid_a::text,paid_b::text),
    'confirmed',confirmed,'allocations',allocations,'credits',jsonb_build_array(credit[1]::text,credit[2]::text));
end;
$$;
