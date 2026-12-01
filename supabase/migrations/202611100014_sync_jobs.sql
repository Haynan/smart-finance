alter table private.bank_connections
  add column sync_authorized_at timestamptz,
  add column sync_authorized_by uuid,
  add column sync_policy_version text,
  add column manual_sync_requested_at timestamptz,
  add column daily_sync_requested_on date,
  add foreign key(household_id,sync_authorized_by) references public.household_members(household_id,id);
alter table private.external_transaction_refs add column source_missing_at timestamptz;
create or replace view public.imported_transactions_read with(security_invoker=true) as
  select distinct on(a.connection_id,r.transaction_id)
    r.id as ref_id,r.household_id,a.connection_id,a.account_id,r.account_ref_id,r.external_id,r.transaction_id,
    r.provider_id,r.provider_code,r.provider_updated_at,r.last_seen_at,
    exists(select 1 from private.external_transaction_refs pending where pending.household_id=r.household_id and pending.transaction_id=r.transaction_id and (pending.pending_revision is not null or pending.source_missing_at is not null)) as needs_review,
    t.original_description as description,t.civil_date,t.source_date_raw,t.date_semantic,t.direction,t.status,t.economic_type,
    t.cents::text as cents,t.original_cents::text as original_cents,t.original_currency,
    to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as instant,r.data->'cardMetadata' as card_metadata
  from private.external_transaction_refs r join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
    join private.bank_transactions t on t.id=r.transaction_id and t.household_id=r.household_id
  order by a.connection_id,r.transaction_id,r.provider_updated_at desc nulls last,r.last_seen_at desc,r.id;

create function private.clear_missing_sources(p_alias uuid,p_entries jsonb) returns void language sql security invoker set search_path='' as $$
  with cleared as (
    update private.external_transaction_refs r set source_missing_at=null
      where r.account_ref_id=p_alias and r.source_missing_at is not null and r.external_id in(select entry->>'externalId' from jsonb_array_elements(p_entries) entry)
      returning r.household_id,r.transaction_id
  ) update private.bank_transactions t set version=t.version+1,updated_at=now() where exists(select 1 from cleared where cleared.household_id=t.household_id and cleared.transaction_id=t.id);
$$;
revoke all on function private.clear_missing_sources(uuid,jsonb) from public,anon,authenticated,service_role;

create table private.sync_jobs (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,connection_id uuid not null unique,
  state text not null default 'PENDING' check(state in('PENDING','RUNNING','RETRY','BLOCKED','COMPLETE')),
  requested_generation integer not null default 0,running_generation integer not null default 0,completed_generation integer not null default 0,
  requested_from date,requested_to date,run_from date,run_to date,
  lease_token uuid,lease_until timestamptz,lease_started_at timestamptz,connection_version integer,
  consecutive_failures integer not null default 0 check(consecutive_failures between 0 and 3),
  next_attempt_at timestamptz,last_error_code text,last_progress_at timestamptz,last_completed_at timestamptz,
  version integer not null default 1 check(version>0),requested_at timestamptz not null default now(),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  check(0<=completed_generation and completed_generation<=running_generation and running_generation<=requested_generation),
  check((state='RUNNING')=(lease_token is not null and lease_until is not null)),
  unique(household_id,id),foreign key(household_id,connection_id) references private.bank_connections(household_id,id)
);
create index sync_jobs_ready on private.sync_jobs(state,next_attempt_at,requested_at);
create table private.webhook_receipts (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,connection_id uuid not null,job_id uuid not null,
  slot text not null check(slot in('A','B')),event text not null,event_id text check(length(event_id) between 1 and 200),
  resource_ids text[] not null default '{}' check(cardinality(resource_ids)<=2000),account_external_id text,
  created_at_from timestamptz,fingerprint text check(fingerprint~'^[a-f0-9]{64}$'),generation integer not null check(generation>0),received_at timestamptz not null default now(),
  foreign key(household_id,connection_id) references private.bank_connections(household_id,id),
  foreign key(household_id,job_id) references private.sync_jobs(household_id,id)
);
create unique index webhook_event_identity on private.webhook_receipts(connection_id,event_id) where event_id is not null;
create index webhook_generation on private.webhook_receipts(job_id,generation);
create table private.sync_job_tasks (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,job_id uuid not null,generation integer not null,
  ordinal integer not null check(ordinal>0),alias_id uuid not null,alias_version integer not null,
  kind text not null check(kind in('WINDOW','PENDING_IDS','UPSERT_IDS','DELETE_IDS','CREATED_SINCE','BILLS')),
  resource_ids text[] not null default '{}' check(cardinality(resource_ids)<=500),created_at_from timestamptz,
  cursor jsonb not null,cursor_history text[] not null,seen_ids text[] not null default '{}',complete boolean not null default false,
  unique(job_id,generation,ordinal),foreign key(household_id,job_id) references private.sync_jobs(household_id,id),
  foreign key(household_id,alias_id) references private.external_account_refs(household_id,id)
);
create index sync_task_next on private.sync_job_tasks(job_id,generation,ordinal) where not complete;
alter table private.sync_jobs enable row level security;
alter table private.webhook_receipts enable row level security;
alter table private.sync_job_tasks enable row level security;
revoke all on private.sync_jobs,private.webhook_receipts,private.sync_job_tasks from public,anon,authenticated,service_role;
grant select(id,household_id,connection_id,state,version,updated_at,next_attempt_at,last_error_code,consecutive_failures,requested_at,last_progress_at,last_completed_at) on private.sync_jobs to authenticated;
create policy sync_job_read on private.sync_jobs for select to authenticated using(private.financial_member(household_id));
create view public.sync_jobs_read with(security_invoker=true) as
  select id,household_id,connection_id,state,version,updated_at,next_attempt_at,last_error_code,consecutive_failures,requested_at,last_progress_at,last_completed_at from private.sync_jobs;
