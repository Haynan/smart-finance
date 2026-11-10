alter table private.bank_connections
  add column last_error_code text check(last_error_code in('PROVIDER_UNAVAILABLE','RATE_LIMITED','QUOTA_BLOCKED','CREDENTIALS_REQUIRED','CONSENT_EXPIRED','FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VALIDATION_ERROR','VERSION_CONFLICT','PROVIDER_REJECTED','RETRY_EXHAUSTED')),
  add column failure_kind text check(failure_kind in('BLOCKED','TRANSIENT'));
create or replace view public.bank_connections_read with(security_invoker=true) as
  select id,household_id,owner_id,slot,mode,item_id,connector_id,connector_name,is_sandbox,provider_status,status,consent_expires_at,
    verified_at,last_attempt_at,last_success_at,version,created_at,updated_at,last_error_code,failure_kind from private.bank_connections;

create function private.connection_failure_kind(p_code text) returns text language sql immutable security invoker set search_path='' as $$
  select case when p_code is null then null when p_code in('CREDENTIALS_REQUIRED','CONSENT_EXPIRED','FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','PROVIDER_REJECTED','RETRY_EXHAUSTED') then 'BLOCKED' else 'TRANSIENT' end;
$$;
revoke all on function private.connection_failure_kind(text) from public,anon,authenticated,service_role;

create function private.connection_proof_code(c private.bank_connections,p jsonb) returns text language plpgsql security invoker set search_path='' as $$
begin
  if p is null or jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p->'isSandbox') is distinct from 'boolean'
    or jsonb_typeof(p->'connectorId') is distinct from 'number' or jsonb_typeof(p->'accountsUpdated') is distinct from 'boolean'
    or not(p?'consentExpiresAt') or (p->>'consentExpiresAt' is not null and jsonb_typeof(p->'consentExpiresAt') is distinct from 'string')
    or not(p?'executionStatus') or (p->>'executionStatus' is not null and (jsonb_typeof(p->'executionStatus') is distinct from 'string' or length(p->>'executionStatus') not between 1 and 80))
    or coalesce(p->>'status','') not in('UPDATED','UPDATING','WAITING_USER_INPUT','LOGIN_ERROR','OUTDATED') then return 'VALIDATION_ERROR';end if;
  if p->>'connectionId' is distinct from c.id::text or p->>'slot' is distinct from c.slot or p->>'mode' is distinct from c.mode
    or p->>'itemId' is distinct from c.item_id or p->>'connectorId' is distinct from c.connector_id::text
    or (p->>'isSandbox')::boolean is distinct from c.is_sandbox then return 'FORBIDDEN';end if;
  if (p->>'consentExpiresAt')::timestamptz<=clock_timestamp() then return 'CONSENT_EXPIRED';end if;
  if p->>'executionStatus' in('USER_AUTHORIZATION_REVOKED','USER_AUTHORIZATION_NOT_GRANTED') or p->>'status' in('LOGIN_ERROR','WAITING_USER_INPUT') then return 'AUTHORIZATION_REQUIRED';end if;
  if p->>'status'<>'UPDATED' or not(p->>'accountsUpdated')::boolean or coalesce(p->>'executionStatus','') not in('SUCCESS','PARTIAL_SUCCESS') then return 'PROVIDER_UNAVAILABLE';end if;
  return null;
exception when data_exception then return 'VALIDATION_ERROR';
end;
$$;
revoke all on function private.connection_proof_code(private.bank_connections,jsonb) from public,anon,authenticated,service_role;

create function public.pause_bank_connection(p_actor_user_id uuid,p_session_aal text,p_connection_id uuid,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;c private.bank_connections;saved private.operation_keys;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then return private.sync_error('VALIDATION_ERROR','Revise a pausa da conexão.');end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_connection_id,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='pause_bank_connection' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');end if;
  select * into c from private.bank_connections where id=p_connection_id and household_id=actor.household_id and owner_id=actor.id and status='ACTIVE' for update;
  if not found then return private.sync_error('FORBIDDEN','Conexão indisponível para pausa.');end if;
  if c.version<>p_version then return private.sync_error('VERSION_CONFLICT','A conexão mudou. Atualize a página.');end if;
  update private.bank_connections set status='PAUSED',sync_authorized_at=null,sync_authorized_by=null,sync_policy_version=null,
    last_error_code=null,failure_kind=null,version=version+1,updated_at=now() where id=c.id;
  update private.sync_jobs set state='BLOCKED',last_error_code='AUTHORIZATION_REQUIRED',lease_token=null,lease_until=null,version=version+1,updated_at=now() where connection_id=c.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'connection.pause',c.id,jsonb_build_object('before',jsonb_build_object('status',c.status),'after',jsonb_build_object('status','PAUSED')),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',c.id,'status','PAUSED','blockedCode',null),'version',c.version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'pause_bank_connection',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Conexão indisponível nesta sessão.');
