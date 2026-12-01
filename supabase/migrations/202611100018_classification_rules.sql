create table private.classification_rules (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),
  name text not null check(length(btrim(name)) between 1 and 100),priority integer not null default 0 check(priority between 0 and 1000000),
  mode text not null default 'SUGGESTION' check(mode in('SUGGESTION','AUTO')),active boolean not null default true,
  criteria jsonb not null check(jsonb_typeof(criteria)='object'),classification jsonb not null check(jsonb_typeof(classification)='object'),
  counterparty_key text check(counterparty_key~'^[a-f0-9]{64}$'),date_basis_confirmed boolean not null default false,
  created_by uuid not null,auto_since timestamptz not null default now(),version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(household_id,id),
  foreign key(household_id,created_by) references public.household_members(household_id,id)
);
create index rules_priority on private.classification_rules(household_id,priority desc,id) where active;
create table private.classification_rule_applications (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),transaction_id uuid not null,
  rule_id uuid,rule_version integer,state text not null check(state in('SUGGESTED','APPLIED','UNDONE')),
  reason_code text not null check(reason_code in('SUGGESTION','TIE','INCOME_REQUIRED','INVALID_ACTION','ORIGIN_REVIEW','APPLIED')),
  rule_snapshot jsonb,candidates jsonb not null default '[]' check(jsonb_typeof(candidates)='array'),
  generated_obligation_id uuid unique,before_data jsonb,after_data jsonb,basis jsonb,purchase jsonb,
  version integer not null default 1 check(version>0),created_at timestamptz not null default clock_timestamp(),undone_at timestamptz,
  check((state='UNDONE')=(undone_at is not null)),unique(household_id,id),
  foreign key(household_id,transaction_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,rule_id) references private.classification_rules(household_id,id),
  foreign key(household_id,generated_obligation_id) references private.obligations(household_id,id)
);
create index rule_applications_transaction on private.classification_rule_applications(household_id,transaction_id,created_at desc,id);
create unique index rule_application_active on private.classification_rule_applications(transaction_id) where state='APPLIED';
alter table private.bank_transactions add column rules_evaluated_at timestamptz,add column counterparty_key text check(counterparty_key~'^[a-f0-9]{64}$');
update private.bank_transactions set rules_evaluated_at=now();
create table private.classification_identity_keys(household_id uuid primary key references public.households(id),key bytea not null check(octet_length(key)=32));
alter table private.classification_identity_keys enable row level security;
revoke all on private.classification_identity_keys from public,anon,authenticated,service_role;
alter table private.classification_rules enable row level security;
alter table private.classification_rule_applications enable row level security;
revoke all on private.classification_rules,private.classification_rule_applications from public,anon,authenticated,service_role;
grant select on private.classification_rules,private.classification_rule_applications to authenticated;
create policy classification_rule_read on private.classification_rules for select to authenticated using(private.financial_member(household_id));
create policy classification_application_read on private.classification_rule_applications for select to authenticated using(private.financial_member(household_id));
create view public.classification_rules_read with(security_invoker=true) as
  select id,household_id,name,priority,mode,active,criteria,classification,date_basis_confirmed,version,created_by,created_at,updated_at from private.classification_rules;
create view public.classification_rule_applications_read with(security_invoker=true) as
  select id,household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,candidates,generated_obligation_id,version,created_at,undone_at from private.classification_rule_applications;
create view public.current_classification_rule_applications_read with(security_invoker=true) as
  select distinct on(transaction_id) id,household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,candidates,generated_obligation_id,version,created_at,undone_at
    from private.classification_rule_applications order by transaction_id,created_at desc,id desc;
revoke all on public.classification_rules_read,public.classification_rule_applications_read from public,anon,authenticated,service_role;
grant select on public.classification_rules_read,public.classification_rule_applications_read to authenticated;
revoke all on public.current_classification_rule_applications_read from public,anon,authenticated,service_role;
grant select on public.current_classification_rule_applications_read to authenticated;

create function public.fingerprint_transaction_counterparties(p_connection_id uuid,p_documents jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare household uuid;secret bytea;document jsonb;value text;fingerprints jsonb:='[]';correlation uuid:=gen_random_uuid();
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso privado' using errcode='42501';end if;
  select c.household_id into household from private.bank_connections c join public.household_members m on m.id=c.owner_id
    where c.id=p_connection_id and c.status='ACTIVE' and m.active;
  if not found then raise exception 'Conexão indisponível' using errcode='42501';end if;
  if p_documents is null or jsonb_typeof(p_documents) is distinct from 'array' or jsonb_array_length(p_documents)>500 then
    raise exception 'Lista inválida' using errcode='22023';end if;
  insert into private.classification_identity_keys(household_id,key) values(household,extensions.gen_random_bytes(32)) on conflict do nothing;
  select key into secret from private.classification_identity_keys where household_id=household;
  for document in select entry.value from jsonb_array_elements(p_documents) entry loop
    value:=document->>'value';
    if jsonb_typeof(document)='object' and jsonb_typeof(document->'value')='string'
      and ((document->>'type'='CPF' and value~'^[0-9]{11}$') or (document->>'type'='CNPJ' and value~'^[0-9]{14}$'))
      and value<>repeat(left(value,1),length(value)) then
      fingerprints:=fingerprints||jsonb_build_array(encode(extensions.hmac(convert_to((document->>'type')||':'||value,'UTF8'),secret,'sha256'),'hex'));
    else fingerprints:=fingerprints||jsonb_build_array(null::text);end if;
  end loop;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('fingerprints',fingerprints),'version',1,'correlationId',correlation);
exception when insufficient_privilege then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Conexão indisponível.','correlationId',correlation);
  when data_exception then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Lista de identidades inválida.','correlationId',correlation);
