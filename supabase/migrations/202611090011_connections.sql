alter table public.households add column pluggy_family_status text not null default 'UNVERIFIED'
  check(pluggy_family_status in('UNVERIFIED','APPROVED','DECLINED'));

create table private.bank_connections (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),owner_id uuid not null,
  slot text not null check(slot in('A','B')),mode text not null check(mode in('mock','sandbox','personal')),
  item_id text not null unique check(item_id=(item_id::uuid)::text),connector_id integer not null check(connector_id>=0),
  connector_name text check(length(connector_name) between 1 and 160),is_sandbox boolean not null,
  provider_status text not null check(provider_status in('UPDATED','UPDATING','WAITING_USER_INPUT','LOGIN_ERROR','OUTDATED')),
  status text not null default 'ACTIVE' check(status in('ACTIVE','PAUSED','ARCHIVED')),consent_expires_at timestamptz,
  verified_at timestamptz not null default now(),last_attempt_at timestamptz not null default now(),last_success_at timestamptz,
  version integer not null default 1 check(version>0),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  check((mode in('mock','sandbox') and is_sandbox) or (mode='personal' and not is_sandbox)),
  unique(household_id,id),foreign key(household_id,owner_id) references public.household_members(household_id,id)
);
create index connections_owner on private.bank_connections(household_id,owner_id,status);
create table private.external_account_refs (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),connection_id uuid not null,account_id uuid not null,
  external_account_id text not null check(length(btrim(external_account_id)) between 1 and 200),
  valid_from timestamptz not null default now(),valid_until timestamptz check(valid_until>=valid_from),
  version integer not null default 1 check(version>0),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  unique(household_id,id),foreign key(household_id,connection_id) references private.bank_connections(household_id,id),
  foreign key(household_id,account_id) references private.accounts(household_id,id)
);
create unique index external_ref_current on private.external_account_refs(connection_id,external_account_id) where valid_until is null;
create index external_ref_account on private.external_account_refs(household_id,account_id);

create function private.guard_connection_identity() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' and (new.household_id,new.owner_id,new.slot,new.mode,new.item_id,new.connector_id,new.is_sandbox)
    is distinct from (old.household_id,old.owner_id,old.slot,old.mode,old.item_id,old.connector_id,old.is_sandbox) then
    raise exception 'Identidade e modo da conexão são imutáveis' using errcode='23514';end if;
  if not exists(select 1 from public.household_members m where m.household_id=new.household_id and m.id=new.owner_id and m.active
    and new.slot=case m.member_order when 0 then 'A' when 1 then 'B' end) then raise exception 'Slot não pertence ao titular' using errcode='23514';end if;
  return new;
end;
$$;
revoke all on function private.guard_connection_identity() from public,anon,authenticated;
create trigger connection_identity before insert or update on private.bank_connections for each row execute function private.guard_connection_identity();

alter table private.bank_connections enable row level security;
alter table private.external_account_refs enable row level security;
revoke all on private.bank_connections,private.external_account_refs from public,anon,authenticated;
grant select on private.bank_connections,private.external_account_refs to authenticated;
create policy connection_read on private.bank_connections for select to authenticated using(private.financial_member(household_id));
create policy external_ref_read on private.external_account_refs for select to authenticated using(private.financial_member(household_id));
create view public.bank_connections_read with(security_invoker=true) as select * from private.bank_connections;
create view public.external_account_refs_read with(security_invoker=true) as select * from private.external_account_refs;
create view public.connection_context with(security_invoker=true) as
  select m.household_id,m.id as member_id,case m.member_order when 0 then 'A' when 1 then 'B' end as slot,h.pluggy_family_status,
    exists(select 1 from private.bank_connections c where c.household_id=m.household_id and c.owner_id<>m.id and c.mode='personal') as has_other_personal_owner
  from public.household_members m join public.households h on h.id=m.household_id
  where m.user_id=(select auth.uid()) and m.active and private.financial_member(m.household_id);
revoke all on public.bank_connections_read,public.external_account_refs_read,public.connection_context from public,anon,authenticated;
grant select on public.bank_connections_read,public.external_account_refs_read,public.connection_context to authenticated;

-- A prova externa é obtida no servidor; JWT humano não pode forjá-la por chamada direta.
create function private.connection_actor(p_user uuid,p_aal text,p_slot text default null) returns public.household_members
language plpgsql security invoker set search_path='' as $$
declare actor public.household_members;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
  if p_aal is distinct from 'aal2' then raise exception 'MFA obrigatório' using errcode='28000';end if;
  select * into actor from public.household_members where user_id=p_user and active;
  if not found then raise exception 'Titular indisponível' using errcode='42501';end if;
  perform 1 from public.households where id=actor.household_id for update;
  select m.* into actor from public.household_members m join public.households h on h.id=m.household_id
    join auth.users u on u.id=m.user_id join private.allowed_identities a on a.household_id=m.household_id and a.email=lower(u.email) and a.enabled
    where m.user_id=p_user and m.active and u.email_confirmed_at is not null
      and m.shared_policy_accepted_at is not null and m.accepted_policy_version=h.shared_policy_version;
  if not found or (p_slot is not null and p_slot is distinct from case actor.member_order when 0 then 'A' when 1 then 'B' end) then
    raise exception 'Slot indisponível nesta sessão' using errcode='42501';end if;
  return actor;
end;
$$;
revoke all on function private.connection_actor(uuid,text,text) from public,anon,authenticated,service_role;