revoke all on public.sync_jobs_read from public,anon,authenticated;
grant select on public.sync_jobs_read to authenticated;

create function private.sync_error(p_code text,p_message text) returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object('ok',false,'code',p_code,'message',p_message,'correlationId',gen_random_uuid());
$$;
revoke all on function private.sync_error(text,text) from public,anon,authenticated,service_role;

create function private.sync_block_code(p_connection uuid) returns text language plpgsql security invoker set search_path='' as $$
declare c private.bank_connections;m public.household_members;h public.households;
begin
  select * into c from private.bank_connections where id=p_connection;
  if not found then return 'FORBIDDEN';end if;
  select * into h from public.households where id=c.household_id for update;
  select * into c from private.bank_connections where id=p_connection;
  if not found then return 'FORBIDDEN';end if;
  select member.* into m from public.household_members member join auth.users u on u.id=member.user_id
    join private.allowed_identities a on a.household_id=member.household_id and a.email=lower(u.email) and a.enabled
    where member.household_id=c.household_id and member.id=c.owner_id and member.active and u.email_confirmed_at is not null
      and member.shared_policy_accepted_at is not null and member.accepted_policy_version=h.shared_policy_version;
  if not found or c.status<>'ACTIVE' or c.slot is distinct from (case m.member_order when 0 then 'A' when 1 then 'B' end) then return 'FORBIDDEN';end if;
  if c.mode='personal' and h.pluggy_family_status<>'APPROVED' and exists(select 1 from private.bank_connections b where b.household_id=c.household_id and b.mode='personal' and b.owner_id<>c.owner_id) then return 'FORBIDDEN';end if;
  if c.consent_expires_at<=clock_timestamp() then return 'CONSENT_EXPIRED';end if;
  if c.sync_authorized_at is null or c.sync_authorized_by is distinct from c.owner_id or c.sync_policy_version is distinct from h.shared_policy_version then return 'AUTHORIZATION_REQUIRED';end if;
  return null;
end;
$$;
revoke all on function private.sync_block_code(uuid) from public,anon,authenticated,service_role;

