create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  actor_id uuid not null,
  action text not null,
  entity_id uuid not null,
  changes jsonb not null,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  correlation_id uuid not null,
  reverses uuid unique,
  created_at timestamptz not null default now(),
  unique(household_id,id),
  foreign key(household_id,actor_id) references public.household_members(household_id,id),
  foreign key(household_id,reverses) references public.audit_events(household_id,id)
);
create index audit_household_created on public.audit_events(household_id,created_at);
alter table public.audit_events enable row level security;
revoke all on public.audit_events from anon,authenticated;
grant select on public.audit_events to authenticated;
create policy audit_read on public.audit_events for select to authenticated using(private.is_member(household_id));

create function private.immutable_audit() returns trigger
language plpgsql security invoker set search_path='' as $$
begin raise exception 'Histórico imutável; registre uma reversão' using errcode='42501'; end;
$$;
revoke all on function private.immutable_audit() from public,anon,authenticated;
create trigger immutable_audit before update or delete on public.audit_events for each row execute function private.immutable_audit();

create table private.operation_keys (
  household_id uuid not null,
  actor_id uuid not null,
  operation text not null,
  key uuid not null,
  payload_hash text not null,
  result jsonb not null,
  expires_at timestamptz not null default (now()+interval '30 days'),
  primary key(household_id,actor_id,operation,key),
  foreign key(household_id,actor_id) references public.household_members(household_id,id)
);
revoke all on private.operation_keys from public,anon,authenticated;

create function public.update_household_name(p_name text,p_reason text,p_version integer,p_key uuid,p_reverses uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member public.household_members;
  household public.households;
  previous public.audit_events;
  saved private.operation_keys;
  correlation uuid := gen_random_uuid();
  fingerprint text;
  result jsonb;
  failure text;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(member.household_id,false) then failure := 'FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure := 'MFA_REQUIRED';
  elsif p_name is null or length(btrim(p_name)) not between 1 and 100 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or p_key is null or p_version is null or p_version<1 then failure := 'VALIDATION_ERROR';
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Não foi possível concluir a alteração.','correlationId',correlation); end if;
  -- O lock da família serializa versão, chave e evento na mesma transação curta.
  select * into household from public.households where id=member.household_id for update;
  fingerprint := encode(extensions.digest(jsonb_build_array(p_name,p_reason,p_version,p_reverses)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=household.id and actor_id=member.id and operation='update_household_name' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure := 'IDEMPOTENCY_CONFLICT';
  elsif household.version<>p_version then failure := 'VERSION_CONFLICT';
  elsif p_reverses is not null then
    select * into previous from public.audit_events where id=p_reverses and household_id=household.id and action='household.rename' and entity_id=household.id;
    if not found or exists(select 1 from public.audit_events where reverses=p_reverses)
      or previous.changes->'after'->>'name'<>household.name or previous.changes->'before'->>'name'<>p_name then failure := 'VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Recarregue os dados antes de tentar novamente.','correlationId',correlation); end if;
  update public.households set name=btrim(p_name),version=version+1,updated_at=now() where id=household.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id,reverses)
    values(household.id,member.id,'household.rename',household.id,jsonb_build_object('before',jsonb_build_object('name',household.name),'after',jsonb_build_object('name',btrim(p_name))),btrim(p_reason),correlation,p_reverses);
  result := jsonb_build_object('ok',true,'data',jsonb_build_object('name',btrim(p_name)),'version',household.version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(household.id,member.id,'update_household_name',p_key,fingerprint,result);
  return result;
end;
$$;
revoke all on function public.update_household_name(text,text,integer,uuid,uuid) from public,anon;
grant execute on function public.update_household_name(text,text,integer,uuid,uuid) to authenticated;

create or replace function public.accept_shared_policy(p_version integer)
returns void language plpgsql security definer set search_path='' as $$
declare member public.household_members; policy text;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active for update;
  if not found or not private.is_member(member.household_id,false) then raise exception 'Acesso não autorizado' using errcode='42501'; end if;
  if member.version<>p_version then raise exception 'Registro alterado; recarregue' using errcode='40001'; end if;
  select shared_policy_version into policy from public.households where id=member.household_id;
  if member.accepted_policy_version=policy then return; end if;
  update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version=policy,version=version+1,updated_at=now() where id=member.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(member.household_id,member.id,'sharing.accept',member.id,jsonb_build_object('policy',policy),'Aceite explícito da política compartilhada',gen_random_uuid());
end;
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('financial-evidence','financial-evidence',false,5242880,array['application/pdf','image/jpeg','image/png']) on conflict(id) do nothing;
create function private.storage_household(p_path text) returns uuid
language plpgsql immutable security invoker set search_path='' as $$
begin return split_part(p_path,'/',1)::uuid; exception when invalid_text_representation then return null; end;
$$;
revoke all on function private.storage_household(text) from public,anon;
grant execute on function private.storage_household(text) to authenticated;
create policy evidence_read on storage.objects for select to authenticated using(bucket_id='financial-evidence' and private.is_member(private.storage_household(name)));
-- Escrita de anexos só será liberada na história que valida vínculo, hash e MIME.