end;
$$;
revoke all on function public.pause_bank_connection(uuid,text,uuid,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.pause_bank_connection(uuid,text,uuid,integer,uuid,text) to service_role;

create function public.read_cached_connection_refresh(p_actor_user_id uuid,p_session_aal text,p_connection_id uuid,p_version integer,p_key uuid,p_reason text,p_resume boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;fingerprint text;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_connection_id is null or p_key is null or p_version is null or p_version<1 or p_resume is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then return private.sync_error('VALIDATION_ERROR','Revise a autorização da conexão.');end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_connection_id,p_version,p_reason,p_resume)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='refresh_bank_connection' and key=p_key;
  if not found then return null;end if;
  if saved.payload_hash=fingerprint then return saved.result;end if;
  return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Conexão indisponível nesta sessão.');
end;
$$;
revoke all on function public.read_cached_connection_refresh(uuid,text,uuid,integer,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.read_cached_connection_refresh(uuid,text,uuid,integer,uuid,text,boolean) to service_role;

create function public.refresh_bank_connection(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_version integer,p_key uuid,p_reason text,p_resume boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;c private.bank_connections;saved private.operation_keys;fingerprint text;result jsonb;code text;correlation uuid:=gen_random_uuid();observed_error boolean;new_status text;failure text;retry integer;resume_applied boolean;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is null or p_version<1 or p_resume is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_payload) is distinct from 'object' or p_payload->>'connectionId' is null then return private.sync_error('VALIDATION_ERROR','Revise a autorização da conexão.');end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array((p_payload->>'connectionId')::uuid,p_version,p_reason,p_resume)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='refresh_bank_connection' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');end if;
  select * into c from private.bank_connections where id=(p_payload->>'connectionId')::uuid and household_id=actor.household_id and owner_id=actor.id and status<>'ARCHIVED' for update;
  if not found then return private.sync_error('FORBIDDEN','Conexão indisponível para revisão.');end if;
  if c.version<>p_version then return private.sync_error('VERSION_CONFLICT','A conexão mudou. Atualize a página.');end if;
  if c.mode='personal' and (select pluggy_family_status from public.households where id=actor.household_id)<>'APPROVED'
    and exists(select 1 from private.bank_connections where household_id=actor.household_id and mode='personal' and owner_id<>actor.id) then return private.sync_error('FORBIDDEN','Uso familiar ainda não autorizado.');end if;
  observed_error:=p_payload?'errorCode';
  if observed_error then
    code:=p_payload->>'errorCode';
    if coalesce(code,'') not in('PROVIDER_UNAVAILABLE','RATE_LIMITED','QUOTA_BLOCKED','CREDENTIALS_REQUIRED','AUTHORIZATION_REQUIRED','PROVIDER_REJECTED','CONSENT_EXPIRED') then return private.sync_error('VALIDATION_ERROR','Observação inválida.');end if;
    if p_payload?'retryAfterSeconds' and (jsonb_typeof(p_payload->'retryAfterSeconds') is distinct from 'number' or p_payload->>'retryAfterSeconds'!~'^[0-9]{1,10}$') then return private.sync_error('VALIDATION_ERROR','Prazo inválido.');end if;
    retry:=(p_payload->>'retryAfterSeconds')::integer;
  else
    code:=private.connection_proof_code(c,p_payload);
    if code in('VALIDATION_ERROR','FORBIDDEN') then return private.sync_error(code,'Prova da conexão incompatível.');end if;
  end if;
  resume_applied:=p_resume and code is null;
  failure:=case when code='QUOTA_BLOCKED' and retry is null then 'BLOCKED' else private.connection_failure_kind(code) end;
  new_status:=case when resume_applied then 'ACTIVE' else c.status end;
  update private.bank_connections set status=new_status,
    provider_status=case when observed_error then provider_status else p_payload->>'status' end,
    consent_expires_at=case when observed_error then consent_expires_at else (p_payload->>'consentExpiresAt')::timestamptz end,
    verified_at=case when observed_error then verified_at else now() end,last_attempt_at=now(),last_error_code=code,failure_kind=failure,
    sync_authorized_at=case when resume_applied then now() else sync_authorized_at end,
    sync_authorized_by=case when resume_applied then actor.id else sync_authorized_by end,
    sync_policy_version=case when resume_applied then actor.accepted_policy_version else sync_policy_version end,version=version+1,updated_at=now() where id=c.id;
  update private.sync_jobs set
    state=case when new_status='PAUSED' or failure='BLOCKED' then 'BLOCKED' when requested_generation<=completed_generation then 'COMPLETE' when code is not null or next_attempt_at>clock_timestamp() then 'RETRY' else 'PENDING' end,
    last_error_code=case when new_status='PAUSED' then 'AUTHORIZATION_REQUIRED' when next_attempt_at>clock_timestamp() and code is null then last_error_code else code end,
    next_attempt_at=case when new_status='PAUSED' then next_attempt_at when failure='BLOCKED' then null when failure='TRANSIENT' then greatest(next_attempt_at,clock_timestamp()+make_interval(secs=>greatest(30,coalesce(retry,0)))) else next_attempt_at end,
    lease_token=null,lease_until=null,consecutive_failures=case when resume_applied then 0 else consecutive_failures end,version=version+1,updated_at=now() where connection_id=c.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    select actor.household_id,actor.id,case when resume_applied then 'connection.resume' else 'connection.verify' end,c.id,
      jsonb_build_object('before',jsonb_build_object('status',c.status,'providerStatus',c.provider_status,'consentExpiresAt',c.consent_expires_at,'lastErrorCode',c.last_error_code,'failureKind',c.failure_kind),
        'after',jsonb_build_object('status',status,'providerStatus',provider_status,'consentExpiresAt',consent_expires_at,'lastErrorCode',last_error_code,'failureKind',failure_kind)),btrim(p_reason),correlation
    from private.bank_connections where id=c.id;
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',c.id,'status',new_status,'blockedCode',code),'version',c.version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'refresh_bank_connection',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Conexão indisponível nesta sessão.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise a prova da conexão.');
end;
$$;
revoke all on function public.refresh_bank_connection(uuid,text,jsonb,integer,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.refresh_bank_connection(uuid,text,jsonb,integer,uuid,text,boolean) to service_role;

create function public.observe_sync_connection(p_job_id uuid,p_lease_token uuid,p_version integer,p_proof jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j private.sync_jobs;c private.bank_connections;code text;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  select * into j from private.sync_jobs where id=p_job_id;
  if not found then return private.sync_error('FORBIDDEN','Job indisponível.');end if;
  perform 1 from public.households where id=j.household_id for update;
  select * into j from private.sync_jobs where id=p_job_id for update;
  if j.state<>'RUNNING' or j.lease_token is distinct from p_lease_token or p_lease_token is null or j.lease_until<=clock_timestamp() then return private.sync_error('LEASE_LOST','A execução já foi encerrada.');end if;
  if j.version is distinct from p_version then return private.sync_error('VERSION_CONFLICT','O checkpoint mudou.');end if;
  select * into c from private.bank_connections where id=j.connection_id;
  if c.status<>'ACTIVE' or c.version is distinct from j.connection_version then return private.sync_error('VERSION_CONFLICT','A conexão mudou.');end if;
  code:=private.sync_block_code(c.id);
  if code is not null then return private.sync_error(code,'A autorização precisa ser revisada.');end if;
  code:=private.connection_proof_code(c,p_proof);
  if code in('VALIDATION_ERROR','FORBIDDEN') then return private.sync_error(code,'Prova da conexão incompatível.');end if;
  update private.bank_connections set provider_status=p_proof->>'status',consent_expires_at=(p_proof->>'consentExpiresAt')::timestamptz,
    verified_at=now(),last_attempt_at=now(),last_error_code=code,failure_kind=private.connection_failure_kind(code),version=version+1,updated_at=now() where id=c.id returning * into c;
  update private.sync_jobs set connection_version=c.version,version=version+1,updated_at=now() where id=j.id returning * into j;
  return jsonb_build_object('ok',true,'data',private.sync_context(j.id),'version',j.version,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.observe_sync_connection(uuid,uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.observe_sync_connection(uuid,uuid,integer,jsonb) to service_role;

create table private.pluggy_call_budgets (
  mode text not null check(mode in('sandbox','personal')),slot text not null check(slot in('A','B')),
  window_date date not null,calls_used integer not null default 0 check(calls_used>=0),cooldown_until timestamptz,
  primary key(mode,slot)
);
alter table private.pluggy_call_budgets enable row level security;
revoke all on private.pluggy_call_budgets from public,anon,authenticated,service_role;

create function public.reserve_pluggy_call(p_mode text,p_slot text,p_daily_limit integer,p_job_id uuid default null,p_lease_token uuid default null,p_version integer default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare budget private.pluggy_call_budgets;j private.sync_jobs;c private.bank_connections;code text;today date:=(clock_timestamp() at time zone 'UTC')::date;retry integer;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  if coalesce(p_mode,'') not in('mock','sandbox','personal') or coalesce(p_slot,'') not in('A','B')
    or num_nonnulls(p_job_id,p_lease_token,p_version) not in(0,3) then return private.sync_error('VALIDATION_ERROR','Reserva inválida.');end if;
  if p_job_id is not null then
    select * into j from private.sync_jobs where id=p_job_id;
    if not found then return private.sync_error('FORBIDDEN','Job indisponível.');end if;
    perform 1 from public.households where id=j.household_id for update;
    select * into j from private.sync_jobs where id=p_job_id for update;
    if j.state<>'RUNNING' or j.lease_token is distinct from p_lease_token or j.lease_until<=clock_timestamp() then return private.sync_error('LEASE_LOST','A execução já foi encerrada.');end if;
    if j.version<>p_version then return private.sync_error('VERSION_CONFLICT','O checkpoint mudou.');end if;
    select * into c from private.bank_connections where id=j.connection_id;
    if c.mode<>p_mode or c.slot<>p_slot or c.version is distinct from j.connection_version then return private.sync_error('FORBIDDEN','Capacidade incompatível com a conexão.');end if;
    code:=private.sync_block_code(c.id);
    if code is not null then return private.sync_error(code,'A autorização precisa ser revisada.');end if;
  end if;
  if p_mode='mock' then return jsonb_build_object('ok',true,'data',jsonb_build_object('used',0,'limit',coalesce(p_daily_limit,0),'remaining',coalesce(p_daily_limit,0)),'version',1,'correlationId',gen_random_uuid());end if;
  if p_daily_limit is null or p_daily_limit<=0 then return private.sync_error('QUOTA_BLOCKED','Configure o limite diário antes de usar a integração.');end if;
  insert into private.pluggy_call_budgets(mode,slot,window_date) values(p_mode,p_slot,today) on conflict(mode,slot) do nothing;
  select * into budget from private.pluggy_call_budgets where mode=p_mode and slot=p_slot for update;
  if budget.cooldown_until>clock_timestamp() then
    retry:=greatest(1,ceil(extract(epoch from budget.cooldown_until-clock_timestamp()))::integer);
    return private.sync_error('RATE_LIMITED','Aguarde a liberação de novas chamadas.')||jsonb_build_object('retryAfterSeconds',retry);end if;
  if budget.window_date<>today then
    update private.pluggy_call_budgets set window_date=today,calls_used=0 where mode=p_mode and slot=p_slot returning * into budget;end if;
  if budget.calls_used>=p_daily_limit then
    retry:=greatest(1,ceil(extract(epoch from ((today+1)::timestamp at time zone 'UTC')-clock_timestamp()))::integer);
    return private.sync_error('QUOTA_BLOCKED','O limite diário configurado foi atingido.')||jsonb_build_object('retryAfterSeconds',retry);end if;
  update private.pluggy_call_budgets set calls_used=calls_used+1 where mode=p_mode and slot=p_slot returning * into budget;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('used',budget.calls_used,'limit',p_daily_limit,'remaining',p_daily_limit-budget.calls_used),'version',1,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.reserve_pluggy_call(text,text,integer,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.reserve_pluggy_call(text,text,integer,uuid,uuid,integer) to service_role;

create function public.defer_pluggy_calls(p_mode text,p_slot text,p_retry_after_seconds integer) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  if coalesce(p_mode,'') not in('mock','sandbox','personal') or coalesce(p_slot,'') not in('A','B') or p_retry_after_seconds is null or p_retry_after_seconds<0 then return private.sync_error('VALIDATION_ERROR','Cooldown inválido.');end if;
  if p_mode<>'mock' then
    insert into private.pluggy_call_budgets(mode,slot,window_date,cooldown_until) values(p_mode,p_slot,(clock_timestamp() at time zone 'UTC')::date,clock_timestamp()+make_interval(secs=>p_retry_after_seconds))
      on conflict(mode,slot) do update set cooldown_until=greatest(private.pluggy_call_budgets.cooldown_until,excluded.cooldown_until);end if;
  return jsonb_build_object('ok',true,'data',null,'version',1,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.defer_pluggy_calls(text,text,integer) from public,anon,authenticated;
grant execute on function public.defer_pluggy_calls(text,text,integer) to service_role;

create or replace function public.release_sync_job(p_job_id uuid,p_lease_token uuid,p_version integer,p_error_code text default null,p_retry_after_seconds integer default null) returns jsonb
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
  if p_retry_after_seconds<0 or (p_error_code is not null and p_error_code not in('PROVIDER_UNAVAILABLE','RATE_LIMITED','QUOTA_BLOCKED','CREDENTIALS_REQUIRED','CONSENT_EXPIRED','FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VALIDATION_ERROR','VERSION_CONFLICT','PROVIDER_REJECTED')) then return private.sync_error('VALIDATION_ERROR','Erro de execução inválido.');end if;
  code:=coalesce(private.sync_block_code(j.connection_id),p_error_code);
  if code is null then
    update private.sync_jobs set state='PENDING',lease_token=null,lease_until=null,next_attempt_at=null,last_error_code=null,version=version+1,updated_at=now() where id=j.id returning * into j;
  else
    failures:=case when code='QUOTA_BLOCKED' then j.consecutive_failures else least(3,j.consecutive_failures+1) end;
    permanent:=private.connection_failure_kind(code)='BLOCKED' or (code='QUOTA_BLOCKED' and p_retry_after_seconds is null);
    delay:=greatest(30*(1<<least(2,j.consecutive_failures)),coalesce(p_retry_after_seconds,0));
    update private.sync_jobs set state=case when permanent or (failures>=3 and code<>'QUOTA_BLOCKED') then 'BLOCKED' else 'RETRY' end,lease_token=null,lease_until=null,
      consecutive_failures=failures,next_attempt_at=case when permanent then null else clock_timestamp()+make_interval(secs=>delay) end,
      last_error_code=case when not permanent and failures>=3 and code<>'QUOTA_BLOCKED' then 'RETRY_EXHAUSTED' else code end,version=version+1,updated_at=now() where id=j.id returning * into j;
    -- O guard de identidade recusa qualquer UPDATE se o titular foi desativado; o job ainda precisa ser bloqueado.
    update private.bank_connections c set last_attempt_at=now(),last_error_code=j.last_error_code,
      failure_kind=case when permanent then 'BLOCKED' else private.connection_failure_kind(j.last_error_code) end,updated_at=now()
      where c.id=j.connection_id and exists(select 1 from public.household_members m where m.id=c.owner_id and m.household_id=c.household_id and m.active);
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('id',j.id,'state',j.state),'version',j.version,'correlationId',gen_random_uuid());
end;
$$;
revoke all on function public.release_sync_job(uuid,uuid,integer,text,integer) from public,anon,authenticated;
grant execute on function public.release_sync_job(uuid,uuid,integer,text,integer) to service_role;

create or replace function private.sync_block_code(p_connection uuid) returns text language plpgsql security invoker set search_path='' as $$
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
  if c.last_error_code in('CREDENTIALS_REQUIRED','AUTHORIZATION_REQUIRED','PROVIDER_REJECTED') or (c.last_error_code='QUOTA_BLOCKED' and c.failure_kind='BLOCKED') then return c.last_error_code;end if;
  if c.sync_authorized_at is null or c.sync_authorized_by is distinct from c.owner_id or c.sync_policy_version is distinct from h.shared_policy_version then return 'AUTHORIZATION_REQUIRED';end if;
  return null;
end;
$$;
revoke all on function private.sync_block_code(uuid) from public,anon,authenticated,service_role;


create or replace function public.request_connection_sync(p_actor_user_id uuid,p_session_aal text,p_connection_id uuid,p_version integer,p_key uuid,p_from date default null,p_to date default null) returns jsonb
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
  if code is not null and (code<>'AUTHORIZATION_REQUIRED' or c.last_error_code='AUTHORIZATION_REQUIRED') then return private.sync_error(code,'A conexão exige revisão antes de buscar dados.');end if;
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