create or replace function public.import_connection_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;result jsonb;replay boolean;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  replay:=exists(select 1 from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='import_connection_batch' and key=p_key);
  result:=private.import_connection_batch_core(actor,p_payload,p_version,p_key,p_reason);
  if result->>'ok'='true' and not replay then
    perform private.clear_missing_sources((p_payload->>'aliasId')::uuid,p_payload->'transactions');
    update private.bank_connections set sync_authorized_at=now(),sync_authorized_by=actor.id,sync_policy_version=actor.accepted_policy_version
      where id=(p_payload->>'connectionId')::uuid and household_id=actor.household_id and owner_id=actor.id and status='ACTIVE';end if;
  return result;
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Importação indisponível para este titular.');
end;
$$;
revoke all on function public.import_connection_batch(uuid,text,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.import_connection_batch(uuid,text,jsonb,integer,uuid,text) to service_role;

create function public.request_connection_sync(p_actor_user_id uuid,p_session_aal text,p_connection_id uuid,p_version integer,p_key uuid,p_from date default null,p_to date default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;c private.bank_connections;j private.sync_jobs;saved private.operation_keys;fingerprint text;result jsonb;code text;today date:=(now() at time zone 'America/Fortaleza')::date;retry integer;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is null or (p_from is null)<>(p_to is null) or p_from>p_to or p_to-p_from>366 then return private.sync_error('VALIDATION_ERROR','Revise o intervalo da consulta.');end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_connection_id,p_version,p_from,p_to)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='request_connection_sync' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');end if;
  select * into c from private.bank_connections where id=p_connection_id and household_id=actor.household_id and owner_id=actor.id and status='ACTIVE';
  if not found then return private.sync_error('FORBIDDEN','Conexão indisponível nesta sessão.');end if;
  if c.version<>p_version then return private.sync_error('VERSION_CONFLICT','A conexão mudou. Atualize a página.');end if;
  if c.manual_sync_requested_at>clock_timestamp()-interval '15 minutes' then
    retry:=greatest(1,ceil(extract(epoch from c.manual_sync_requested_at+interval '15 minutes'-clock_timestamp()))::int);
    return private.sync_error('RATE_LIMITED','Uma consulta já foi solicitada recentemente.')||jsonb_build_object('retryAfterSeconds',retry);end if;
  code:=private.sync_block_code(c.id);
  if code is not null and code<>'AUTHORIZATION_REQUIRED' then return private.sync_error(code,'A conexão exige revisão antes de buscar dados.');end if;
  update private.bank_connections set sync_authorized_at=now(),sync_authorized_by=actor.id,sync_policy_version=actor.accepted_policy_version where id=c.id;
  insert into private.sync_jobs(household_id,connection_id) values(c.household_id,c.id) on conflict(connection_id) do nothing;
  select * into j from private.sync_jobs where connection_id=c.id for update;
  update private.sync_jobs set requested_generation=requested_generation+1,
    requested_from=least(requested_from,coalesce(p_from,case when c.last_success_at is null then today-365 else today-90 end),case when state='BLOCKED' and running_generation>completed_generation then run_from end),
    requested_to=greatest(requested_to,coalesce(p_to,today),case when state='BLOCKED' and running_generation>completed_generation then run_to end),
    state=case when state='RUNNING' then state when state='RETRY' and next_attempt_at>clock_timestamp() then state else 'PENDING' end,
    running_generation=case when state='BLOCKED' then completed_generation else running_generation end,
    consecutive_failures=case when state='BLOCKED' then 0 else consecutive_failures end,
    last_error_code=case when state in('RUNNING','RETRY') then last_error_code else null end,requested_at=now(),updated_at=now(),version=case when state='RUNNING' then version else version+1 end where id=j.id returning * into j;
  update private.bank_connections set manual_sync_requested_at=now() where id=c.id;
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('jobId',j.id,'state',j.state),'version',j.version,'correlationId',gen_random_uuid());
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'request_connection_sync',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Conexão indisponível nesta sessão.');
end;
$$;
revoke all on function public.request_connection_sync(uuid,text,uuid,integer,uuid,date,date) from public,anon,authenticated;
grant execute on function public.request_connection_sync(uuid,text,uuid,integer,uuid,date,date) to service_role;

