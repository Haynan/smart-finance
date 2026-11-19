create table private.operational_plan_checks (
  id uuid not null default gen_random_uuid() unique,
  household_id uuid not null references public.households(id),
  platform text not null check(platform in('VERCEL','SUPABASE','PLUGGY','GITHUB')),
  confirmed_at timestamptz,
  version integer not null check(version>0),
  primary key(household_id,platform)
);
create table private.daily_operation_state (
  singleton boolean primary key default true check(singleton),
  run_id uuid not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  success boolean,
  last_success_at timestamptz,
  check((finished_at is null)=(success is null)),
  check(finished_at is null or started_at<=finished_at)
);
alter table private.operational_plan_checks enable row level security;
alter table private.daily_operation_state enable row level security;
revoke all on private.operational_plan_checks,private.daily_operation_state from public,anon,authenticated,service_role;

create function private.operational_owner() returns public.household_members
language plpgsql stable security invoker set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.duplicate_actor();
  if actor.role is distinct from 'owner' then
    raise exception 'Painel disponível apenas ao proprietário.' using errcode='42501';end if;
  return actor;
end;$$;

create function private.operational_error_code(p_code text) returns text
language sql immutable security invoker set search_path='' as $$
  select case when p_code in('PROVIDER_UNAVAILABLE','RATE_LIMITED','QUOTA_BLOCKED','CREDENTIALS_REQUIRED','CONSENT_EXPIRED',
    'FORBIDDEN','MAPPING_REQUIRED','AUTHORIZATION_REQUIRED','VALIDATION_ERROR','VERSION_CONFLICT','PROVIDER_REJECTED','RETRY_EXHAUSTED')
    then p_code end;
$$;

create function private.operational_evidence_usage(p_household uuid)
returns table(reserved bigint,stored bigint) language sql stable security invoker set search_path='' as $$
  select coalesce(sum(case when e.sha256 is null then 5242880 else e.size_bytes end),0),
    coalesce(sum(e.size_bytes) filter(where e.sha256 is not null),0)
  from private.financial_evidence e where e.household_id=p_household and e.state<>'DELETED';
$$;

create function private.operational_import_usage(p_household uuid,p_at timestamptz)
returns bigint language sql stable security invoker set search_path='' as $$
  with b as (select date_trunc('month',p_at at time zone 'America/Fortaleza') as month)
  select coalesce(sum(i.total_rows),0) from private.import_batches i cross join b
  where i.household_id=p_household and i.created_at>=(b.month at time zone 'America/Fortaleza')
    and i.created_at<((b.month+interval '1 month') at time zone 'America/Fortaleza');
$$;