end;
$$;
revoke all on function public.fingerprint_transaction_counterparties(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fingerprint_transaction_counterparties(uuid,jsonb) to service_role;

create function private.normalized_rule_description(p_value text) returns text
language sql immutable security invoker set search_path='' as $$select lower(btrim(regexp_replace(normalize(p_value,NFKC),'\s+',' ','g')));$$;
revoke all on function private.normalized_rule_description(text) from public,anon,authenticated,service_role;

-- Mesmas categorias Cc/Cf rejeitadas pelo contrato TypeScript, inclusive formatos invisíveis.
create function private.rule_control_text(p_value text) returns boolean
language sql immutable security invoker set search_path='' as $$select p_value~U&'[[:cntrl:]\00ad\0600-\0605\061c\06dd\070f\0890-\0891\08e2\180e\200b-\200f\202a-\202e\2060-\2064\2066-\206f\feff\fff9-\fffb\+0110bd\+0110cd\+013430-\+01343f\+01bca0-\+01bca3\+01d173-\+01d17a\+0e0001\+0e0020-\+0e007f]';$$;
revoke all on function private.rule_control_text(text) from public,anon,authenticated,service_role;
create function private.rule_text_length(p_value text) returns integer
language sql immutable security invoker set search_path='' as $$select length(p_value)+length(regexp_replace(p_value,U&'[\0001-\ffff]','','g'));$$;
revoke all on function private.rule_text_length(text) from public,anon,authenticated,service_role;

create function private.validate_classification_rule(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare criteria jsonb;classification jsonb;description text;category uuid;operator_id uuid;counterparty uuid;account uuid;mode text;policy jsonb;field text;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'name') is distinct from 'string'
    or private.rule_text_length(btrim(p_payload->>'name')) not between 1 and 100
    or private.normalized_rule_description(p_payload->>'name')='' or private.rule_control_text(p_payload->>'name')
    or jsonb_typeof(p_payload->'priority') is distinct from 'number' or coalesce(p_payload->>'priority','')!~'^(0|[1-9][0-9]{0,6})$'
    or (p_payload->>'priority')::integer>1000000 or jsonb_typeof(p_payload->'criteria') is distinct from 'object'
    or jsonb_typeof(p_payload->'classification') is distinct from 'object' or jsonb_typeof(p_payload->'dateBasisConfirmed') is distinct from 'boolean' then
    raise exception 'Regra inválida' using errcode='22023';end if;
  mode:=coalesce(p_payload->>'mode','SUGGESTION');criteria:=p_payload->'criteria';classification:=p_payload->'classification';
  if p_payload-array['name','priority','mode','dateBasisConfirmed','criteria','classification']<>'{}'::jsonb
    or criteria-array['description','accountId','counterpartyTransactionId','minCents','maxCents']<>'{}'::jsonb
    or classification-array['economicType','categoryId','operatorId','policy']<>'{}'::jsonb then raise exception 'Campo não contratado' using errcode='22023';end if;
  if mode not in('SUGGESTION','AUTO') then raise exception 'Modo inválido' using errcode='22023';end if;
  foreach field in array array['description','accountId','counterpartyTransactionId','minCents','maxCents'] loop
    if jsonb_typeof(criteria->field) is null or jsonb_typeof(criteria->field) not in('string','null') then raise exception 'Critério inválido' using errcode='22023';end if;
  end loop;
  description:=private.normalized_rule_description(criteria->>'description');
  if description is not null and (private.rule_text_length(description) not between 1 and 200 or private.rule_control_text(criteria->>'description')) then raise exception 'Descrição inválida' using errcode='22023';end if;
  if (criteria->>'minCents' is not null and criteria->>'minCents'!~'^(0|[1-9][0-9]{0,14})$')
    or (criteria->>'maxCents' is not null and criteria->>'maxCents'!~'^(0|[1-9][0-9]{0,14})$')
    or (criteria->>'minCents')::bigint>(criteria->>'maxCents')::bigint then raise exception 'Faixa inválida' using errcode='22023';end if;
  if description is null and criteria->>'accountId' is null and criteria->>'counterpartyTransactionId' is null and criteria->>'minCents' is null and criteria->>'maxCents' is null then
    raise exception 'Informe pelo menos um critério' using errcode='22023';end if;
  account:=(criteria->>'accountId')::uuid;counterparty:=(criteria->>'counterpartyTransactionId')::uuid;
  if account is not null and not exists(select 1 from private.accounts where household_id=p_household and id=account) then raise exception 'Conta indisponível' using errcode='42501';end if;
  if counterparty is not null and not exists(select 1 from private.bank_transactions where household_id=p_household and id=counterparty and counterparty_key is not null and import_undone_at is null) then
    raise exception 'Contraparte não identificada' using errcode='22023';end if;
  if coalesce(classification->>'economicType','') not in('INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE') then
    raise exception 'Ação inválida' using errcode='22023';end if;
  foreach field in array array['categoryId','operatorId'] loop
    if jsonb_typeof(classification->field) is null or jsonb_typeof(classification->field) not in('string','null') then raise exception 'Atribuição inválida' using errcode='22023';end if;
  end loop;
  if jsonb_typeof(classification->'policy') is null or jsonb_typeof(classification->'policy') not in('object','null') then raise exception 'Política inválida' using errcode='22023';end if;
  category:=(classification->>'categoryId')::uuid;operator_id:=(classification->>'operatorId')::uuid;policy:=classification->'policy';
  if jsonb_typeof(policy)='object' and policy-(case policy->>'mode' when 'CUSTOM_PERCENT' then array['mode','points'] when 'CUSTOM_AMOUNT' then array['mode','amounts'] else array['mode'] end)<>'{}'::jsonb then
    raise exception 'Campo de política não contratado' using errcode='22023';end if;
  if category is not null then
    if not exists(select 1 from private.categories where household_id=p_household and id=category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
    if exists(select 1 from private.categories where id=category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
  end if;
  if operator_id is not null and not exists(select 1 from public.household_members where household_id=p_household and id=operator_id and active) then raise exception 'Integrante indisponível' using errcode='42501';end if;
  if classification->>'economicType' in('EXPENSE','FEE') then
    if policy='null'::jsonb then raise exception 'Consumo exige política explícita' using errcode='22023';end if;
    if policy is distinct from 'null'::jsonb and coalesce(policy->>'mode','') not in('PERSONAL_A','PERSONAL_B','HALF','INCOME_RATIO','CUSTOM_PERCENT','CUSTOM_AMOUNT') then raise exception 'Política inválida' using errcode='22023';end if;
    if mode='AUTO' and (policy='null'::jsonb or (p_payload->>'dateBasisConfirmed')::boolean is not true) then raise exception 'AUTO exige política e datas confirmadas' using errcode='22023';end if;
    if policy->>'mode'='CUSTOM_PERCENT' and (jsonb_typeof(policy->'points') is distinct from 'array' or jsonb_array_length(policy->'points')<>2
      or jsonb_typeof(policy->'points'->0) is distinct from 'string' or jsonb_typeof(policy->'points'->1) is distinct from 'string'
      or coalesce(policy->'points'->>0,'')!~'^(0|[1-9][0-9]{0,3}|10000)$' or coalesce(policy->'points'->>1,'')!~'^(0|[1-9][0-9]{0,3}|10000)$'
      or (policy->'points'->>0)::integer+(policy->'points'->>1)::integer<>10000) then raise exception 'Percentuais inválidos' using errcode='22023';end if;
    if policy->>'mode'='CUSTOM_AMOUNT' and (jsonb_typeof(policy->'amounts') is distinct from 'array' or jsonb_array_length(policy->'amounts')<>2
      or jsonb_typeof(policy->'amounts'->0) is distinct from 'string' or jsonb_typeof(policy->'amounts'->1) is distinct from 'string'
      or coalesce(policy->'amounts'->>0,'')!~'^(0|[1-9][0-9]{0,14})$' or coalesce(policy->'amounts'->>1,'')!~'^(0|[1-9][0-9]{0,14})$'
      or (policy->'amounts'->>0)::bigint+(policy->'amounts'->>1)::bigint not between 1 and 999999999999999) then raise exception 'Valores inválidos' using errcode='22023';end if;
  elsif policy is distinct from 'null'::jsonb then raise exception 'Somente consumo recebe rateio' using errcode='22023';end if;
  return jsonb_build_object('name',btrim(p_payload->>'name'),'priority',(p_payload->>'priority')::integer,'mode',mode,
    'dateBasisConfirmed',(p_payload->>'dateBasisConfirmed')::boolean,'criteria',jsonb_set(criteria,'{description}',coalesce(to_jsonb(description),'null'::jsonb)),'classification',classification);
end;
$$;
revoke all on function private.validate_classification_rule(uuid,jsonb) from public,anon,authenticated,service_role;

create function public.save_classification_rule(p_payload jsonb,p_version integer,p_key uuid,p_reason text,p_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;rule private.classification_rules;saved private.operation_keys;approved jsonb;fingerprint text;result jsonb;created uuid:=coalesce(p_id,gen_random_uuid());correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='save_classification_rule' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
  if p_id is null then if p_version<>0 then raise exception 'Versão inválida' using errcode='40001';end if;
  else select * into rule from private.classification_rules where household_id=actor.household_id and id=p_id;
    if not found then raise exception 'Regra indisponível' using errcode='42501';end if;
    if rule.version<>p_version then raise exception 'Regra alterada' using errcode='40001';end if;end if;
  approved:=private.validate_classification_rule(actor.household_id,p_payload);
  if p_id is null then
    insert into private.classification_rules(id,household_id,name,priority,mode,criteria,classification,counterparty_key,date_basis_confirmed,created_by)
      values(created,actor.household_id,approved->>'name',(approved->>'priority')::integer,approved->>'mode',approved->'criteria',approved->'classification',
        (select counterparty_key from private.bank_transactions where id=(approved->'criteria'->>'counterpartyTransactionId')::uuid and household_id=actor.household_id),(approved->>'dateBasisConfirmed')::boolean,actor.id);
  else update private.classification_rules set name=approved->>'name',priority=(approved->>'priority')::integer,mode=approved->>'mode',criteria=approved->'criteria',classification=approved->'classification',
    counterparty_key=(select counterparty_key from private.bank_transactions where id=(approved->'criteria'->>'counterpartyTransactionId')::uuid and household_id=actor.household_id),
    date_basis_confirmed=(approved->>'dateBasisConfirmed')::boolean,created_by=actor.id,auto_since=now(),version=version+1,updated_at=now() where id=p_id;end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'classification_rule.save',created,jsonb_build_object('before',case when p_id is null then null else to_jsonb(rule)-'counterparty_key' end,'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',coalesce(rule.version,0)+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'save_classification_rule',p_key,fingerprint,result);return result;
exception when insufficient_privilege or foreign_key_violation or serialization_failure or assert_failure or data_exception or check_violation or not_null_violation then
  failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise a regra e atualize os dados antes de confirmar.','correlationId',correlation);
end;
$$;
revoke all on function public.save_classification_rule(jsonb,integer,uuid,text,uuid) from public,anon;
grant execute on function public.save_classification_rule(jsonb,integer,uuid,text,uuid) to authenticated;

create function public.set_classification_rule_active(p_id uuid,p_active boolean,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;rule private.classification_rules;saved private.operation_keys;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_id is null or p_key is null or p_active is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_active,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='set_classification_rule_active' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
  select * into rule from private.classification_rules where household_id=actor.household_id and id=p_id;
  if not found then raise exception 'Regra indisponível' using errcode='42501';end if;
  if rule.version<>p_version then raise exception 'Regra alterada' using errcode='40001';end if;
  update private.classification_rules set active=p_active,auto_since=now(),version=version+1,updated_at=now() where id=p_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'classification_rule.active',p_id,jsonb_build_object('before',jsonb_build_object('active',rule.active),'after',jsonb_build_object('active',p_active)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',p_id),'version',rule.version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'set_classification_rule_active',p_key,fingerprint,result);return result;
exception when insufficient_privilege or serialization_failure or assert_failure or data_exception or check_violation or not_null_violation then
  failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Atualize a regra antes de mudar seu estado.','correlationId',correlation);
end;
$$;
revoke all on function public.set_classification_rule_active(uuid,boolean,integer,uuid,text) from public,anon;
grant execute on function public.set_classification_rule_active(uuid,boolean,integer,uuid,text) to authenticated;

create function private.classification_rule_candidates(p_household uuid,p_movement private.bank_transactions) returns jsonb
language sql stable security invoker set search_path='' as $$
  with matching as materialized(select r.* from private.classification_rules r where r.household_id=p_household and r.active
    and (r.criteria->>'description' is null or position(r.criteria->>'description' in private.normalized_rule_description(p_movement.original_description))>0)
    and (r.criteria->>'accountId' is null or r.criteria->>'accountId'=p_movement.account_id::text)
    and (r.counterparty_key is null or r.counterparty_key=p_movement.counterparty_key)
    and (r.criteria->>'minCents' is null or p_movement.cents>=(r.criteria->>'minCents')::bigint)
    and (r.criteria->>'maxCents' is null or p_movement.cents<=(r.criteria->>'maxCents')::bigint))
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'priority',priority,'mode',mode) order by id),'[]'::jsonb)
    from matching where priority=(select max(priority) from matching);
$$;
revoke all on function private.classification_rule_candidates(uuid,private.bank_transactions) from public,anon,authenticated,service_role;

create function private.classification_rule_snapshot(p_rule private.classification_rules) returns jsonb
language sql stable security invoker set search_path='' as $$select jsonb_build_object('name',p_rule.name,'priority',p_rule.priority,'mode',p_rule.mode,
  'dateBasisConfirmed',p_rule.date_basis_confirmed,'criteria',p_rule.criteria,'classification',p_rule.classification);$$;
revoke all on function private.classification_rule_snapshot(private.classification_rules) from public,anon,authenticated,service_role;

create function private.classification_origin_pending(p_movement private.bank_transactions) returns boolean
language sql stable security invoker set search_path='' as $$select p_movement.import_undone_at is not null or p_movement.cents is null or p_movement.cents<=0
  or exists(select 1 from private.duplicate_candidates d where d.household_id=p_movement.household_id and (d.first_transaction_id=p_movement.id or d.second_transaction_id=p_movement.id))
  or exists(select 1 from private.external_transaction_refs r where r.household_id=p_movement.household_id and r.transaction_id=p_movement.id and r.pending_revision is not null)
  or exists(select 1 from private.import_rows r where r.household_id=p_movement.household_id and r.transaction_id=p_movement.id and r.pending_revision is not null);$$;
revoke all on function private.classification_origin_pending(private.bank_transactions) from public,anon,authenticated,service_role;

create function private.classification_rule_payload(p_household uuid,p_rule private.classification_rules,p_records jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare item jsonb;movement private.bank_transactions;records jsonb:='[]';purchase jsonb;candidates jsonb;description text;basis jsonb;
begin
  if p_records is null or jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records) not between 1 and 50 then raise exception 'Seleção inválida' using errcode='22023';end if;
  for item in select value from jsonb_array_elements(p_records) loop
    if jsonb_typeof(item->'id') is distinct from 'string' or jsonb_typeof(item->'version') is distinct from 'number' then raise exception 'Seleção inválida' using errcode='22023';end if;
    select * into movement from private.bank_transactions where household_id=p_household and id=(item->>'id')::uuid;
    if not found then raise exception 'Movimento indisponível' using errcode='42501';end if;
    if movement.version is distinct from (item->>'version')::integer then raise exception 'Movimento alterado' using errcode='40001';end if;
    if movement.review_state<>'UNREVIEWED' or movement.economic_type<>'UNCLASSIFIED' or private.classification_origin_pending(movement)
      or exists(select 1 from private.active_transaction_obligation_links where transaction_id=movement.id) then raise exception 'Revise a origem manualmente' using errcode='22023';end if;
    candidates:=private.classification_rule_candidates(p_household,movement);
    if jsonb_array_length(candidates)<>1 or candidates->0->>'id' is distinct from p_rule.id::text then raise exception 'Escolha a regra após revisar prioridades e empates' using errcode='22023';end if;
    purchase:=null;
    if p_rule.classification->>'economicType' in('EXPENSE','FEE') then
      if p_rule.classification->'policy' is null or p_rule.classification->'policy'='null'::jsonb then raise exception 'Defina a responsabilidade' using errcode='22023';end if;
      if p_rule.classification->'policy'->>'mode'='INCOME_RATIO' then
        basis:=private.income_basis(p_household,movement.period,false);
        if basis->>'status' is distinct from 'confirmed' then raise exception 'Renda confirmada ausente' using errcode='P0010';end if;
      end if;
      description:=left(p_rule.name||': '||movement.original_description,200);
      purchase:=jsonb_build_object('description',description,'period',movement.period,'dueDate',movement.civil_date,'total',movement.cents::text,
        'components',jsonb_build_array(jsonb_build_object('description',description,'kind','BASE','cents',movement.cents::text,'policy',p_rule.classification->'policy')));
    end if;
    records:=records||jsonb_build_array(jsonb_build_object('id',movement.id,'version',movement.version,'purchase',purchase,'obligationId',null,'obligationVersion',null));
  end loop;
  return jsonb_build_object('records',records,'economicType',p_rule.classification->>'economicType','categoryId',p_rule.classification->'categoryId','operatorId',p_rule.classification->'operatorId');
end;
$$;
revoke all on function private.classification_rule_payload(uuid,private.classification_rules,jsonb) from public,anon,authenticated,service_role;

create function public.preview_classification_rule_application(p_rule_id uuid,p_records jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;rule private.classification_rules;payload jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  select * into rule from private.classification_rules where household_id=actor.household_id and id=p_rule_id and active;
  if not found then raise exception 'Regra indisponível' using errcode='42501';end if;
  payload:=private.classification_rule_payload(actor.household_id,rule,p_records);
  return jsonb_build_object('ok',true,'data',jsonb_build_object('rule',jsonb_build_object('id',rule.id,'version',rule.version,'name',rule.name),'payload',payload,
    'classification',private.plan_transaction_classification(actor.household_id,payload)),'version',rule.version,'correlationId',correlation);
exception when insufficient_privilege or serialization_failure or no_data_found or data_exception or check_violation or sqlstate 'P0010' then
  failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise a seleção, as regras e a renda confirmada.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_classification_rule_application(uuid,jsonb) from public,anon;
grant execute on function public.preview_classification_rule_application(uuid,jsonb) to authenticated;

create function public.apply_classification_rule(p_rule_id uuid,p_records jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;rule private.classification_rules;saved private.operation_keys;fingerprint text;payload jsonb;approved jsonb;expected jsonb;persisted jsonb;item jsonb;created uuid;ids jsonb:='[]';application_ids jsonb:='[]';result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_rule_id,p_records,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='apply_classification_rule' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
  select * into rule from private.classification_rules where household_id=actor.household_id and id=p_rule_id and active;
  if not found then raise exception 'Regra indisponível' using errcode='42501';end if;
  if rule.version is distinct from p_version then raise exception 'Regra alterada' using errcode='40001';end if;
  payload:=private.classification_rule_payload(actor.household_id,rule,p_records);approved:=private.plan_transaction_classification(actor.household_id,payload);
  expected:=jsonb_build_object('rule',jsonb_build_object('id',rule.id,'version',rule.version,'name',rule.name),'payload',payload,'classification',approved);
  if expected is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001';end if;
  persisted:=private.persist_transaction_classification(actor,approved,p_reason,correlation);
  for item in select value from jsonb_array_elements(persisted) loop
    created:=gen_random_uuid();ids:=ids||jsonb_build_array(item->'id');application_ids:=application_ids||jsonb_build_array(created);
    insert into private.classification_rule_applications(id,household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,candidates,generated_obligation_id,before_data,after_data,basis,purchase)
      values(created,actor.household_id,(item->>'id')::uuid,rule.id,rule.version,'APPLIED','APPLIED',private.classification_rule_snapshot(rule),
        jsonb_build_array(jsonb_build_object('id',rule.id,'name',rule.name,'priority',rule.priority,'mode',rule.mode)),(item->>'generatedObligationId')::uuid,item->'before',item->'after',item->'basis',item->'purchase');
  end loop;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'classification_rule.apply',rule.id,jsonb_build_object('after',jsonb_build_object('ids',ids,'applicationIds',application_ids,'ruleVersion',rule.version)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('ids',ids,'applicationIds',application_ids,'count',jsonb_array_length(ids)),'version',rule.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'apply_classification_rule',p_key,fingerprint,result);return result;
exception when insufficient_privilege or foreign_key_violation or serialization_failure or no_data_found or assert_failure or data_exception or check_violation or not_null_violation or sqlstate 'P0010' then
  failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','A regra ou os movimentos mudaram. Revise novamente antes de confirmar.','correlationId',correlation);
end;
$$;
revoke all on function public.apply_classification_rule(uuid,jsonb,jsonb,integer,uuid,text) from public,anon;
grant execute on function public.apply_classification_rule(uuid,jsonb,jsonb,integer,uuid,text) to authenticated;

create view private.active_transaction_obligation_links with(security_invoker=true) as
  select l.* from private.transaction_obligation_links l where not exists(select 1 from private.classification_rule_applications a
    where a.household_id=l.household_id and a.generated_obligation_id=l.obligation_id and a.state='UNDONE');
revoke all on private.active_transaction_obligation_links from public,anon,authenticated,service_role;
grant select on private.active_transaction_obligation_links to authenticated;
create or replace view public.transaction_obligation_links_read with(security_invoker=true) as
  select household_id,transaction_id,obligation_id,cents::text as cents,created_at from private.active_transaction_obligation_links;
create or replace view public.obligations_read with(security_invoker=true) as
  select o.id,o.household_id,o.commitment_id,c.description,o.period,o.due_date,o.total_cents::text as total,o.version,o.snapshot,o.created_at
    from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    where not exists(select 1 from private.classification_rule_applications a where a.household_id=o.household_id and a.generated_obligation_id=o.id and a.state='UNDONE');
create view public.obligations_history_read with(security_invoker=true) as
  select o.id,o.household_id,o.commitment_id,c.description,o.period,o.due_date,o.total_cents::text as total,o.version,o.snapshot,o.created_at,
    exists(select 1 from private.classification_rule_applications a where a.household_id=o.household_id and a.generated_obligation_id=o.id and a.state='UNDONE') as cancelled
    from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id;
revoke all on public.obligations_history_read from public,anon,authenticated,service_role;
grant select on public.obligations_history_read to authenticated;
create or replace view public.review_transactions_read with(security_invoker=true) as
  select t.id,t.household_id,t.account_id,t.source,t.source_date_raw,t.date_semantic,t.civil_date,t.period,t.original_description as description,
    t.cents::text as cents,t.direction,t.currency,t.economic_type,t.status,t.category_id,t.payer_id,t.operational_member_id,t.reported_by,t.confirmed_by,t.confirmed_at,
    t.version,t.created_at,t.updated_at,t.import_undone_at,t.original_cents::text as original_cents,t.original_currency,
    to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as source_instant,
    t.review_state,t.reviewed_by,t.reviewed_at,a.name as account_name,a.type as account_type,a.ownership,a.owner_id,
    exists(select 1 from private.external_transaction_refs r where r.household_id=t.household_id and r.transaction_id=t.id and r.pending_revision is not null) as needs_review,
    links.total>0 as has_obligation,case when links.total=1 then links.id end as obligation_id,
    case when links.total=1 then links.version end as obligation_version,
    coalesce(responsibility.value,'UNASSIGNED') as responsibility,t.counterparty_key is not null as has_counterparty
  from private.bank_transactions t join private.accounts a on a.id=t.account_id
  left join lateral(select count(*) as total,min(l.obligation_id::text)::uuid as id,min(o.version) as version
    from private.active_transaction_obligation_links l join private.obligations o on o.id=l.obligation_id where l.transaction_id=t.id) links on true
  left join lateral(select case when count(distinct mode)>1 then 'MIXED' else min(mode) end as value from(
    select case when c.snapshot->'snapshot'->'weights'->>1='0' then 'PERSONAL_A'
      when c.snapshot->'snapshot'->'weights'->>0='0' then 'PERSONAL_B' else 'SHARED' end as mode
      from private.active_transaction_obligation_links l join private.obligation_components c on c.household_id=t.household_id and c.obligation_id=l.obligation_id
      where l.transaction_id=t.id and c.kind<>'DISCOUNT') policies) responsibility on true;

create or replace function private.check_transaction_links() returns trigger
language plpgsql security definer set search_path='' as $$
declare ids uuid[];item uuid;amount bigint;linked bigint;
begin
  if tg_table_name='bank_transactions' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.transaction_id end,case when tg_op<>'DELETE' then new.transaction_id end];end if;
  for item in select distinct unnest(ids) loop
    select cents into amount from private.bank_transactions where id=item;
    if found then
      select coalesce(sum(cents),0) into linked from private.active_transaction_obligation_links where transaction_id=item;
      if (amount is null and linked>0) or linked>amount then raise exception 'Vínculos excedem movimento' using errcode='23514';end if;
    end if;
  end loop;
  return null;
end;
$$;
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
  for link in select l.obligation_id,l.cents,o.total_cents,o.snapshot,c.kind,c.description from private.active_transaction_obligation_links l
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
create or replace function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare b private.import_batches;ids uuid[];versions integer[];blocked jsonb;
begin
  select * into b from private.import_batches where id=p_batch and household_id=p_household;
  if not found then raise exception 'Lote indisponível' using errcode='42501';end if;
  select coalesce(array_agg(t.id order by t.id),'{}'),coalesce(array_agg(t.version order by t.id),'{}') into ids,versions from private.bank_transactions t
    where t.household_id=p_household and t.import_batch_id=b.id and t.import_undone_at is null;
  if exists(select 1 from private.bank_transactions t join public.period_closures c on c.household_id=t.household_id and c.period=t.period and c.reopened_at is null where t.household_id=p_household and t.id=any(ids)) then
    blocked:=jsonb_build_object('code','PERIOD_CLOSED','reason','Reabra a competência antes de desfazer a importação.');
  elsif exists(select 1 from private.active_transaction_obligation_links where household_id=p_household and transaction_id=any(ids))
    or exists(select 1 from private.payments where household_id=p_household and transaction_id=any(ids) and status<>'REVERSED')
    or exists(select 1 from private.import_rows r join private.import_batches other on other.household_id=r.household_id and other.id=r.batch_id where r.household_id=p_household and r.transaction_id=any(ids) and other.id<>b.id and other.state<>'UNDONE') then
    blocked:=jsonb_build_object('code','VALIDATION_ERROR','reason','Desfaça primeiro os vínculos, pagamentos e outros lotes que usam esta origem.');end if;
  return jsonb_build_object('approval',jsonb_build_object('batchId',b.id,'version',b.version,'transactionIds',to_jsonb(ids),'transactionVersions',to_jsonb(versions)),'rows',cardinality(ids),'blocked',blocked);
end;
$$;
create or replace function private.plan_transaction_classification(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare item jsonb;movement private.bank_transactions;account private.accounts;obligation private.obligations;approved jsonb;comp jsonb;components jsonb;
  records jsonb:='[]';category uuid;operator_id uuid;component_category uuid;link_count integer;linked_id uuid;linked_version integer;purchase jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'records') is distinct from 'array'
    or coalesce(p_payload->>'economicType','') not in('INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE')
    or jsonb_typeof(p_payload->'categoryId') is null or jsonb_typeof(p_payload->'categoryId') not in('string','null')
    or jsonb_typeof(p_payload->'operatorId') is null or jsonb_typeof(p_payload->'operatorId') not in('string','null') then
    raise exception 'Classificação inválida' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'records') not between 1 and 50 or
    (select count(distinct value->>'id') from jsonb_array_elements(p_payload->'records'))<>jsonb_array_length(p_payload->'records') then
    raise exception 'Selecione de um a cinquenta movimentos distintos' using errcode='22023';end if;
  category:=(p_payload->>'categoryId')::uuid;operator_id:=(p_payload->>'operatorId')::uuid;
  if category is not null then
    if not exists(select 1 from private.categories where household_id=p_household and id=category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
    if exists(select 1 from private.categories where id=category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
  end if;
  if operator_id is not null and not exists(select 1 from public.household_members where household_id=p_household and id=operator_id and active) then
    raise exception 'Responsável indisponível' using errcode='42501';end if;
  for item in select value from jsonb_array_elements(p_payload->'records') loop
    if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'id') is distinct from 'string'
      or jsonb_typeof(item->'version') is distinct from 'number' or coalesce(item->>'version','')!~'^[1-9][0-9]{0,9}$'
      or jsonb_typeof(item->'purchase') is null or jsonb_typeof(item->'purchase') not in('object','null')
      or jsonb_typeof(item->'obligationId') is null or jsonb_typeof(item->'obligationId') not in('string','null')
      or jsonb_typeof(item->'obligationVersion') is null or jsonb_typeof(item->'obligationVersion') not in('number','null') then
      raise exception 'Seleção inválida' using errcode='22023';end if;
    select * into movement from private.bank_transactions where household_id=p_household and id=(item->>'id')::uuid;
    if not found or movement.import_undone_at is not null then raise exception 'Movimento indisponível' using errcode='42501';end if;
    if movement.version<>(item->>'version')::integer then raise exception 'Movimento alterado' using errcode='40001';end if;
    if movement.cents is null or movement.cents<=0 then raise exception 'Valor BRL precisa de confirmação' using errcode='22023';end if;
    if exists(select 1 from public.period_closures where household_id=p_household and period=movement.period and reopened_at is null) then
      raise exception 'Competência de caixa fechada' using errcode='P0002';end if;
    select * into account from private.accounts where id=movement.account_id;
    if (account.type='CREDIT_CARD' and p_payload->>'economicType' in('INCOME','LOAN_RECEIPT','LOAN_REPAYMENT','COUPLE_SETTLEMENT'))
      or (p_payload->>'economicType' in('INCOME','LOAN_RECEIPT','REFUND') and movement.direction<>'IN')
      or (p_payload->>'economicType' in('EXPENSE','FEE','LOAN_REPAYMENT') and movement.direction<>'OUT')
      or (p_payload->>'economicType'='CARD_PAYMENT' and movement.direction<>case when account.type='CREDIT_CARD' then 'IN' else 'OUT' end) then
      raise exception 'Tipo econômico incompatível com conta e direção' using errcode='22023';end if;
    approved:=null;linked_id:=null;linked_version:=null;
    select count(*) into link_count from private.active_transaction_obligation_links where transaction_id=movement.id;
    if link_count>0 then
      if item->>'purchase' is not null or item->>'obligationId' is not null or item->>'obligationVersion' is not null
        or p_payload->>'economicType' not in('EXPENSE','FEE')
        or (movement.economic_type<>'UNCLASSIFIED' and movement.economic_type is distinct from p_payload->>'economicType')
        or (movement.category_id is not null and movement.category_id is distinct from category) then
        raise exception 'Preserve a base financeira aprovada' using errcode='22023';end if;
      if exists(select 1 from private.active_transaction_obligation_links l join private.obligations o on o.id=l.obligation_id
        join public.period_closures c on c.household_id=o.household_id and c.period=o.period and c.reopened_at is null where l.transaction_id=movement.id) then
        raise exception 'Competência vinculada fechada' using errcode='P0002';end if;
      if link_count=1 then
        select o.* into obligation from private.active_transaction_obligation_links l join private.obligations o on o.id=l.obligation_id where l.transaction_id=movement.id;
        approved:=obligation.snapshot;linked_id:=obligation.id;linked_version:=obligation.version;
      end if;
    elsif p_payload->>'economicType' in('EXPENSE','FEE') then
      if exists(select 1 from private.payments where transaction_id=movement.id and status<>'REVERSED') then
        raise exception 'Pagamento existente deve ser preservado' using errcode='22023';end if;
      if item->>'obligationId' is not null then
        if item->>'purchase' is not null or jsonb_typeof(item->'obligationVersion') is distinct from 'number'
          or coalesce(item->>'obligationVersion','')!~'^[1-9][0-9]{0,9}$' then raise exception 'Vínculo inválido' using errcode='22023';end if;
        select * into obligation from private.obligations o where household_id=p_household and id=(item->>'obligationId')::uuid and not exists(select 1 from private.classification_rule_applications a where a.generated_obligation_id=o.id and a.state='UNDONE');
        if not found then raise exception 'Obrigação indisponível' using errcode='42501';end if;
        if obligation.version<>(item->>'obligationVersion')::integer then raise exception 'Obrigação alterada' using errcode='40001';end if;
        if exists(select 1 from public.period_closures where household_id=p_household and period=obligation.period and reopened_at is null) then
          raise exception 'Competência vinculada fechada' using errcode='P0002';end if;
        if movement.cents>obligation.total_cents then raise exception 'Vínculo excede obrigação' using errcode='22023';end if;
        approved:=obligation.snapshot;linked_id:=obligation.id;linked_version:=obligation.version;
      else
        if item->>'purchase' is null or item->>'obligationVersion' is not null then raise exception 'Informe componentes ou obrigação existente' using errcode='22023';end if;
        purchase:=item->'purchase';approved:=private.approve_purchase(p_household,purchase);
        if (approved->>'total')::bigint<>movement.cents then raise exception 'Componentes devem somar movimento' using errcode='22023';end if;
        if exists(select 1 from public.period_closures where household_id=p_household and period=(approved->>'period')::date and reopened_at is null) then
          raise exception 'Competência de consumo fechada' using errcode='P0002';end if;
        components:='[]';
        for comp in select value from jsonb_array_elements(purchase->'components') with ordinality c(value,position) order by position loop
          if comp ? 'categoryId' and jsonb_typeof(comp->'categoryId') not in('string','null') then raise exception 'Categoria inválida' using errcode='22023';end if;
          component_category:=coalesce((comp->>'categoryId')::uuid,category);
          if component_category is not null then
            if not exists(select 1 from private.categories where household_id=p_household and id=component_category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
            if exists(select 1 from private.categories where id=component_category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
          end if;
          components:=components||jsonb_build_array((approved->'components'->jsonb_array_length(components))||jsonb_build_object('categoryId',component_category));
        end loop;
        approved:=jsonb_set(approved,'{components}',components);
      end if;
    elsif item->>'purchase' is not null or item->>'obligationId' is not null or item->>'obligationVersion' is not null then
      raise exception 'Movimento não representa novo consumo' using errcode='22023';
    end if;
    records:=records||jsonb_build_array(jsonb_build_object('id',movement.id,'version',movement.version,'description',movement.original_description,'cents',movement.cents::text,
      'direction',movement.direction,'source',movement.source,'status',movement.status,
      'before',jsonb_build_object('economicType',movement.economic_type,'categoryId',movement.category_id,'operatorId',movement.operational_member_id,'reviewState',movement.review_state),
      'after',jsonb_build_object('economicType',p_payload->>'economicType','categoryId',category,'operatorId',operator_id,'reviewState','CONFIRMED'),
      'purchase',approved,'obligationId',linked_id,'obligationVersion',linked_version));
  end loop;
  return jsonb_build_object('records',records,'count',jsonb_array_length(records));
end;
$$;
create or replace function private.approve_manual_entry(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare account private.accounts; category private.categories; obligation private.obligations; payer uuid; operator_id uuid; category_id uuid; obligation_id uuid; date date; field text; incoming boolean; outgoing boolean; card boolean;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'accountId') is distinct from 'string'
    or jsonb_typeof(p_payload->'date') is distinct from 'string' or p_payload->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'description') is distinct from 'string' or length(btrim(p_payload->>'description')) not between 3 and 200
    or jsonb_typeof(p_payload->'cents') is distinct from 'string' or p_payload->>'cents' !~ '^[1-9][0-9]{0,14}$'
    or coalesce(p_payload->>'direction','') not in ('IN','OUT')
    or coalesce(p_payload->>'economicType','') not in ('UNCLASSIFIED','INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE') then raise exception 'Movimento inválido' using errcode='22023'; end if;
  foreach field in array array['payerId','operatorId','categoryId','obligationId'] loop
    if jsonb_typeof(p_payload->field) is null or jsonb_typeof(p_payload->field) not in ('string','null') then raise exception 'Atribuição inválida' using errcode='22023'; end if;
  end loop;
  date:=(p_payload->>'date')::date;
  if date not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023'; end if;
  payer:=(p_payload->>'payerId')::uuid;operator_id:=(p_payload->>'operatorId')::uuid;category_id:=(p_payload->>'categoryId')::uuid;obligation_id:=(p_payload->>'obligationId')::uuid;
  select * into account from private.accounts where household_id=p_household and id=(p_payload->>'accountId')::uuid;
  if not found then raise exception 'Conta indisponível' using errcode='42501'; end if;
  if (payer is not null and not exists(select 1 from public.household_members where household_id=p_household and id=payer and active))
    or (operator_id is not null and not exists(select 1 from public.household_members where household_id=p_household and id=operator_id and active)) then raise exception 'Integrante indisponível' using errcode='42501'; end if;
  if category_id is not null then
    select * into category from private.categories where household_id=p_household and id=category_id;
    if not found then raise exception 'Categoria indisponível' using errcode='42501'; end if;
    if category.archived then raise exception 'Categoria arquivada' using errcode='22023'; end if;
  end if;
  card:=account.type='CREDIT_CARD';
  if card and (payer is not null or p_payload->>'economicType' in ('INCOME','LOAN_RECEIPT','LOAN_REPAYMENT','COUPLE_SETTLEMENT')) then raise exception 'Cartão não representa desembolso' using errcode='22023'; end if;
  incoming:=p_payload->>'economicType' in ('INCOME','LOAN_RECEIPT','REFUND') or (card and p_payload->>'economicType'='CARD_PAYMENT');
  outgoing:=p_payload->>'economicType' in ('EXPENSE','FEE','LOAN_REPAYMENT') or (not card and p_payload->>'economicType'='CARD_PAYMENT');
  if (incoming and p_payload->>'direction'<>'IN') or (outgoing and p_payload->>'direction'<>'OUT') then raise exception 'Direção incompatível' using errcode='22023'; end if;
  if not card and p_payload->>'direction'='OUT' and p_payload->>'economicType' in ('EXPENSE','FEE','CARD_PAYMENT','LOAN_REPAYMENT','COUPLE_SETTLEMENT') and payer is null then raise exception 'Informe pagador' using errcode='22023'; end if;
  if obligation_id is not null then
    if p_payload->>'economicType' not in ('EXPENSE','FEE') then raise exception 'Vínculo incompatível' using errcode='22023'; end if;
    select * into obligation from private.obligations o where household_id=p_household and id=obligation_id and not exists(select 1 from private.classification_rule_applications a where a.generated_obligation_id=o.id and a.state='UNDONE');
    if not found then raise exception 'Obrigação indisponível' using errcode='42501'; end if;
    if (p_payload->>'cents')::bigint>obligation.total_cents then raise exception 'Valor excede obrigação' using errcode='22023'; end if;
    if exists(select 1 from public.period_closures where household_id=p_household and period=obligation.period and reopened_at is null) then raise exception 'Competência fechada' using errcode='P0002'; end if;
  end if;
  return jsonb_build_object('accountId',account.id,'date',date,'direction',p_payload->>'direction','cents',p_payload->>'cents','description',btrim(p_payload->>'description'),
    'economicType',p_payload->>'economicType','payerId',payer,'operatorId',operator_id,'categoryId',category_id,'obligationId',obligation_id);
end;
$$;
create constraint trigger rule_application_links_total after insert or update or delete on private.classification_rule_applications deferrable initially deferred for each row execute function private.check_transaction_links();
create function private.classification_metadata(p_movement private.bank_transactions) returns jsonb
language sql stable security invoker set search_path='' as $$select jsonb_build_object('economicType',p_movement.economic_type,'categoryId',p_movement.category_id,'operatorId',p_movement.operational_member_id,
  'reviewState',p_movement.review_state,'reviewedBy',p_movement.reviewed_by,'reviewedAt',p_movement.reviewed_at);$$;
create function private.classification_basis(p_movement private.bank_transactions) returns jsonb
language sql stable security invoker set search_path='' as $$select jsonb_build_array(p_movement.account_id,p_movement.civil_date,p_movement.cents::text,p_movement.direction,p_movement.source,p_movement.payer_id);$$;
revoke all on function private.classification_metadata(private.bank_transactions),private.classification_basis(private.bank_transactions) from public,anon,authenticated,service_role;
create function private.persist_transaction_classification(p_actor public.household_members,p_approved jsonb,p_reason text,p_correlation uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare item jsonb;purchase jsonb;comp jsonb;commitment_id uuid;obligation_id uuid;component_id uuid;generated uuid;position integer;i integer;before_data jsonb;after_data jsonb;basis jsonb;persisted jsonb:='[]';
begin
  for item in select value from jsonb_array_elements(p_approved->'records') loop
    generated:=null;
    select private.classification_metadata(t),private.classification_basis(t) into before_data,basis from private.bank_transactions t where t.id=(item->>'id')::uuid and t.household_id=p_actor.household_id;
    purchase:=item->'purchase';obligation_id:=(item->>'obligationId')::uuid;
    if item->'after'->>'economicType' in('EXPENSE','FEE') and not exists(select 1 from private.active_transaction_obligation_links where transaction_id=(item->>'id')::uuid) then
      if obligation_id is null then
        commitment_id:=gen_random_uuid();obligation_id:=gen_random_uuid();generated:=obligation_id;position:=0;
        insert into private.commitments(id,household_id,description) values(commitment_id,p_actor.household_id,purchase->>'description');
        insert into private.obligations(id,household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
          values(obligation_id,p_actor.household_id,commitment_id,1,(purchase->>'period')::date,(purchase->>'dueDate')::date,(purchase->>'total')::bigint,purchase);
        for comp in select value from jsonb_array_elements(purchase->'components') loop
          component_id:=gen_random_uuid();position:=position+1;
          insert into private.obligation_components(id,household_id,obligation_id,position,description,kind,cents,snapshot,category_id)
            values(component_id,p_actor.household_id,obligation_id,position,comp->>'description',comp->>'kind',(comp->>'signedCents')::bigint,comp,(comp->>'categoryId')::uuid);
          for i in 0..1 loop
            insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
              values(p_actor.household_id,component_id,(purchase->'members'->>i)::uuid,(comp->'snapshot'->'weights'->>i)::bigint,(comp->'shares'->>i)::bigint,comp->'snapshot');
          end loop;
        end loop;
      end if;
      insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents)
        values(p_actor.household_id,(item->>'id')::uuid,obligation_id,(item->>'cents')::bigint);
    end if;
    update private.bank_transactions set economic_type=item->'after'->>'economicType',category_id=(item->'after'->>'categoryId')::uuid,
      operational_member_id=(item->'after'->>'operatorId')::uuid,review_state='CONFIRMED',reviewed_by=p_actor.id,reviewed_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp()
      where household_id=p_actor.household_id and id=(item->>'id')::uuid;
    insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
      values(p_actor.household_id,p_actor.id,'transaction.classify',(item->>'id')::uuid,
        jsonb_build_object('before',item->'before','after',(item->'after')||jsonb_build_object('obligationId',obligation_id,'purchase',purchase)),btrim(p_reason),p_correlation);
    select private.classification_metadata(t) into after_data from private.bank_transactions t where t.id=(item->>'id')::uuid;
    persisted:=persisted||jsonb_build_array(jsonb_build_object('id',item->'id','before',before_data,'after',after_data,'basis',basis,'generatedObligationId',generated,'purchase',purchase));
  end loop;
  return persisted;
end;
$$;
revoke all on function private.persist_transaction_classification(public.household_members,jsonb,text,uuid) from public,anon,authenticated,service_role;
create or replace function public.classify_transactions(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;correlation uuid:=gen_random_uuid();failure text;fingerprint text;approved jsonb;result jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';
  elsif p_version is distinct from 0 then failure:='VERSION_CONFLICT';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='classify_transactions' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  approved:=private.plan_transaction_classification(actor.household_id,p_payload);
  if approved is distinct from p_preview then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A prévia mudou. Revise novamente antes de confirmar.','correlationId',correlation);end if;
  perform private.persist_transaction_classification(actor,approved,p_reason,correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('count',approved->'count','ids',(select jsonb_agg(value->'id') from jsonb_array_elements(approved->'records'))),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'classify_transactions',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Movimento ou atribuição indisponível nesta família.','correlationId',correlation);
  when serialization_failure then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Os dados mudaram. Atualize a prévia sem perder sua edição.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Competência fechada. Preserve a base e registre um ajuste em período aberto.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, vínculos, categoria e responsabilidade.','correlationId',correlation);
end;
$$;

create function private.evaluate_classification_rules(p_household uuid,p_ids uuid[]) returns void
language plpgsql security invoker set search_path='' as $$
declare movement private.bank_transactions;rule private.classification_rules;actor public.household_members;movement_id uuid;candidates jsonb;payload jsonb;approved jsonb;persisted jsonb;item jsonb;reason text;correlation uuid;
begin
  for movement_id in select distinct unnest(p_ids) loop
    select t.* into movement from private.bank_transactions t where t.household_id=p_household and t.id=movement_id and t.rules_evaluated_at is null for update;
    if not found then continue;end if;
    update private.bank_transactions t set rules_evaluated_at=clock_timestamp() where t.id=movement.id;
    if movement.review_state<>'UNREVIEWED' or movement.economic_type<>'UNCLASSIFIED' then continue;end if;
    candidates:=private.classification_rule_candidates(p_household,movement);
    if jsonb_array_length(candidates)=0 then continue;end if;
    reason:='SUGGESTION';rule:=null;
    if jsonb_array_length(candidates)>1 then reason:='TIE';
    else select r.* into rule from private.classification_rules r where r.id=(candidates->0->>'id')::uuid;end if;
    if private.classification_origin_pending(movement) then reason:='ORIGIN_REVIEW';end if;
    if reason='SUGGESTION' and rule.mode='AUTO' and movement.created_at>=rule.auto_since then
      begin
        select m.* into actor from public.household_members m join public.households h on h.id=m.household_id
          join auth.users u on u.id=m.user_id join private.allowed_identities a on a.household_id=m.household_id and a.email=lower(u.email) and a.enabled
          where m.id=rule.created_by and m.household_id=p_household and m.active and u.email_confirmed_at is not null
            and m.shared_policy_accepted_at is not null and m.accepted_policy_version=h.shared_policy_version;
        if not found then raise exception 'Autorização da regra indisponível' using errcode='42501';end if;
        payload:=private.classification_rule_payload(p_household,rule,jsonb_build_array(jsonb_build_object('id',movement.id,'version',movement.version)));
        approved:=private.plan_transaction_classification(p_household,payload);correlation:=gen_random_uuid();
        persisted:=private.persist_transaction_classification(actor,approved,'Aplicação automática autorizada da regra local',correlation);item:=persisted->0;
        insert into private.classification_rule_applications(household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,candidates,generated_obligation_id,before_data,after_data,basis,purchase)
          values(p_household,movement.id,rule.id,rule.version,'APPLIED','APPLIED',private.classification_rule_snapshot(rule),candidates,(item->>'generatedObligationId')::uuid,item->'before',item->'after',item->'basis',item->'purchase');
        continue;
      exception when sqlstate 'P0010' then reason:='INCOME_REQUIRED';
        when data_exception or check_violation or not_null_violation or foreign_key_violation or insufficient_privilege or no_data_found or serialization_failure then reason:='INVALID_ACTION';
      end;
    end if;
    insert into private.classification_rule_applications(household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,candidates)
      values(p_household,movement.id,rule.id,rule.version,'SUGGESTED',reason,case when rule.id is not null then private.classification_rule_snapshot(rule) end,candidates);
  end loop;
end;
$$;
revoke all on function private.evaluate_classification_rules(uuid,uuid[]) from public,anon,authenticated,service_role;

create function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare application private.classification_rule_applications;movement private.bank_transactions;obligation private.obligations;
begin
  select * into application from private.classification_rule_applications where household_id=p_household and id=p_id;
  if not found then raise exception 'Aplicação indisponível' using errcode='42501';end if;
  if application.state<>'APPLIED' then raise exception 'Aplicação já mudou' using errcode='40001';end if;
  select * into movement from private.bank_transactions where household_id=p_household and id=application.transaction_id;
  if private.classification_metadata(movement) is distinct from application.after_data or private.classification_basis(movement) is distinct from application.basis
    or private.classification_origin_pending(movement) then raise exception 'A origem foi editada ou exige revisão' using errcode='40001';end if;
  if exists(select 1 from public.period_closures where household_id=p_household and period=movement.period and reopened_at is null) then raise exception 'Caixa fechado' using errcode='P0002';end if;
  if exists(select 1 from private.payments where household_id=p_household and transaction_id=movement.id and status<>'REVERSED') then raise exception 'Pagamento ativo' using errcode='22023';end if;
  if application.generated_obligation_id is not null then
    select * into obligation from private.obligations where household_id=p_household and id=application.generated_obligation_id;
    if obligation.version<>1 or obligation.snapshot is distinct from application.purchase
      or exists(select 1 from private.active_transaction_obligation_links where obligation_id=obligation.id and transaction_id<>movement.id)
      or exists(select 1 from private.payment_allocations a join private.payments p on p.id=a.payment_id and p.version=a.payment_version where a.household_id=p_household and a.obligation_id=obligation.id and p.status<>'REVERSED') then
      raise exception 'Base já utilizada ou editada' using errcode='22023';end if;
    if exists(select 1 from public.period_closures where household_id=p_household and period=obligation.period and reopened_at is null) then raise exception 'Consumo fechado' using errcode='P0002';end if;
  end if;
  return jsonb_build_object('id',application.id,'version',application.version,'transactionId',movement.id,'transactionVersion',movement.version,
    'description',movement.original_description,'cents',movement.cents::text,'before',private.classification_metadata(movement),'after',application.before_data,
    'generatedObligationId',application.generated_obligation_id,'purchase',application.purchase);
end;
$$;
revoke all on function private.rule_undo_preview(uuid,uuid) from public,anon,authenticated,service_role;

create function public.preview_undo_classification_rule_application(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  return jsonb_build_object('ok',true,'data',private.rule_undo_preview(actor.household_id,p_id),'version',1,'correlationId',correlation);
exception when insufficient_privilege or serialization_failure or no_data_found or data_exception or check_violation then
  failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Não é possível desfazer esta aplicação sem preservar as alterações posteriores.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_undo_classification_rule_application(uuid) from public,anon;
grant execute on function public.preview_undo_classification_rule_application(uuid) to authenticated;

create function public.undo_classification_rule_application(p_id uuid,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;application private.classification_rule_applications;saved private.operation_keys;approved jsonb;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='undo_classification_rule_application' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
  approved:=private.rule_undo_preview(actor.household_id,p_id);
  if approved->>'version' is distinct from p_version::text or approved is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001';end if;
  select * into application from private.classification_rule_applications where id=p_id;
  update private.classification_rule_applications set state='UNDONE',undone_at=clock_timestamp(),version=version+1 where id=p_id;
  update private.bank_transactions set economic_type=application.before_data->>'economicType',category_id=(application.before_data->>'categoryId')::uuid,
    operational_member_id=(application.before_data->>'operatorId')::uuid,review_state=application.before_data->>'reviewState',reviewed_by=(application.before_data->>'reviewedBy')::uuid,
    reviewed_at=(application.before_data->>'reviewedAt')::timestamptz,version=version+1,updated_at=clock_timestamp() where id=application.transaction_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'classification_rule.undo',application.transaction_id,jsonb_build_object('before',approved->'before','after',approved->'after','applicationId',application.id,'cancelledObligationId',application.generated_obligation_id),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',p_id,'transactionId',application.transaction_id),'version',application.version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'undo_classification_rule_application',p_key,fingerprint,result);return result;
exception when insufficient_privilege or foreign_key_violation or serialization_failure or no_data_found or assert_failure or data_exception or check_violation or not_null_violation then
  failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Atualize a prévia antes de desfazer a regra.','correlationId',correlation);
end;
$$;
revoke all on function public.undo_classification_rule_application(uuid,jsonb,integer,uuid,text) from public,anon;
grant execute on function public.undo_classification_rule_application(uuid,jsonb,integer,uuid,text) to authenticated;

alter function public.record_manual_entry(jsonb,integer,uuid,text) set schema private;
alter function private.record_manual_entry(jsonb,integer,uuid,text) rename to record_manual_entry_data_core;
revoke all on function private.record_manual_entry_data_core(jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
create function public.record_manual_entry(p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;household uuid;created_id uuid;
begin
  result:=private.record_manual_entry_data_core(p_payload,p_version,p_key,p_reason);
  if result->>'ok'='true' then
    created_id:=(result->'data'->>'id')::uuid;select household_id into household from private.bank_transactions where id=created_id;
    perform private.evaluate_classification_rules(household,array[created_id]);
  end if;
  return result;
end;
$$;
revoke all on function public.record_manual_entry(jsonb,integer,uuid,text) from public,anon;
grant execute on function public.record_manual_entry(jsonb,integer,uuid,text) to authenticated;

alter function private.import_connection_batch_core(public.household_members,jsonb,integer,uuid,text) rename to import_connection_batch_data_core;
revoke all on function private.import_connection_batch_data_core(public.household_members,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
create function private.import_connection_batch_core(p_actor public.household_members,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb;entry jsonb;ids uuid[];movement_id uuid;
begin
  for entry in select value from jsonb_array_elements(p_payload->'transactions') loop
    if jsonb_path_exists(entry,'$.**.documentNumber') or entry ? 'paymentData' or entry ? 'counterpartyDocument'
      or (entry->>'counterpartyKey' is not null and entry->>'counterpartyKey'!~'^[a-f0-9]{64}$') then
      return private.sync_error('VALIDATION_ERROR','Metadados de contraparte inválidos.');end if;
  end loop;
  result:=private.import_connection_batch_data_core(p_actor,p_payload,p_version,p_key,p_reason);
  if result->>'ok'='true' then
    ids:='{}';
    for entry in select value from jsonb_array_elements(p_payload->'transactions') loop
      select r.transaction_id into movement_id from private.external_transaction_refs r where r.account_ref_id=(p_payload->>'aliasId')::uuid and r.household_id=p_actor.household_id and r.external_id=entry->>'externalId';
      update private.bank_transactions set counterparty_key=entry->>'counterpartyKey' where id=movement_id and household_id=p_actor.household_id and rules_evaluated_at is null;
      ids:=array_append(ids,movement_id);
    end loop;
    perform private.evaluate_classification_rules(p_actor.household_id,ids);
  end if;
  return result;
end;
$$;
revoke all on function private.import_connection_batch_core(public.household_members,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;

alter function public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) set schema private;
alter function private.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) rename to commit_file_import_batch_data_core;
revoke all on function private.commit_file_import_batch_data_core(uuid,text,jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
create function public.commit_file_import_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_approved jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;household uuid;ids uuid[];
begin
  result:=private.commit_file_import_batch_data_core(p_actor_user_id,p_session_aal,p_payload,p_approved,p_version,p_key,p_reason);
  if result->>'ok'='true' then
    select household_id into household from private.import_batches where id=(result->'data'->>'batchId')::uuid;
    select array_agg(distinct r.transaction_id) into ids from private.import_rows r where r.batch_id=(result->'data'->>'batchId')::uuid
      and r.ordinal>=(p_payload->>'startOrdinal')::integer and r.ordinal<(p_payload->>'startOrdinal')::integer+jsonb_array_length(p_payload->'rows');
    perform private.evaluate_classification_rules(household,ids);
  end if;
  return result;
end;
$$;
revoke all on function public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) to service_role;