create function public.receive_pluggy_event(p_slot text,p_mode text,p_item_id text,p_event text,p_event_id text default null,p_resource_ids text[] default '{}',p_account_external_id text default null,p_fingerprint text default null,p_created_at_from timestamptz default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare c private.bank_connections;j private.sync_jobs;r private.webhook_receipts;code text;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  if coalesce(p_slot,'') not in('A','B') or coalesce(p_mode,'') not in('mock','sandbox','personal')
    or coalesce(p_event,'') not in('item/created','item/updated','item/error','item/deleted','item/login_succeeded','item/waiting_user_input','item/waiting_user_action','transactions/created','transactions/updated','transactions/deleted')
    or cardinality(p_resource_ids)>2000 or exists(select 1 from unnest(p_resource_ids) v where v is null or length(btrim(v)) not between 1 and 200)
    or (p_event_id is not null and length(btrim(p_event_id)) not between 1 and 200) or (p_account_external_id is not null and length(btrim(p_account_external_id)) not between 1 and 200)
    or (p_fingerprint is not null and p_fingerprint!~'^[a-f0-9]{64}$') then return private.sync_error('VALIDATION_ERROR','Evento inválido.');end if;
  select * into c from private.bank_connections where item_id=p_item_id and slot=p_slot and mode=p_mode;
  if not found then return private.sync_error('FORBIDDEN','Item indisponível neste espaço.');end if;
  code:=private.sync_block_code(c.id);
  select * into r from private.webhook_receipts where connection_id=c.id and event_id=p_event_id;
  if found then
    select * into j from private.sync_jobs where id=r.job_id;
    return jsonb_build_object('ok',true,'data',jsonb_build_object('jobId',j.id,'receiptId',r.id,'duplicate',true),'version',j.version,'correlationId',gen_random_uuid());end if;
  insert into private.sync_jobs(household_id,connection_id,state,last_error_code) values(c.household_id,c.id,case when code is null then 'PENDING' else 'BLOCKED' end,code) on conflict(connection_id) do nothing;
  update private.sync_jobs set requested_generation=requested_generation+1,
    state=case when code is not null and state<>'RUNNING' then 'BLOCKED' when state='COMPLETE' then 'PENDING' else state end,
    last_error_code=case when code is not null and state<>'RUNNING' then code else last_error_code end,requested_at=now(),updated_at=now()
    where connection_id=c.id returning * into j;
  insert into private.webhook_receipts(household_id,connection_id,job_id,slot,event,event_id,resource_ids,account_external_id,created_at_from,fingerprint,generation)
    values(c.household_id,c.id,j.id,p_slot,p_event,p_event_id,coalesce(p_resource_ids,'{}'),p_account_external_id,p_created_at_from,p_fingerprint,j.requested_generation) returning * into r;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('jobId',j.id,'receiptId',r.id,'duplicate',false),'version',j.version,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.receive_pluggy_event(text,text,text,text,text,text[],text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.receive_pluggy_event(text,text,text,text,text,text[],text,text,timestamptz) to service_role;

create function private.prepare_sync_pass(p_job uuid) returns void language plpgsql security invoker set search_path='' as $$
declare j private.sync_jobs;c private.bank_connections;a record;chunk record;kind text;ordinal integer:=0;created_from timestamptz;today date:=(now() at time zone 'America/Fortaleza')::date;
begin
  select * into j from private.sync_jobs where id=p_job;
  if j.running_generation>j.completed_generation then return;end if;
  select * into c from private.bank_connections where id=j.connection_id;
  update private.sync_jobs set running_generation=requested_generation,run_from=coalesce(requested_from,today-90),run_to=coalesce(requested_to,today),requested_from=null,requested_to=null where id=j.id returning * into j;
  for a in select r.id,r.version,r.external_account_id,account.type from private.external_account_refs r
    join private.accounts account on account.id=r.account_id and account.household_id=r.household_id
    where r.connection_id=c.id and r.household_id=c.household_id and r.valid_until is null and account.type in('BANK','CREDIT_CARD') and (account.ownership='JOINT' or account.owner_id=c.owner_id)
    order by r.created_at,r.id loop
    ordinal:=ordinal+1;
    insert into private.sync_job_tasks(household_id,job_id,generation,ordinal,alias_id,alias_version,kind,cursor,cursor_history)
      values(j.household_id,j.id,j.running_generation,ordinal,a.id,a.version,'WINDOW','{"after":null}',array['{"after": null}']);
    foreach kind in array array['PENDING_IDS','UPSERT_IDS','DELETE_IDS'] loop
      for chunk in
        select array_agg(value order by value) as ids from (
          select value,(row_number() over(order by value)-1)/500 as bucket from (
            select r.external_id as value from private.external_transaction_refs r join private.bank_transactions t on t.id=r.transaction_id and t.household_id=r.household_id
              where kind='PENDING_IDS' and r.account_ref_id=a.id and r.household_id=j.household_id and t.status='PENDING' and t.civil_date<j.run_from
            union
            select unnest(w.resource_ids) from private.webhook_receipts w
              where w.job_id=j.id and w.generation>j.completed_generation and w.generation<=j.running_generation
                and (w.account_external_id is null or w.account_external_id=a.external_account_id)
                and ((kind='UPSERT_IDS' and w.event in('transactions/created','transactions/updated')) or (kind='DELETE_IDS' and w.event='transactions/deleted'))
          ) values_to_fetch
        ) buckets group by bucket order by bucket loop
        ordinal:=ordinal+1;
        insert into private.sync_job_tasks(household_id,job_id,generation,ordinal,alias_id,alias_version,kind,resource_ids,cursor,cursor_history)
          values(j.household_id,j.id,j.running_generation,ordinal,a.id,a.version,kind,chunk.ids,'{"after":null}',array['{"after": null}']);
      end loop;
    end loop;
    select min(w.created_at_from) into created_from from private.webhook_receipts w where w.job_id=j.id and w.generation>j.completed_generation and w.generation<=j.running_generation
      and (w.account_external_id is null or w.account_external_id=a.external_account_id);
    if created_from is not null then
      ordinal:=ordinal+1;
      insert into private.sync_job_tasks(household_id,job_id,generation,ordinal,alias_id,alias_version,kind,created_at_from,cursor,cursor_history)
        values(j.household_id,j.id,j.running_generation,ordinal,a.id,a.version,'CREATED_SINCE',created_from,'{"after":null}',array['{"after": null}']);end if;
    if a.type='CREDIT_CARD' then
      ordinal:=ordinal+1;
      insert into private.sync_job_tasks(household_id,job_id,generation,ordinal,alias_id,alias_version,kind,cursor,cursor_history)
        values(j.household_id,j.id,j.running_generation,ordinal,a.id,a.version,'BILLS','{"page":1}',array['{"page": 1}']);end if;
  end loop;
end;
$$;
revoke all on function private.prepare_sync_pass(uuid) from public,anon,authenticated,service_role;

create function private.sync_context(p_job uuid) returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object('id',j.id,'version',j.version,'leaseToken',j.lease_token,'leaseUntil',j.lease_until,
    'connection',jsonb_build_object('id',c.id,'slot',c.slot,'mode',c.mode,'itemId',c.item_id,'connectorId',c.connector_id,'version',c.version),
    'task',jsonb_build_object('id',t.id,'aliasId',a.id,'aliasVersion',t.alias_version,'accountId',a.account_id,'externalAccountId',a.external_account_id,'type',account.type,'currency',account.currency,
      'kind',t.kind,'ids',t.resource_ids,'cursor',t.cursor,'from',case when t.kind='WINDOW' then j.run_from end,'to',case when t.kind='WINDOW' then j.run_to end,
      'createdAtFrom',to_char(t.created_at_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
  from private.sync_jobs j join private.bank_connections c on c.id=j.connection_id and c.household_id=j.household_id
    join lateral(select * from private.sync_job_tasks task where task.job_id=j.id and task.generation=j.running_generation and not task.complete order by task.ordinal limit 1) t on true
    join private.external_account_refs a on a.id=t.alias_id and a.household_id=t.household_id join private.accounts account on account.id=a.account_id and account.household_id=a.household_id
  where j.id=p_job and j.state='RUNNING';
$$;
revoke all on function private.sync_context(uuid) from public,anon,authenticated,service_role;

create function public.claim_sync_job(p_mode text,p_job_id uuid default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare candidate record;j private.sync_jobs;code text;context jsonb;count_tasks integer;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  if coalesce(p_mode,'') not in('mock','sandbox','personal') then return private.sync_error('VALIDATION_ERROR','Ambiente inválido.');end if;
  for candidate in select job.id,job.household_id from private.sync_jobs job join private.bank_connections c on c.id=job.connection_id
    where c.mode=p_mode and (p_job_id is null or job.id=p_job_id)
      and ((job.state in('PENDING','RETRY') and (job.next_attempt_at is null or job.next_attempt_at<=clock_timestamp())) or (job.state='RUNNING' and job.lease_until<=clock_timestamp()))
    order by job.requested_at,job.id limit 20 loop
    perform 1 from public.households where id=candidate.household_id for update skip locked;
    if not found then continue;end if;
    select * into j from private.sync_jobs where id=candidate.id for update skip locked;
    if not found or j.state in('COMPLETE','BLOCKED') or j.next_attempt_at>clock_timestamp() or (j.state='RUNNING' and j.lease_until>clock_timestamp()) then continue;end if;
    code:=private.sync_block_code(j.connection_id);
    if code is not null then
      update private.sync_jobs set state='BLOCKED',last_error_code=code,lease_token=null,lease_until=null,version=version+1,updated_at=now() where id=j.id;continue;end if;
    if j.state='RUNNING' then
      update private.sync_jobs set consecutive_failures=least(3,consecutive_failures+1),state=case when consecutive_failures>=2 then 'BLOCKED' else 'RETRY' end,
        last_error_code=case when consecutive_failures>=2 then 'RETRY_EXHAUSTED' else 'PROVIDER_UNAVAILABLE' end,
        next_attempt_at=clock_timestamp()+make_interval(secs=>30*(1<<least(2,consecutive_failures))),lease_token=null,lease_until=null,version=version+1,updated_at=now() where id=j.id;
      continue;
    end if;
    perform private.prepare_sync_pass(j.id);
    select count(*) into count_tasks from private.sync_job_tasks where job_id=j.id and generation=(select running_generation from private.sync_jobs where id=j.id) and not complete;
    if count_tasks=0 then update private.sync_jobs set state='BLOCKED',last_error_code='MAPPING_REQUIRED',version=version+1,updated_at=now() where id=j.id;continue;end if;
    update private.sync_jobs set state='RUNNING',lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '120 seconds',lease_started_at=clock_timestamp(),connection_version=(select version from private.bank_connections where id=j.connection_id),next_attempt_at=null,version=version+1,updated_at=now() where id=j.id returning * into j;
    update private.bank_connections set last_attempt_at=now() where id=j.connection_id;
    context:=private.sync_context(j.id);
    return jsonb_build_object('ok',true,'data',context,'version',j.version,'correlationId',gen_random_uuid());
  end loop;
  return jsonb_build_object('ok',true,'data',null,'version',1,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.claim_sync_job(text,uuid) from public,anon,authenticated;
grant execute on function public.claim_sync_job(text,uuid) to service_role;

create function public.enqueue_daily_sync(p_mode text) returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.bank_connections;code text;scheduled integer:=0;today date:=(now() at time zone 'America/Fortaleza')::date;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  if coalesce(p_mode,'') not in('mock','sandbox','personal') then return private.sync_error('VALIDATION_ERROR','Ambiente inválido.');end if;
  for c in select * from private.bank_connections where mode=p_mode and status='ACTIVE' and daily_sync_requested_on is distinct from today order by household_id,id loop
    code:=private.sync_block_code(c.id);
    if code is not null or exists(select 1 from private.bank_connections where id=c.id and daily_sync_requested_on=today)
      or exists(select 1 from private.sync_jobs where connection_id=c.id and state='BLOCKED') then continue;end if;
    insert into private.sync_jobs(household_id,connection_id) values(c.household_id,c.id) on conflict(connection_id) do nothing;
    update private.sync_jobs set requested_generation=requested_generation+1,requested_from=least(requested_from,today-90),requested_to=greatest(requested_to,today),
      state=case when state='COMPLETE' then 'PENDING' else state end,requested_at=now(),updated_at=now() where connection_id=c.id;
    update private.bank_connections set daily_sync_requested_on=today where id=c.id;scheduled:=scheduled+1;
  end loop;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('scheduled',scheduled),'version',1,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.enqueue_daily_sync(text) from public,anon,authenticated;
grant execute on function public.enqueue_daily_sync(text) to service_role;

create function public.commit_sync_batch(p_job_id uuid,p_lease_token uuid,p_version integer,p_task_id uuid,p_payload jsonb,p_next_cursor jsonb,p_done boolean,p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j private.sync_jobs;c private.bank_connections;t private.sync_job_tasks;actor public.household_members;saved private.operation_keys;
  result jsonb;fingerprint text;code text;seen text[];missing_transactions uuid[];
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  if p_key is null or p_version is null or p_done is null or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' then return private.sync_error('VALIDATION_ERROR','Lote inválido.');end if;
  select * into j from private.sync_jobs where id=p_job_id;
  if not found then return private.sync_error('FORBIDDEN','Job indisponível.');end if;
  perform 1 from public.households where id=j.household_id for update;
  select * into j from private.sync_jobs where id=p_job_id for update;
  select * into c from private.bank_connections where id=j.connection_id and household_id=j.household_id;
  select * into actor from public.household_members where household_id=c.household_id and id=c.owner_id;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_job_id,p_lease_token,p_version,p_task_id,p_payload,p_next_cursor,p_done)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=j.household_id and actor_id=actor.id and operation='commit_sync_batch' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outro lote ou checkpoint.');end if;
  if j.state<>'RUNNING' or j.lease_token is distinct from p_lease_token or p_lease_token is null or j.lease_until<=clock_timestamp() then return private.sync_error('LEASE_LOST','A execução foi encerrada. Retome o job.');end if;
  if j.version<>p_version then return private.sync_error('VERSION_CONFLICT','O checkpoint mudou. Retome o job.');end if;
  code:=private.sync_block_code(c.id);
  if code is not null then return private.sync_error(code,'A autorização da conexão precisa ser revisada.');end if;
  if c.version is distinct from j.connection_version then return private.sync_error('VERSION_CONFLICT','A conexão mudou durante a execução.');end if;
  select * into t from private.sync_job_tasks where job_id=j.id and generation=j.running_generation and not complete order by ordinal limit 1;
  if not found or t.id is distinct from p_task_id or p_payload->>'connectionId' is distinct from c.id::text or p_payload->>'aliasId' is distinct from t.alias_id::text
    or p_payload->>'aliasVersion' is distinct from t.alias_version::text then return private.sync_error('VERSION_CONFLICT','A tarefa ou correspondência mudou.');end if;
  if p_done is distinct from (p_next_cursor is null or p_next_cursor='null'::jsonb) then return private.sync_error('VALIDATION_ERROR','Checkpoint incoerente.');end if;
  if not p_done then
    if jsonb_typeof(p_next_cursor) is distinct from 'object' or (select count(*) from jsonb_object_keys(p_next_cursor))<>1 then return private.sync_error('VALIDATION_ERROR','Cursor inválido.');end if;
    if t.kind='BILLS' then
      if jsonb_typeof(p_next_cursor->'page') is distinct from 'number' or coalesce(p_next_cursor->>'page','')!~'^[1-9][0-9]{0,5}$' then return private.sync_error('VALIDATION_ERROR','Página inválida.');end if;
      if (p_next_cursor->>'page')::integer<>(t.cursor->>'page')::integer+1 or (p_next_cursor->>'page')::integer>100000 then return private.sync_error('VALIDATION_ERROR','Página fora de sequência.');end if;
    elsif jsonb_typeof(p_next_cursor->'after') is distinct from 'string' or length(p_next_cursor->>'after') not between 1 and 4096 or p_next_cursor->>'after'~'[[:cntrl:]]' then return private.sync_error('VALIDATION_ERROR','Cursor inválido.');end if;
    if p_next_cursor::text=any(t.cursor_history) then return private.sync_error('VALIDATION_ERROR','A integração repetiu um cursor já processado.');end if;
  end if;
  if t.kind='BILLS' and jsonb_array_length(coalesce(p_payload->'transactions','[]'::jsonb))>0
    or t.kind<>'BILLS' and jsonb_array_length(coalesce(p_payload->'bills','[]'::jsonb))>0 then return private.sync_error('VALIDATION_ERROR','Produto incompatível com a tarefa.');end if;
  if t.kind in('PENDING_IDS','UPSERT_IDS','DELETE_IDS') and exists(select 1 from jsonb_array_elements(p_payload->'transactions') entry where not(entry->>'externalId'=any(t.resource_ids))) then return private.sync_error('VALIDATION_ERROR','A resposta não corresponde aos identificadores solicitados.');end if;
  result:=private.import_connection_batch_core(actor,p_payload,j.connection_version,p_key,'Sincronização em lote autorizada pelo titular');
  if result->>'ok' is distinct from 'true' then return result;end if;
  perform private.clear_missing_sources(t.alias_id,p_payload->'transactions');
  seen:='{}';
  if t.kind='DELETE_IDS' then select coalesce(array_agg(distinct value order by value),'{}') into seen from unnest(t.seen_ids||array(select entry->>'externalId' from jsonb_array_elements(p_payload->'transactions') entry)) value;end if;
  if p_done and t.kind='DELETE_IDS' then
    with marked as (
      update private.external_transaction_refs r set source_missing_at=now()
        where r.account_ref_id=t.alias_id and r.household_id=j.household_id and r.external_id=any(t.resource_ids) and not(r.external_id=any(seen))
          and r.source_missing_at is null returning r.transaction_id
    ) select array_agg(distinct transaction_id) into missing_transactions from marked;
    update private.bank_transactions set version=version+1,updated_at=now() where household_id=j.household_id and id=any(missing_transactions);
  end if;
  if j.lease_until<=clock_timestamp() then raise exception 'Lease encerrado durante gravação' using errcode='PT001';end if;
  update private.sync_job_tasks set complete=p_done,cursor=case when p_done then cursor else p_next_cursor end,
    cursor_history=case when p_done then cursor_history else array_append(cursor_history,p_next_cursor::text) end,seen_ids=seen where id=t.id;
  if not exists(select 1 from private.sync_job_tasks where job_id=j.id and generation=j.running_generation and not complete) then
    update private.sync_jobs set completed_generation=running_generation,state=case when requested_generation>running_generation then 'PENDING' else 'COMPLETE' end,
      lease_token=null,lease_until=null,consecutive_failures=0,next_attempt_at=null,last_error_code=null,last_progress_at=now(),last_completed_at=now(),version=version+1,updated_at=now() where id=j.id returning * into j;
    update private.bank_connections set last_success_at=now() where id=c.id;
  else
    update private.sync_jobs set lease_until=clock_timestamp()+interval '120 seconds',consecutive_failures=0,last_error_code=null,last_progress_at=now(),version=version+1,updated_at=now() where id=j.id returning * into j;
  end if;
  result:=jsonb_build_object('ok',true,'data',private.sync_context(j.id),'version',j.version,'correlationId',gen_random_uuid());
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(j.household_id,actor.id,'commit_sync_batch',p_key,fingerprint,result);
  return result;
exception when sqlstate 'PT001' then return private.sync_error('LEASE_LOST','A execução terminou antes de concluir o lote.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Lote ou checkpoint inválido.');
end;
$$;
revoke all on function public.commit_sync_batch(uuid,uuid,integer,uuid,jsonb,jsonb,boolean,uuid) from public,anon,authenticated;
grant execute on function public.commit_sync_batch(uuid,uuid,integer,uuid,jsonb,jsonb,boolean,uuid) to service_role;

create function public.release_sync_job(p_job_id uuid,p_lease_token uuid,p_version integer,p_error_code text default null,p_retry_after_seconds integer default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j private.sync_jobs;code text;permanent boolean;failures integer;delay integer;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  select * into j from private.sync_jobs where id=p_job_id;
  if not found then return private.sync_error('FORBIDDEN','Job indisponível.');end if;
  perform 1 from public.households where id=j.household_id for update;
  select * into j from private.sync_jobs where id=p_job_id for update;
  if j.state<>'RUNNING' or j.lease_token is distinct from p_lease_token or p_lease_token is null or j.lease_until<=clock_timestamp() then return private.sync_error('LEASE_LOST','A execução já foi encerrada.');end if;
  if p_version is distinct from j.version then return private.sync_error('VERSION_CONFLICT','O checkpoint mudou.');end if;
  if p_retry_after_seconds<0 or (p_error_code is not null and p_error_code not in('PROVIDER_UNAVAILABLE','RATE_LIMITED','CREDENTIALS_REQUIRED','CONSENT_EXPIRED','FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VALIDATION_ERROR','VERSION_CONFLICT')) then return private.sync_error('VALIDATION_ERROR','Erro de execução inválido.');end if;
  code:=coalesce(private.sync_block_code(j.connection_id),p_error_code);
  if code is null then
    update private.sync_jobs set state='PENDING',lease_token=null,lease_until=null,next_attempt_at=null,last_error_code=null,version=version+1,updated_at=now() where id=j.id returning * into j;
  else
    failures:=least(3,j.consecutive_failures+1);permanent:=code in('CREDENTIALS_REQUIRED','CONSENT_EXPIRED','FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED');
    delay:=greatest(30*(1<<least(2,j.consecutive_failures)),coalesce(p_retry_after_seconds,0));
    update private.sync_jobs set state=case when permanent or failures>=3 then 'BLOCKED' else 'RETRY' end,lease_token=null,lease_until=null,
      consecutive_failures=failures,next_attempt_at=case when permanent then null else clock_timestamp()+make_interval(secs=>delay) end,
      last_error_code=case when not permanent and failures>=3 then 'RETRY_EXHAUSTED' else code end,version=version+1,updated_at=now() where id=j.id returning * into j;
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('id',j.id,'state',j.state),'version',j.version,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.release_sync_job(uuid,uuid,integer,text,integer) from public,anon,authenticated;
grant execute on function public.release_sync_job(uuid,uuid,integer,text,integer) to service_role;

create function public.resume_sync_job(p_actor_user_id uuid,p_session_aal text,p_job_id uuid,p_version integer,p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;j private.sync_jobs;saved private.operation_keys;fingerprint text;result jsonb;code text;retry integer;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is null then return private.sync_error('VALIDATION_ERROR','Revise o job.');end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_job_id,p_version)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='resume_sync_job' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');end if;
  select * into j from private.sync_jobs where id=p_job_id and household_id=actor.household_id for update;
  if not found then return private.sync_error('FORBIDDEN','Job indisponível nesta sessão.');end if;
  if j.version<>p_version then return private.sync_error('VERSION_CONFLICT','O job mudou. Atualize a página.');end if;
  code:=private.sync_block_code(j.connection_id);
  if code is not null then return private.sync_error(code,'A autorização precisa ser revisada pelo titular.');end if;
  if j.next_attempt_at>clock_timestamp() then
    retry:=greatest(1,ceil(extract(epoch from j.next_attempt_at-clock_timestamp()))::integer);
    return private.sync_error('RATE_LIMITED','A próxima tentativa ainda não foi liberada.')||jsonb_build_object('retryAfterSeconds',retry);end if;
  if j.state not in('RUNNING','COMPLETE') then
    update private.sync_jobs set state='PENDING',consecutive_failures=0,last_error_code=null,next_attempt_at=null,
      requested_from=least(requested_from,case when last_error_code in('FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VERSION_CONFLICT') then run_from end),
      requested_to=greatest(requested_to,case when last_error_code in('FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VERSION_CONFLICT') then run_to end),
      requested_generation=case when last_error_code in('FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VERSION_CONFLICT') then requested_generation+1 else requested_generation end,
      running_generation=case when last_error_code in('FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VERSION_CONFLICT') then completed_generation else running_generation end,
      version=version+1,updated_at=now() where id=j.id returning * into j;
  end if;
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('jobId',j.id,'state',j.state),'version',j.version,'correlationId',gen_random_uuid());
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'resume_sync_job',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Job indisponível nesta sessão.');
end;
$$;
revoke all on function public.resume_sync_job(uuid,text,uuid,integer,uuid) from public,anon,authenticated;
grant execute on function public.resume_sync_job(uuid,text,uuid,integer,uuid) to service_role;