create function public.register_bank_connection(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;previous private.bank_connections;saved private.operation_keys;fingerprint text;result jsonb;entry uuid;correlation uuid:=gen_random_uuid();
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal,p_payload->>'slot');
  if p_key is null or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or p_version is null
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or p_payload->>'slot' not in('A','B')
    or jsonb_typeof(p_payload->'mode') is distinct from 'string' or jsonb_typeof(p_payload->'itemId') is distinct from 'string'
    or jsonb_typeof(p_payload->'connectorId') is distinct from 'number' or jsonb_typeof(p_payload->'isSandbox') is distinct from 'boolean'
    or jsonb_typeof(p_payload->'status') is distinct from 'string' then raise exception 'Configuração inválida' using errcode='22023';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='register_bank_connection' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);end if;
  if p_version<>0 then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Revise a versão da configuração.','correlationId',correlation);end if;
  if p_payload->>'mode' not in('mock','sandbox','personal') or (p_payload->>'isSandbox')::boolean is distinct from (p_payload->>'mode'<>'personal') then
    raise exception 'Conector incompatível com o ambiente' using errcode='22023';end if;
  select * into previous from private.bank_connections where item_id=p_payload->>'itemId';
  if found then
    if previous.owner_id<>actor.id or previous.mode<>p_payload->>'mode' then raise exception 'Identidade já vinculada' using errcode='42501';end if;
    return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A conexão já está cadastrada.','correlationId',correlation);end if;
  if p_payload->>'mode'='personal' and exists(select 1 from private.bank_connections c where c.household_id=actor.household_id and c.owner_id<>actor.id and c.mode='personal')
    and (select pluggy_family_status from public.households where id=actor.household_id)<>'APPROVED' then raise exception 'Uso familiar não confirmado' using errcode='42501';end if;
  insert into private.bank_connections(household_id,owner_id,slot,mode,item_id,connector_id,connector_name,is_sandbox,provider_status,consent_expires_at)
    values(actor.household_id,actor.id,p_payload->>'slot',p_payload->>'mode',p_payload->>'itemId',(p_payload->>'connectorId')::integer,
      p_payload->>'connectorName',(p_payload->>'isSandbox')::boolean,p_payload->>'status',(p_payload->>'consentExpiresAt')::timestamptz) returning id into entry;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'connection.register',entry,jsonb_build_object('after',jsonb_build_object('slot',p_payload->>'slot','mode',p_payload->>'mode',
      'ownerId',actor.id,'itemId',p_payload->>'itemId','connectorId',p_payload->'connectorId')),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',entry),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'register_bank_connection',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return jsonb_build_object('ok',false,'code','MFA_REQUIRED','message','Confirme a segurança da sessão.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Conexão indisponível para este titular.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise a configuração e o conector.','correlationId',correlation);
  when unique_violation then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A conexão já foi cadastrada. Atualize a página.','correlationId',correlation);
end;
$$;
revoke all on function public.register_bank_connection(uuid,text,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.register_bank_connection(uuid,text,jsonb,integer,uuid,text) to service_role;

create function public.link_external_account(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;connection private.bank_connections;account private.accounts;saved private.operation_keys;fingerprint text;result jsonb;entry uuid;correlation uuid:=gen_random_uuid();
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or p_version is null
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or jsonb_typeof(p_payload->'externalAccountId') is distinct from 'string' or length(btrim(p_payload->>'externalAccountId')) not between 1 and 200 then
    raise exception 'Alias inválido' using errcode='22023';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='link_external_account' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);end if;
  if p_version<>0 then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Revise a versão do vínculo.','correlationId',correlation);end if;
  select * into connection from private.bank_connections where household_id=actor.household_id and owner_id=actor.id and id=(p_payload->>'connectionId')::uuid and status='ACTIVE';
  if not found then raise exception 'Conexão indisponível' using errcode='42501';end if;
  if connection.mode='personal' and exists(select 1 from private.bank_connections c where c.household_id=actor.household_id and c.owner_id<>actor.id and c.mode='personal')
    and (select pluggy_family_status from public.households where id=actor.household_id)<>'APPROVED' then raise exception 'Uso familiar não confirmado' using errcode='42501';end if;
  select * into account from private.accounts where household_id=actor.household_id and id=(p_payload->>'accountId')::uuid
    and type in('BANK','CREDIT_CARD') and (ownership='JOINT' or owner_id=actor.id);
  if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
  if connection.item_id is distinct from p_payload->>'itemId' or account.type is distinct from p_payload->>'type' or account.currency is distinct from p_payload->>'currency' then
    raise exception 'Conta externa incompatível' using errcode='22023';end if;
  insert into private.external_account_refs(household_id,connection_id,account_id,external_account_id)
    values(actor.household_id,connection.id,account.id,p_payload->>'externalAccountId') returning id into entry;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'connection.alias',entry,jsonb_build_object('after',jsonb_build_object('connectionId',connection.id,'accountId',account.id,
      'externalAccountId',p_payload->>'externalAccountId')),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',entry),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'link_external_account',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return jsonb_build_object('ok',false,'code','MFA_REQUIRED','message','Confirme a segurança da sessão.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Conta ou conexão indisponível nesta sessão.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise as contas selecionadas.','correlationId',correlation);
  when unique_violation then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A conta externa já tem correspondência. Atualize a página.','correlationId',correlation);
end;
$$;
revoke all on function public.link_external_account(uuid,text,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.link_external_account(uuid,text,jsonb,integer,uuid,text) to service_role;