create function public.read_operational_status(p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members; jobs jsonb; connections jsonb; plans jsonb; cron jsonb; database_bytes text;
  attachment record; run private.daily_operation_state; reference_at timestamptz:=statement_timestamp();
begin
  actor:=private.operational_owner();
  if p_page is null or p_page not between 1 and 100000 then
    return private.sync_error('VALIDATION_ERROR','Informe uma página válida.');end if;
  with available as materialized (
    select j.id,j.connection_id,c.slot,j.state,j.updated_at,j.next_attempt_at,j.last_progress_at,j.last_completed_at,j.last_error_code
    from private.sync_jobs j join private.bank_connections c on c.household_id=j.household_id and c.id=j.connection_id
    where j.household_id=actor.household_id
  ), totals as (
    select count(*) total,jsonb_build_object('PENDING',count(*) filter(where j.state='PENDING'),
      'RUNNING',count(*) filter(where j.state='RUNNING'),'RETRY',count(*) filter(where j.state='RETRY'),
      'BLOCKED',count(*) filter(where j.state='BLOCKED'),'COMPLETE',count(*) filter(where j.state='COMPLETE')) counts
    from available j
  ), page as (
    select * from available j order by j.updated_at desc,j.id limit 20 offset (p_page-1)*20
  )
  select jsonb_build_object('page',p_page,'total',t.total,'counts',t.counts,'rows',coalesce((
    select jsonb_agg(jsonb_build_object('id',j.id,'connectionId',j.connection_id,'slot',j.slot,'state',j.state,
      'updatedAt',j.updated_at,'nextAttemptAt',j.next_attempt_at,'lastProgressAt',j.last_progress_at,
      'lastCompletedAt',j.last_completed_at,'errorCode',private.operational_error_code(j.last_error_code))
      order by j.updated_at desc,j.id) from page j),'[]'))
  into jobs from totals t;

  with active as materialized (
    select c.id,c.slot,c.mode,c.status,c.provider_status,c.consent_expires_at,c.last_success_at,c.last_error_code
    from private.bank_connections c where c.household_id=actor.household_id and c.status in('ACTIVE','PAUSED')
  ), page as (
    select * from active c order by (c.status='ACTIVE') desc,c.slot,c.id limit 20
  )
  select jsonb_build_object('total',(select count(*) from active),'rows',coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'slot',c.slot,'mode',c.mode,'status',c.status,
    'providerStatus',case when c.provider_status in('UPDATED','UPDATING','WAITING_USER_INPUT','LOGIN_ERROR','OUTDATED') then c.provider_status end,
    'consentExpiresAt',c.consent_expires_at,'lastSuccessAt',c.last_success_at,'errorCode',private.operational_error_code(c.last_error_code))
    order by (c.status='ACTIVE') desc,c.slot,c.id),'[]')) into connections from page c;

  select jsonb_agg(jsonb_build_object('platform',p.platform,'confirmed',c.confirmed_at is not null,
    'confirmedAt',c.confirmed_at,'version',coalesce(c.version,0)) order by p.ordinal)
  into plans from (values('VERCEL',1),('SUPABASE',2),('PLUGGY',3),('GITHUB',4)) p(platform,ordinal)
  left join private.operational_plan_checks c on c.household_id=actor.household_id and c.platform=p.platform;
  if (select count(*) from (select 1 from public.households limit 2) h)=1 then
    begin
      database_bytes:=pg_database_size(current_database())::text;
    exception when insufficient_privilege then database_bytes:=null;
    end;
  end if;
  select * into attachment from private.operational_evidence_usage(actor.household_id);
  select * into run from private.daily_operation_state where singleton;
  cron:=jsonb_build_object('state',case when run.run_id is null then 'NEVER'
    when run.finished_at is null then case when run.started_at>reference_at-interval '10 minutes' then 'RUNNING' else 'INTERRUPTED' end
    when not run.success then 'PARTIAL' when run.last_success_at<reference_at-interval '26 hours' then 'OVERDUE' else 'SUCCEEDED' end,
    'startedAt',run.started_at,'finishedAt',run.finished_at,'lastSuccessAt',run.last_success_at);
  return jsonb_build_object('ok',true,'data',jsonb_build_object('jobs',jobs,'connections',connections,
    'plans',plans,'cron',cron,'usage',jsonb_build_object('databaseBytes',database_bytes,'attachmentBytes',attachment.reserved,
      'attachmentStoredBytes',attachment.stored,'attachmentLimitBytes',943718400,
      'importRows',private.operational_import_usage(actor.household_id,reference_at),'importLimitRows',50000)),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Painel disponível apenas ao proprietário.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.confirm_operational_plan(p_platform text,p_confirmed boolean,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members; current_plan private.operational_plan_checks; saved private.operation_keys;
  reason text:=private.duplicate_reason(p_reason); fingerprint text; receipt jsonb; correlation uuid:=gen_random_uuid();
  old_version integer; old_confirmed_at timestamptz;
begin
  actor:=private.operational_owner();
  if p_platform is null or p_platform not in('VERCEL','SUPABASE','PLUGGY','GITHUB') or p_confirmed is null
    or p_version is null or p_version<0 or p_key is null or reason is null or length(reason) not between 3 and 500
    or private.rule_control_text(reason) then
    return private.sync_error('VALIDATION_ERROR','Informe plataforma, versão e motivo da conferência.');end if;
  perform 1 from public.households h where h.id=actor.household_id for update;
  actor:=private.operational_owner();
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_platform,p_confirmed,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='confirm_operational_plan' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  select * into current_plan from private.operational_plan_checks c where c.household_id=actor.household_id and c.platform=p_platform;
  old_version:=coalesce(current_plan.version,0);old_confirmed_at:=current_plan.confirmed_at;
  if p_version<>old_version then return private.sync_error('VERSION_CONFLICT','A conferência mudou. Recarregue o painel.');end if;
  insert into private.operational_plan_checks as c(household_id,platform,confirmed_at,version)
  values(actor.household_id,p_platform,case when p_confirmed then clock_timestamp() end,p_version+1)
  on conflict(household_id,platform) do update set confirmed_at=excluded.confirmed_at,version=excluded.version returning * into current_plan;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
  values(actor.household_id,actor.id,'operation.plan',current_plan.id,jsonb_build_object(
    'before',jsonb_build_object('platform',p_platform,'confirmed',old_confirmed_at is not null,'confirmedAt',old_confirmed_at,'version',old_version),
    'after',jsonb_build_object('platform',p_platform,'confirmed',p_confirmed,'confirmedAt',current_plan.confirmed_at,'version',current_plan.version)),
    reason,correlation);
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('platform',p_platform,'confirmed',p_confirmed,
    'confirmedAt',current_plan.confirmed_at),'version',current_plan.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
  values(actor.household_id,actor.id,'confirm_operational_plan',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Painel disponível apenas ao proprietário.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.begin_daily_operation() returns jsonb
language plpgsql security definer set search_path='' as $$
declare new_run_id uuid:=gen_random_uuid();
begin
  if (select auth.role()) is distinct from 'service_role' then return private.sync_error('FORBIDDEN','Rotina indisponível.');end if;
  insert into private.daily_operation_state as r(run_id,started_at) values(new_run_id,clock_timestamp())
  on conflict(singleton) do update set run_id=excluded.run_id,started_at=excluded.started_at,finished_at=null,success=null
  where r.finished_at is not null or r.started_at<=clock_timestamp()-interval '10 minutes';
  if not found then return private.sync_error('VERSION_CONFLICT','A rotina diária já está em execução.');end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('runId',new_run_id),'version',1,'correlationId',gen_random_uuid());
end;$$;

create function public.finish_daily_operation(p_run_id uuid,p_success boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare run private.daily_operation_state; end_time timestamptz:=clock_timestamp();
begin
  if (select auth.role()) is distinct from 'service_role' then return private.sync_error('FORBIDDEN','Rotina indisponível.');end if;
  if p_run_id is null or p_success is null then return private.sync_error('VALIDATION_ERROR','Informe a execução e seu resultado.');end if;
  select * into run from private.daily_operation_state r where r.singleton for update;
  if run.run_id is distinct from p_run_id or (run.finished_at is not null and run.success is distinct from p_success) then
    return private.sync_error('VERSION_CONFLICT','A execução diária já mudou.');
  end if;
  if run.finished_at is null then
    update private.daily_operation_state r set finished_at=end_time,success=p_success,
      last_success_at=case when p_success then end_time else r.last_success_at end where r.singleton;
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('finished',true),'version',1,'correlationId',gen_random_uuid());
end;$$;

create function private.guard_evidence_quota() returns trigger
language plpgsql security invoker set search_path='' as $$
declare required bigint;
begin
  perform 1 from public.households h where h.id=new.household_id for update;
  required:=case when new.state='DELETED' then 0 when new.sha256 is null then 5242880 else new.size_bytes end;
  if required>0 and (select u.reserved from private.operational_evidence_usage(new.household_id) u)+required>943718400 then
    raise exception 'Limite local de comprovantes atingido.' using errcode='PT429';end if;
  return new;
end;$$;
create trigger operational_evidence_quota before insert on private.financial_evidence
  for each row execute function private.guard_evidence_quota();

create function private.guard_file_import_quota() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from public.households h where h.id=new.household_id for update;
  if private.operational_import_usage(new.household_id,new.created_at)+new.total_rows>50000 then
    raise exception 'Limite mensal local de importação atingido.' using errcode='PT429';end if;
  return new;
end;$$;
create trigger operational_file_import_quota before insert on private.import_batches
  for each row execute function private.guard_file_import_quota();

alter function public.reserve_financial_evidence(jsonb,uuid) set schema private;
alter function private.reserve_financial_evidence(jsonb,uuid) rename to reserve_financial_evidence_before_quota;
revoke all on function private.reserve_financial_evidence_before_quota(jsonb,uuid) from public,anon,authenticated,service_role;
create function public.reserve_financial_evidence(p_payload jsonb,p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  return private.reserve_financial_evidence_before_quota(p_payload,p_key);
exception when sqlstate 'PT429' then
  return private.sync_error('QUOTA_BLOCKED','O limite local de comprovantes foi atingido. A reserva de novo arquivo está pausada.');
end;$$;

create or replace function public.commit_file_import_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_approved jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  perform 1 from public.households where id=actor.household_id for update;
  return private.commit_file_import_before_bank_reconciliation(p_actor_user_id,p_session_aal,p_payload,p_approved,p_version,p_key,p_reason);
exception
  when sqlstate 'PT429' then return private.sync_error('QUOTA_BLOCKED','O limite mensal local foi atingido. Um arquivo já iniciado pode ser retomado.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Lote indisponível nesta sessão.');
end;$$;

alter table private.sync_job_tasks add column completed_at timestamptz
  check(completed_at is null or complete);
create function private.stamp_sync_task_completion() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.complete and new.completed_at is null then new.completed_at:=clock_timestamp();end if;
  return new;
end;$$;
create trigger stamp_sync_task_completion before insert or update of complete on private.sync_job_tasks
  for each row execute function private.stamp_sync_task_completion();

alter table private.import_rows add column operational_compacted_at timestamptz
  check(operational_compacted_at is null or (data='{}'::jsonb and pending_revision is null and outcome='INSERTED'));
create function private.operational_file_row(p_ordinal integer,p_external_id text,p_movement private.bank_transactions) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('ordinal',p_ordinal,'externalId',p_external_id,'sourceDateRaw',p_movement.source_date_raw,
    'dateSemantic',p_movement.date_semantic,'civilDate',to_char(p_movement.civil_date,'YYYY-MM-DD'),
    'instant',to_char(p_movement.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'description',p_movement.original_description,'originalCents',p_movement.original_cents::text,
    'originalCurrency',p_movement.original_currency,'cents',p_movement.cents::text,'direction',p_movement.direction,'status',p_movement.status);
$$;

create or replace view public.import_rows_read with(security_invoker=true) as
  select r.id,r.household_id,r.batch_id,r.ordinal,r.transaction_id,r.external_id,r.outcome,
    case when r.operational_compacted_at is null then r.data else private.operational_file_row(r.ordinal,r.external_id,t) end as data,
    jsonb_build_object('description',e.original_description,'civilDate',e.civil_date,'cents',e.cents::text,
      'originalCents',e.original_cents::text,'originalCurrency',e.original_currency,'direction',e.direction,'status',e.status,'version',e.version) as canonical,
    t.import_undone_at,r.created_at,r.transaction_id as origin_transaction_id,
    private.effective_transaction_id(r.household_id,r.transaction_id) as canonical_id,t.version as origin_version
  from private.import_rows r join lateral(
    select source.* from private.bank_transactions source where source.id=r.transaction_id offset 0
  ) t on true
  join lateral(select private.effective_transaction_id(r.household_id,r.transaction_id) as id offset 0) identity on true
  join lateral(select effective.* from private.bank_transactions effective where effective.id=identity.id offset 0) e on true;

create function private.operational_cleanup_candidates(p_household uuid,p_at timestamptz)
returns table(kind text,id uuid,actor_id uuid,eligible_at timestamptz)
language sql stable security invoker set search_path='' as $$
  select 'TASK',t.id,null::uuid,coalesce(t.completed_at,j.last_completed_at)
  from private.sync_job_tasks t join private.sync_jobs j on j.household_id=t.household_id and j.id=t.job_id
  where t.household_id=p_household and t.complete and t.generation<=j.completed_generation
    and coalesce(t.completed_at,j.last_completed_at)<=p_at-interval '30 days'

  union all

  select case when w.event_id is null then 'RECEIPT_DELETE' else 'RECEIPT_REDACT' end,w.id,null::uuid,w.received_at
  from private.webhook_receipts w join private.sync_jobs j on j.household_id=w.household_id and j.id=w.job_id
  where w.household_id=p_household and w.generation<=j.completed_generation and w.received_at<=p_at-interval '30 days'
    and (w.event_id is null or cardinality(w.resource_ids)>0 or num_nonnulls(w.account_external_id,w.created_at_from,w.fingerprint)>0)

  union all

  select 'KEY',k.key,k.actor_id,k.expires_at
  from private.operation_keys k
  where k.household_id=p_household and k.operation='commit_sync_batch' and k.expires_at<=p_at
    and k.result->'data'='null'::jsonb

  union all

  -- Remove only redundant payloads of untouched, undone origins. The import identity and reconstructed historical row remain readable.
  select 'IMPORT',r.id,null::uuid,b.undone_at
  from private.import_rows r
  join private.import_batches b on b.household_id=r.household_id and b.id=r.batch_id
  join private.bank_transactions t on t.household_id=r.household_id and t.id=r.transaction_id
  where r.household_id=p_household and b.state='UNDONE' and b.undone_at<=p_at-interval '30 days'
    and r.outcome='INSERTED' and r.pending_revision is null and r.operational_compacted_at is null
    and t.import_batch_id=b.id and t.import_undone_at=b.undone_at and t.version=2
    and r.data=private.operational_file_row(r.ordinal,r.external_id,t)
    and not exists(select from private.import_rows other where other.household_id=t.household_id and other.transaction_id=t.id and other.id<>r.id)
    and not exists(select from private.external_transaction_refs a where a.household_id=t.household_id and a.transaction_id=t.id)
    and not exists(select from private.duplicate_candidates d where d.household_id=t.household_id and t.id in(d.first_transaction_id,d.second_transaction_id))
    and not exists(select from private.transaction_duplicate_merges d where d.household_id=t.household_id and t.id in(d.canonical_id,d.shadow_id))
    and not exists(select from private.transaction_obligation_links l where l.household_id=t.household_id and l.transaction_id=t.id)
    and not exists(select from private.classification_rule_applications c where c.household_id=t.household_id and c.transaction_id=t.id)
    and not exists(select from private.transfer_links l where l.household_id=t.household_id and t.id in(l.outgoing_transaction_id,l.incoming_transaction_id))
    and not exists(select from private.payments p where p.household_id=t.household_id and p.transaction_id=t.id)
    and not exists(select from private.payment_match_evidence p where p.household_id=t.household_id and p.source_id=t.id)
    and not exists(select from private.bank_reconciliation_versions v where v.household_id=t.household_id and (t.id=any(v.transaction_ids) or b.id=any(v.batch_ids)))
    and not exists(select from private.couple_reimbursement_versions v where v.household_id=t.household_id and v.source_id=t.id)
    and not exists(select from private.card_purchase_matches c where c.household_id=t.household_id and c.transaction_id=t.id)
    and not exists(select from private.card_bill_items c where c.household_id=t.household_id and c.transaction_id=t.id)
    and not exists(select from private.card_bill_adjustments c where c.household_id=t.household_id and c.source_transaction_id=t.id)
    and not exists(select from private.debt_terms d where d.household_id=t.household_id and t.id=any(d.receipt_source_ids));
$$;

create function public.clean_operational_history(p_limit integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare selected_household uuid; checked_at timestamptz:=clock_timestamp(); removed integer:=0; redacted integer:=0;
begin
  if (select auth.role()) is distinct from 'service_role' then return private.sync_error('FORBIDDEN','Limpeza indisponível.');end if;
  if p_limit is null or p_limit not between 1 and 100 then return private.sync_error('VALIDATION_ERROR','Informe o limite do lote.');end if;
  select h.id into selected_household from public.households h
  where exists(select from private.operational_cleanup_candidates(h.id,checked_at))
  order by h.id limit 1 for update skip locked;
  if found then
    with batch as materialized (
      select * from private.operational_cleanup_candidates(selected_household,checked_at) c
      order by c.eligible_at,c.kind,c.id,c.actor_id limit p_limit
    ), tasks as (
      delete from private.sync_job_tasks t using batch c
      where t.household_id=selected_household and c.kind='TASK' and t.id=c.id returning t.id
    ), receipts as (
      delete from private.webhook_receipts w using batch c
      where w.household_id=selected_household and c.kind='RECEIPT_DELETE' and w.id=c.id returning w.id
    ), keys as (
      delete from private.operation_keys k using batch c
      where k.household_id=selected_household and c.kind='KEY' and k.operation='commit_sync_batch'
        and k.actor_id=c.actor_id and k.key=c.id returning k.key
    ), clean_receipts as (
      update private.webhook_receipts w set resource_ids='{}',account_external_id=null,created_at_from=null,fingerprint=null
      from batch c where w.household_id=selected_household and c.kind='RECEIPT_REDACT' and w.id=c.id returning w.id
    ), clean_imports as (
      update private.import_rows r set data='{}',operational_compacted_at=checked_at
      from batch c where r.household_id=selected_household and c.kind='IMPORT' and r.id=c.id returning r.id
    )
    select (select count(*) from tasks)+(select count(*) from receipts)+(select count(*) from keys),
      (select count(*) from clean_receipts)+(select count(*) from clean_imports)
    into removed,redacted;
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('removed',removed,'redacted',redacted),
    'version',1,'correlationId',gen_random_uuid());
end;$$;

revoke all on function private.operational_owner(),private.operational_error_code(text),private.operational_evidence_usage(uuid),
  private.operational_import_usage(uuid,timestamptz),private.guard_evidence_quota(),private.guard_file_import_quota(),
  private.stamp_sync_task_completion(),private.operational_file_row(integer,text,private.bank_transactions),
  private.operational_cleanup_candidates(uuid,timestamptz),public.read_operational_status(integer),
  public.confirm_operational_plan(text,boolean,integer,uuid,text),public.reserve_financial_evidence(jsonb,uuid),
  public.begin_daily_operation(),public.finish_daily_operation(uuid,boolean),public.clean_operational_history(integer)
from public,anon,authenticated,service_role;
grant execute on function private.operational_file_row(integer,text,private.bank_transactions),public.read_operational_status(integer),
  public.confirm_operational_plan(text,boolean,integer,uuid,text),public.reserve_financial_evidence(jsonb,uuid) to authenticated;
grant execute on function public.begin_daily_operation(),public.finish_daily_operation(uuid,boolean),
  public.clean_operational_history(integer) to service_role;
