-- Migração 0054: Autorização Android simplificada sem MFA TOTP (aal1)
-- Preserva allowlist (private.allowed_identities), bloqueio de autocadastro público por e-mail,
-- RLS por família (household_id), aceite da política compartilhada, CAS e auditoria append-only.

create or replace function private.before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when event->'user'->'app_metadata'->>'provider'='google'
    and exists(select 1 from private.allowed_identities where email=lower(btrim(event->'user'->>'email')) and enabled)
  then '{}'::jsonb else '{"error":{"http_code":403,"message":"Acesso não autorizado."}}'::jsonb end;
$$;

create or replace function private.link_authorized_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare identity private.allowed_identities;
begin
  if new.email_confirmed_at is null or coalesce(new.raw_app_meta_data->>'provider','') not in ('email','google') then return new; end if;
  select * into identity from private.allowed_identities where email=lower(new.email) and enabled;
  if not found then return new; end if;
  perform 1 from public.households where id=identity.household_id for update;
  insert into public.profiles(auth_user_id,display_name)
    values(new.id,left(coalesce(nullif(new.raw_user_meta_data->>'name',''),'Integrante'),100)) on conflict do nothing;
  insert into public.household_members(household_id,user_id,member_order,role)
    values(identity.household_id,new.id,identity.member_order,identity.role) on conflict(user_id) do nothing;
  return new;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('financial-evidence', 'financial-evidence', false, 5242880, array['application/pdf','image/jpeg','image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['application/pdf','image/jpeg','image/png'];
CREATE OR REPLACE FUNCTION private.connection_actor(p_user uuid, p_aal text, p_slot text DEFAULT NULL::text)
 RETURNS household_members
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare actor public.household_members;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501';end if;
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
$function$
;

CREATE OR REPLACE FUNCTION private.duplicate_actor()
 RETURNS household_members
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor public.household_members;
begin
 select * into actor from public.household_members where user_id=(select auth.uid()) and active;
 if not found or not private.is_member(actor.household_id,false) then raise exception 'Família indisponível' using errcode='42501';end if;
 if not private.financial_member(actor.household_id) then raise exception 'Aceite indisponível' using errcode='42501';end if;
 return actor;
end;$function$
;

CREATE OR REPLACE FUNCTION private.is_member(p_household uuid, p_require_aal2 boolean DEFAULT true)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.household_members m
    join auth.users u on u.id=m.user_id
    join private.allowed_identities a on a.household_id=m.household_id and a.email=lower(u.email) and a.enabled
    where m.household_id=p_household and m.user_id=(select auth.uid()) and m.active
      and u.email_confirmed_at is not null
  );
$function$
;

CREATE OR REPLACE FUNCTION private.record_manual_entry_data_core(p_payload jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb; approved jsonb; created uuid:=gen_random_uuid();
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is distinct from 0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='record_manual_entry' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  approved:=private.approve_manual_entry(actor.household_id,p_payload);
  insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,category_id,payer_id,operational_member_id,reported_by)
    values(created,actor.household_id,(approved->>'accountId')::uuid,approved->>'date',(approved->>'date')::date,approved->>'description',(approved->>'cents')::bigint,
      approved->>'direction',approved->>'economicType',(approved->>'categoryId')::uuid,(approved->>'payerId')::uuid,(approved->>'operatorId')::uuid,actor.id);
  if approved->>'obligationId' is not null then
    insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents) values(actor.household_id,created,(approved->>'obligationId')::uuid,(approved->>'cents')::bigint);
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'transaction.manual',created,jsonb_build_object('before',null,'after',approved||jsonb_build_object('status','PENDING','source','MANUAL')),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'record_manual_entry',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise tipo econômico, direção, pagador e categoria ativa.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Uma conta, integrante, categoria ou obrigação está indisponível nesta família.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Competência fechada. Preserve o histórico e registre o ajuste em período aberto.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION private.reverse_payment_before_card_bills(p_id uuid, p_date text, p_version integer, p_key uuid, p_reason text, p_preview jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;payment private.payments;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;plan jsonb;
  posting date;generation integer;credit_a bigint:=0;credit_b bigint:=0;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_id is null or p_key is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or p_date is null or p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a data, o motivo e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest((case when p_preview is null then jsonb_build_array(p_id,p_date,p_version,p_reason) else jsonb_build_array(p_id,p_date,p_version,p_reason,p_preview) end)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='reverse_payment' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  select * into payment from private.payments p where p.household_id=actor.household_id and p.id=p_id;
  if not found then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);end if;
  if payment.version<>p_version then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','O pagamento mudou. Atualize antes de reverter.','correlationId',correlation);end if;
  if payment.status='REVERSED' then raise exception 'Pagamento já revertido' using errcode='22023';end if;
  posting:=p_date::date;
  if posting not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023';end if;
  if exists(select 1 from public.period_closures c where c.household_id=actor.household_id and c.period=make_date(extract(year from posting)::int,extract(month from posting)::int,1) and c.reopened_at is null) then
    return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data de reversão em competência aberta.','correlationId',correlation);end if;
  if p_preview is not null then
    plan:=private.payment_reversal_plan(actor.household_id,p_id,p_date,p_version);
    if plan is distinct from p_preview then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A projeção mudou. Revise novamente antes de reverter.','correlationId',correlation);end if;
  end if;
  generation:=payment.version+1;
  if payment.status='CONFIRMED' then
    select coalesce(sum(-s.cents) filter(where s.member_id=payment.member_a),0)::bigint,coalesce(sum(-s.cents) filter(where s.member_id=payment.member_b),0)::bigint into credit_a,credit_b
      from private.settlement_postings s where s.payment_id=payment.id and s.payment_version=payment.version and s.kind='APPLY';
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
      select household_id,payment_id,generation,member_id,-cents,posting,'REVERSE',id from private.settlement_postings
      where payment_id=payment.id and payment_version=payment.version and kind='APPLY';
  end if;
  update private.payments set status='REVERSED',version=generation,posting_date=posting,updated_at=now() where id=p_id and household_id=actor.household_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'payment.reverse',p_id,jsonb_build_object('before',jsonb_build_object('status',payment.status,'version',payment.version),
      'after',jsonb_build_object('paymentId',p_id,'transactionId',payment.transaction_id,'status','REVERSED','version',generation,'amount',payment.amount_cents::text,'date',posting,
        'members',jsonb_build_array(payment.member_a,payment.member_b),'credits',jsonb_build_array(credit_a::text,credit_b::text))),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',p_id),'version',generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'reverse_payment',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise a reversão e preserve o snapshot original.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accept_opening_balance(p_id uuid, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;entry private.opening_balances;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;previous jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_id is null or p_key is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise o motivo e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='accept_opening_balance' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  select * into entry from private.opening_balances where id=p_id and household_id=actor.household_id;
  if not found or actor.id=entry.proposed_by or actor.id not in(entry.member_a,entry.member_b) then
    return jsonb_build_object('ok',false,'code','FORBIDDEN','message','O outro integrante deve aceitar o saldo inicial.','correlationId',correlation);end if;
  if entry.version<>p_version or entry.status<>'PENDING' then
    return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','O saldo inicial mudou. Atualize antes de aceitar.','correlationId',correlation);end if;
  if exists(select 1 from public.period_closures where household_id=actor.household_id and period=make_date(extract(year from entry.as_of)::int,extract(month from entry.as_of)::int,1) and reopened_at is null) then
    return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','A competência do saldo inicial foi fechada.','correlationId',correlation);end if;
  previous:=private.opening_snapshot(entry);
  update private.opening_balances set status='CONFIRMED',accepted_by=actor.id,accepted_at=now(),version=2,updated_at=now() where id=p_id and household_id=actor.household_id returning * into entry;
  insert into private.settlement_postings(household_id,opening_id,opening_version,member_id,cents,posting_date,kind)
    values(entry.household_id,entry.id,2,entry.member_a,entry.credit_a_cents,entry.as_of,'APPLY'),(entry.household_id,entry.id,2,entry.member_b,-entry.credit_a_cents,entry.as_of,'APPLY');
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'opening.accept',entry.id,jsonb_build_object('before',previous,'after',private.opening_snapshot(entry)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',entry.id),'version',entry.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'accept_opening_balance',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Não foi possível aceitar o saldo inicial.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.apply_classification_rule(p_rule_id uuid, p_records jsonb, p_preview jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;rule private.classification_rules;saved private.operation_keys;fingerprint text;payload jsonb;approved jsonb;expected jsonb;persisted jsonb;item jsonb;created uuid;ids jsonb:='[]';application_ids jsonb:='[]';result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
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
$function$
;

CREATE OR REPLACE FUNCTION public.classify_transactions(p_payload jsonb, p_preview jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;saved private.operation_keys;correlation uuid:=gen_random_uuid();failure text;fingerprint text;approved jsonb;result jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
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
$function$
;

CREATE OR REPLACE FUNCTION public.create_category(p_payload jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb; created uuid:=gen_random_uuid();
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is distinct from 0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='create_category' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'name') is distinct from 'string'
    or length(btrim(p_payload->>'name')) not between 1 and 100 or coalesce(p_payload->>'kind','') not in ('INCOME','CONSUMPTION','FINANCING','UNDECOMPOSED') then raise exception 'Categoria inválida' using errcode='22023'; end if;
  insert into private.categories(id,household_id,name,kind) values(created,actor.household_id,btrim(p_payload->>'name'),p_payload->>'kind');
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'category.create',created,jsonb_build_object('before',null,'after',jsonb_build_object('name',btrim(p_payload->>'name'),'kind',p_payload->>'kind','archived',false)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'create_category',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise nome e tipo da categoria.','correlationId',correlation);
  when unique_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Já existe uma categoria com esse nome.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.create_commitment(p_payload jsonb, p_preview jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text;
  approved jsonb; result jsonb; commitment_id uuid:=gen_random_uuid(); obligation_id uuid:=gen_random_uuid(); component_id uuid; comp jsonb; position integer:=0; i integer;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';
  elsif p_version is distinct from 0 then failure:='VERSION_CONFLICT'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  -- Compartilha o lock de renda/fechamento; a prévia é recalculada antes de gravar.
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='create_commitment' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  else
    approved:=private.approve_purchase(actor.household_id,p_payload);
    if exists(select 1 from public.period_closures where household_id=actor.household_id and period=(approved->>'period')::date and reopened_at is null) then failure:='PERIOD_CLOSED';
    elsif approved is distinct from p_preview then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message',case when failure='PERIOD_CLOSED' then 'Competência fechada. Registre em período aberto ou use o fluxo de reabertura.' else 'Os dados mudaram. Atualize a prévia antes de confirmar.' end,'correlationId',correlation); end if;
  insert into private.commitments(id,household_id,description) values(commitment_id,actor.household_id,approved->>'description');
  insert into private.obligations(id,household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
    values(obligation_id,actor.household_id,commitment_id,1,(approved->>'period')::date,(approved->>'dueDate')::date,(approved->>'total')::bigint,approved);
  for comp in select value from jsonb_array_elements(approved->'components') loop
    component_id:=gen_random_uuid();position:=position+1;
    insert into private.obligation_components(id,household_id,obligation_id,position,description,kind,cents,snapshot)
      values(component_id,actor.household_id,obligation_id,position,comp->>'description',comp->>'kind',(comp->>'signedCents')::bigint,comp);
    for i in 0..1 loop
      insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
        values(actor.household_id,component_id,(approved->'members'->>i)::uuid,(comp->'snapshot'->'weights'->>i)::bigint,(comp->'shares'->>i)::bigint,comp->'snapshot');
    end loop;
  end loop;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'commitment.create',obligation_id,jsonb_build_object('before',null,'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',obligation_id),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'create_commitment',p_key,fingerprint,result);
  return result;
exception when data_exception then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, os totais e as rendas da competência.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.create_manual_account(p_payload jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb; created uuid:=gen_random_uuid(); owner uuid;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is distinct from 0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='create_manual_account' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'name') is distinct from 'string'
    or length(btrim(p_payload->>'name')) not between 3 and 100 or coalesce(p_payload->>'type','') not in ('BANK','CASH','CREDIT_CARD')
    or coalesce(p_payload->>'ownership','') not in ('INDIVIDUAL','JOINT') or jsonb_typeof(p_payload->'ownerId') is null
    or jsonb_typeof(p_payload->'ownerId') not in ('string','null') then raise exception 'Conta inválida' using errcode='22023'; end if;
  owner:=(p_payload->>'ownerId')::uuid;
  if (p_payload->>'ownership'='JOINT') is distinct from (owner is null) then raise exception 'Titularidade inválida' using errcode='22023'; end if;
  if owner is not null and not exists(select 1 from public.household_members where household_id=actor.household_id and id=owner and active) then
    return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Titular indisponível nesta família.','correlationId',correlation); end if;
  insert into private.accounts(id,household_id,name,type,ownership,owner_id) values(created,actor.household_id,btrim(p_payload->>'name'),p_payload->>'type',p_payload->>'ownership',owner);
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'account.create',created,jsonb_build_object('before',null,'after',jsonb_build_object('name',btrim(p_payload->>'name'),'type',p_payload->>'type','ownership',p_payload->>'ownership','ownerId',owner)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'create_manual_account',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise nome, tipo e titularidade da conta.','correlationId',correlation);
  when unique_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Já existe uma conta com esse nome.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_classification_rule_application(p_rule_id uuid, p_records jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;rule private.classification_rules;payload jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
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
$function$
;

CREATE OR REPLACE FUNCTION public.preview_commitment(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members; failure text; correlation uuid:=gen_random_uuid(); approved jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN'; end if;
  if failure is null then
    approved:=private.approve_purchase(actor.household_id,p_payload);
    if exists(select 1 from public.period_closures where household_id=actor.household_id and period=(approved->>'period')::date and reopened_at is null) then failure:='PERIOD_CLOSED';
    else return jsonb_build_object('ok',true,'data',approved,'version',1,'correlationId',correlation); end if;
  end if;
  return jsonb_build_object('ok',false,'code',failure,'message',case when failure='PERIOD_CLOSED' then 'Competência fechada. Registre em período aberto ou use o fluxo de reabertura.' else 'Revise os dados e a segurança da sessão.' end,'correlationId',correlation);
exception when data_exception then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, os totais e as rendas da competência.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_payment_reversal(p_id uuid, p_date text, p_version integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;failure text;correlation uuid:=gen_random_uuid();plan jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  plan:=private.payment_reversal_plan(actor.household_id,p_id,p_date,p_version);
  return jsonb_build_object('ok',true,'data',plan,'version',p_version,'correlationId',correlation);
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise a data da reversão.','correlationId',correlation);
  when serialization_failure then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','O pagamento mudou. Atualize e revise novamente.','correlationId',correlation);
  when insufficient_privilege then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data em competência aberta.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_payment(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;plan jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Confira a segurança e o acesso da sessão.','correlationId',correlation);end if;
  plan:=private.plan_payment(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'data',plan,'version',greatest((plan->>'paymentVersion')::int,1),'correlationId',correlation);
exception when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise o movimento vinculado, as contribuições e a confirmação em espécie.','correlationId',correlation);
  when insufficient_privilege then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data de lançamento em competência aberta.','correlationId',correlation);
  when too_many_rows then return jsonb_build_object('ok',false,'code','ALLOCATION_EXCEEDS_BALANCE','message','O pagamento excede o saldo ainda aberto. Revise os pagamentos confirmados.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_transaction_classification(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  return jsonb_build_object('ok',true,'data',private.plan_transaction_classification(actor.household_id,p_payload),'version',1,'correlationId',correlation);
exception
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Movimento ou atribuição indisponível nesta família.','correlationId',correlation);
  when serialization_failure then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Os dados mudaram. Atualize a prévia sem perder sua edição.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Competência fechada. Preserve a base e registre um ajuste em período aberto.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, vínculos, categoria e responsabilidade.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_transfer_link(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  return jsonb_build_object('ok',true,'data',private.plan_transfer_link(actor.household_id,p_payload),'version',1,'correlationId',correlation);
exception when insufficient_privilege or serialization_failure or no_data_found or data_exception or check_violation then
  failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise as pontas, o propósito e as versões do vínculo.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_transfer_reversal(p_id uuid, p_version integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  return jsonb_build_object('ok',true,'data',private.plan_transfer_reversal(actor.household_id,p_id,p_version),'version',p_version,'correlationId',correlation);
exception when insufficient_privilege or serialization_failure or no_data_found or data_exception or check_violation then
  failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise o vínculo e suas dependências antes de reverter.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.propose_opening_balance(p_payload jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;entry private.opening_balances;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;
  people uuid[];posting date;a bigint;b bigint;n integer;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='propose_opening_balance' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  if p_version<>0 or exists(select 1 from private.opening_balances where household_id=actor.household_id and status<>'REVERSED') then
    return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Já existe um saldo inicial pendente ou confirmado. Atualize e revise.','correlationId',correlation);end if;
  if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'date') is distinct from 'string'
    or p_payload->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or jsonb_typeof(p_payload->'credits') is distinct from 'array' then raise exception 'Acordo inválido' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'credits')<>2 then raise exception 'Informe dois créditos' using errcode='22023';end if;
  for n in 0..1 loop
    if jsonb_typeof(p_payload->'credits'->n) is distinct from 'string' or p_payload->'credits'->>n !~ '^(0|-?[1-9][0-9]{0,14})$' then raise exception 'Crédito inválido' using errcode='22023';end if;
  end loop;
  posting:=(p_payload->>'date')::date;a:=(p_payload->'credits'->>0)::bigint;b:=(p_payload->'credits'->>1)::bigint;
  if a+b<>0 or posting not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Acordo não conserva valor' using errcode='22023';end if;
  if exists(select 1 from public.period_closures where household_id=actor.household_id and period=make_date(extract(year from posting)::int,extract(month from posting)::int,1) and reopened_at is null) then
    return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data em competência aberta.','correlationId',correlation);end if;
  select array_agg(id order by member_order) into people from public.household_members where household_id=actor.household_id and active;
  if coalesce(array_length(people,1),0)<>2 then raise exception 'Exige dois integrantes ativos' using errcode='22023';end if;
  insert into private.opening_balances(household_id,as_of,posting_date,credit_a_cents,member_a,member_b,proposed_by,status)
    values(actor.household_id,posting,posting,a,people[1],people[2],actor.id,'PENDING') returning * into entry;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'opening.propose',entry.id,jsonb_build_object('before',null,'after',private.opening_snapshot(entry)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',entry.id),'version',entry.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'propose_opening_balance',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise a data e os dois créditos de soma zero.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_payment(p_payload jsonb, p_preview jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;saved private.operation_keys;payment private.payments;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;plan jsonb;item jsonb;
  created uuid;generation integer;people uuid[];confirmed boolean;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise o motivo e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='record_payment' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  select * into payment from private.payments p where p.household_id=actor.household_id and p.transaction_id=(p_payload->>'transactionId')::uuid;
  if p_version is distinct from coalesce(payment.version,0) then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','O pagamento mudou. Atualize e revise novamente.','correlationId',correlation);end if;
  plan:=private.plan_payment(actor.household_id,p_payload);
  if plan is distinct from p_preview then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A prévia mudou. Revise novamente antes de confirmar.','correlationId',correlation);end if;
  created:=coalesce(payment.id,gen_random_uuid());generation:=coalesce(payment.version,0)+1;confirmed:=(plan->>'confirmed')::boolean;
  people:=array[(plan->'members'->>0)::uuid,(plan->'members'->>1)::uuid];
  if payment.id is null then
    insert into private.payments(id,household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at)
      values(created,actor.household_id,(plan->>'transactionId')::uuid,(plan->>'amount')::bigint,(plan->>'paidOn')::date,(plan->>'date')::date,
        case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end,people[1],people[2],actor.id,case when confirmed then actor.id end,case when confirmed then now() end);
  else
    update private.payments set version=generation,status=case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end,posting_date=(plan->>'date')::date,
      confirmed_by=case when confirmed then actor.id end,confirmed_at=case when confirmed then now() end,updated_at=now() where id=created and household_id=actor.household_id;
  end if;
  insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents)
    values(actor.household_id,created,generation,people[1],(plan->'contributions'->>0)::bigint),(actor.household_id,created,generation,people[2],(plan->'contributions'->>1)::bigint);
  for item in select value from jsonb_array_elements(plan->'allocations') loop
    insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents)
      values(actor.household_id,created,generation,(item->>'obligationId')::uuid,(item->>'cents')::bigint,(item->'financed'->>0)::bigint,(item->'financed'->>1)::bigint);
  end loop;
  perform private.save_payment_funding(actor.household_id,created,generation,plan);
  if confirmed then
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
      values(actor.household_id,created,generation,people[1],(plan->'credits'->>0)::bigint,(plan->>'date')::date,'APPLY'),(actor.household_id,created,generation,people[2],(plan->'credits'->>1)::bigint,(plan->>'date')::date,'APPLY');
    update private.bank_transactions set status='POSTED',confirmed_by=actor.id,confirmed_at=now(),version=version+1,updated_at=now()
      where household_id=actor.household_id and id=(plan->>'transactionId')::uuid and status='PENDING';
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'payment.record',created,
    jsonb_build_object('before',case when payment.id is not null then jsonb_build_object('status',payment.status,'version',payment.version) end,'after',plan||jsonb_build_object('paymentId',created,'status',case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end,'version',generation)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'record_payment',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise o movimento vinculado, as contribuições e a confirmação em espécie.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data de lançamento em competência aberta.','correlationId',correlation);
  when too_many_rows then return jsonb_build_object('ok',false,'code','ALLOCATION_EXCEEDS_BALANCE','message','O pagamento excede o saldo ainda aberto. Revise os pagamentos confirmados.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reverse_opening_balance(p_id uuid, p_date text, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;entry private.opening_balances;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;previous jsonb;posting date;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_id is null or p_key is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or p_date is null or p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a data, o motivo e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_date,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='reverse_opening_balance' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  select * into entry from private.opening_balances where id=p_id and household_id=actor.household_id;
  if not found or actor.id not in(entry.member_a,entry.member_b) then
    return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Saldo inicial indisponível nesta sessão.','correlationId',correlation);end if;
  if entry.version<>p_version or entry.status='REVERSED' then
    return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','O saldo inicial mudou. Atualize antes de reverter.','correlationId',correlation);end if;
  posting:=p_date::date;
  if posting not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023';end if;
  if exists(select 1 from public.period_closures where household_id=actor.household_id and period=make_date(extract(year from posting)::int,extract(month from posting)::int,1) and reopened_at is null) then
    return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data de reversão em competência aberta.','correlationId',correlation);end if;
  previous:=private.opening_snapshot(entry);
  if entry.status='CONFIRMED' then
    insert into private.settlement_postings(household_id,opening_id,opening_version,member_id,cents,posting_date,kind,reverses)
      select household_id,opening_id,3,member_id,-cents,posting,'REVERSE',id from private.settlement_postings where opening_id=entry.id and kind='APPLY';
  end if;
  update private.opening_balances set status='REVERSED',posting_date=posting,version=version+1,updated_at=now() where id=p_id and household_id=actor.household_id returning * into entry;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'opening.reverse',entry.id,jsonb_build_object('before',previous,'after',private.opening_snapshot(entry)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',entry.id),'version',entry.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'reverse_opening_balance',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise a reversão e preserve o acordo original.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reverse_transfer_link(p_id uuid, p_preview jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;saved private.operation_keys;approved jsonb;before_snapshot jsonb;after_snapshot jsonb;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='reverse_transfer_link' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
  approved:=private.plan_transfer_reversal(actor.household_id,p_id,p_version);
  if approved is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001';end if;
  select private.transfer_preview(l) into before_snapshot from private.transfer_links l where l.id=p_id;
  update private.transfer_links set state='REVERSED',reversed_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1 where id=p_id;
  update private.bank_transactions set version=version+1,updated_at=clock_timestamp() where household_id=actor.household_id and id in((approved->'outgoing'->>'id')::uuid,(approved->'incoming'->>'id')::uuid);
  select private.transfer_preview(l) into after_snapshot from private.transfer_links l where l.id=p_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'transfer.reverse',p_id,jsonb_build_object('before',before_snapshot,'after',after_snapshot),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',p_id),'version',p_version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'reverse_transfer_link',p_key,fingerprint,result);return result;
exception when insufficient_privilege or foreign_key_violation or serialization_failure or no_data_found or assert_failure or data_exception or check_violation or not_null_violation then
  failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','O vínculo ou as origens mudaram. Atualize a prévia da reversão.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.save_classification_rule(p_payload jsonb, p_version integer, p_key uuid, p_reason text, p_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;rule private.classification_rules;saved private.operation_keys;approved jsonb;fingerprint text;result jsonb;created uuid:=coalesce(p_id,gen_random_uuid());correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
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
        private.effective_counterparty(actor.household_id,(approved->'criteria'->>'counterpartyTransactionId')::uuid),(approved->>'dateBasisConfirmed')::boolean,actor.id);
  else update private.classification_rules set name=approved->>'name',priority=(approved->>'priority')::integer,mode=approved->>'mode',criteria=approved->'criteria',classification=approved->'classification',
    counterparty_key=private.effective_counterparty(actor.household_id,(approved->'criteria'->>'counterpartyTransactionId')::uuid),
    date_basis_confirmed=(approved->>'dateBasisConfirmed')::boolean,created_by=actor.id,auto_since=now(),version=version+1,updated_at=now() where id=p_id;end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'classification_rule.save',created,jsonb_build_object('before',case when p_id is null then null else to_jsonb(rule)-'counterparty_key' end,'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',coalesce(rule.version,0)+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'save_classification_rule',p_key,fingerprint,result);return result;
exception when insufficient_privilege or foreign_key_violation or serialization_failure or assert_failure or data_exception or check_violation or not_null_violation then
  failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise a regra e atualize os dados antes de confirmar.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.save_onboarding(p_name text, p_income text DEFAULT NULL::text, p_period date DEFAULT NULL::date, p_cutoff date DEFAULT NULL::date, p_step text DEFAULT NULL::text, p_version integer DEFAULT NULL::integer, p_key uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  member public.household_members;
  draft public.onboarding_progress;
  saved private.operation_keys;
  correlation uuid:=gen_random_uuid();
  fingerprint text;
  previous_name text;
  failure text;
  result jsonb;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active for update;
  if not found or not private.is_member(member.household_id,false) then failure:='FORBIDDEN';
  elsif member.shared_policy_accepted_at is null or member.accepted_policy_version is distinct from (select shared_policy_version from public.households where id=member.household_id) then failure:='FORBIDDEN';
  elsif p_name is null or length(btrim(p_name)) not between 1 and 100 or p_key is null or p_version is null or p_version<0
    or p_step is null or p_step not in('profile','income','cutoff','integrations','ready')
    or (p_income is null)<>(p_period is null)
    or (p_income is not null and (p_income !~ '^[0-9]{1,15}$'))
    or (p_period is not null and (extract(day from p_period)<>1 or p_period<'0001-01-01'::date or p_period>'9999-12-01'::date))
    or (p_cutoff is not null and (p_cutoff<'0001-01-01'::date or p_cutoff>'9999-12-31'::date)) then failure:='VALIDATION_ERROR';
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_name,p_income,p_period,p_cutoff,p_step,p_version)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=member.household_id and actor_id=member.id and operation='save_onboarding' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  else
    select * into draft from public.onboarding_progress where member_id=member.id;
    if coalesce(draft.version,0)<>p_version then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Recarregue para retomar a preparação atual.','correlationId',correlation); end if;
  select display_name into previous_name from public.profiles where auth_user_id=member.user_id;
  update public.profiles set display_name=btrim(p_name),version=version+1,updated_at=now() where auth_user_id=member.user_id;
  insert into public.onboarding_progress(member_id,household_id,step,income_cents,income_period,cutoff,version)
    values(member.id,member.household_id,p_step,p_income::bigint,p_period,p_cutoff,coalesce(draft.version,0)+1)
    on conflict(member_id) do update set step=excluded.step,income_cents=excluded.income_cents,income_period=excluded.income_period,cutoff=excluded.cutoff,version=excluded.version,updated_at=now();
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(member.household_id,member.id,'onboarding.save',member.id,jsonb_build_object(
      'before',jsonb_build_object('name',previous_name,'step',draft.step,'income_cents',draft.income_cents::text,'income_period',draft.income_period,'cutoff',draft.cutoff),
      'after',jsonb_build_object('name',btrim(p_name),'step',p_step,'income_cents',p_income,'income_period',p_period,'cutoff',p_cutoff,'draft',true)
    ),'Salvar preparação pessoal; sem efeito financeiro',correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('name',btrim(p_name)),'version',coalesce(draft.version,0)+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(member.household_id,member.id,'save_onboarding',p_key,fingerprint,result);
  return result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.save_transfer_link(p_payload jsonb, p_preview jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;previous private.transfer_links;saved private.operation_keys;approved jsonb;before_snapshot jsonb;after_snapshot jsonb;fingerprint text;result jsonb;created uuid;movement_id uuid;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='save_transfer_link' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
  approved:=private.plan_transfer_link(actor.household_id,p_payload);
  if approved is distinct from p_preview or approved->>'version' is distinct from p_version::text then raise exception 'Prévia alterada' using errcode='40001';end if;
  created:=coalesce((approved->>'id')::uuid,gen_random_uuid());
  if p_version>0 then select * into previous from private.transfer_links where id=created;before_snapshot:=private.transfer_preview(previous);end if;
  for movement_id in select value::uuid from jsonb_array_elements_text(jsonb_build_array(approved->'outgoing'->'id',approved->'incoming'->'id')) where value is not null loop
    if movement_id is distinct from previous.outgoing_transaction_id and movement_id is distinct from previous.incoming_transaction_id then
      update private.bank_transactions set reviewed_by=case when review_state='UNREVIEWED' or economic_type='UNCLASSIFIED' then actor.id else reviewed_by end,
        reviewed_at=case when review_state='UNREVIEWED' or economic_type='UNCLASSIFIED' then clock_timestamp() else reviewed_at end,
        economic_type=approved->>'kind',review_state='CONFIRMED',version=version+1,updated_at=clock_timestamp() where household_id=actor.household_id and id=movement_id;
    end if;
  end loop;
  if p_version=0 then
    insert into private.transfer_links(id,household_id,kind,outgoing_transaction_id,incoming_transaction_id,cents,state,from_member_id,to_member_id,outgoing_basis,incoming_basis,created_by)
      values(created,actor.household_id,approved->>'kind',(approved->'outgoing'->>'id')::uuid,(approved->'incoming'->>'id')::uuid,(approved->>'cents')::bigint,approved->>'state',
        (approved->>'fromMemberId')::uuid,(approved->>'toMemberId')::uuid,private.transfer_basis(actor.household_id,(approved->'outgoing'->>'id')::uuid),private.transfer_basis(actor.household_id,(approved->'incoming'->>'id')::uuid),actor.id);
  else update private.transfer_links set outgoing_transaction_id=(approved->'outgoing'->>'id')::uuid,incoming_transaction_id=(approved->'incoming'->>'id')::uuid,state=approved->>'state',
    outgoing_basis=private.transfer_basis(actor.household_id,(approved->'outgoing'->>'id')::uuid),incoming_basis=private.transfer_basis(actor.household_id,(approved->'incoming'->>'id')::uuid),version=version+1,updated_at=clock_timestamp() where id=created;end if;
  select private.transfer_preview(l) into after_snapshot from private.transfer_links l where l.id=created;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'transfer.save',created,jsonb_build_object('before',before_snapshot,'after',after_snapshot),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',p_version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'save_transfer_link',p_key,fingerprint,result);return result;
exception when insufficient_privilege or foreign_key_violation or serialization_failure or no_data_found or assert_failure or data_exception or check_violation or not_null_violation or unique_violation then
  failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate in('40001','23505') then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','O vínculo ou as origens mudaram. Revise novamente antes de confirmar.','correlationId',correlation);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.set_category_archived(p_id uuid, p_archived boolean, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members; category private.categories; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_id is null or p_key is null or p_archived is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_archived,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='set_category_archived' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  else
    select * into category from private.categories where household_id=actor.household_id and id=p_id;
    if not found then failure:='FORBIDDEN'; elsif category.version<>p_version then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Atualize os dados antes de alterar a categoria.','correlationId',correlation); end if;
  update private.categories set archived=p_archived,version=version+1,updated_at=now() where household_id=actor.household_id and id=p_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'category.archive',p_id,jsonb_build_object('before',jsonb_build_object('name',category.name,'archived',category.archived),'after',jsonb_build_object('name',category.name,'archived',p_archived)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',p_id),'version',category.version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'set_category_archived',p_key,fingerprint,result);
  return result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.set_classification_rule_active(p_id uuid, p_active boolean, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;rule private.classification_rules;saved private.operation_keys;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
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
$function$
;

CREATE OR REPLACE FUNCTION public.set_income_period(p_member uuid, p_period date, p_cents text, p_version integer, p_key uuid, p_reason text, p_confirmed boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare member public.household_members; target public.household_members; income private.income_periods; saved private.operation_keys;
  correlation uuid:=gen_random_uuid(); fingerprint text; failure text; result jsonb; new_id uuid;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(member.household_id,false) then failure:='FORBIDDEN';
  elsif not private.financial_member(member.household_id) then failure:='FORBIDDEN';
  elsif p_confirmed is distinct from true or p_period is null or extract(day from p_period)<>1
    or p_period not between '0001-01-01'::date and '9999-12-01'::date or p_member is null
    or p_cents is null or p_cents !~ '^(0|[1-9][0-9]{0,14})$' or p_version is null or p_version<0 or p_key is null
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  select * into target from public.household_members where id=p_member and household_id=member.household_id and active;
  if not found then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Integrante indisponível.','correlationId',correlation); end if;
  -- Renda e fechamento compartilham o lock da família; nenhuma chamada externa na transação.
  perform 1 from public.households where id=member.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_member,p_period,p_cents,p_version,p_reason,p_confirmed)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=member.household_id and actor_id=member.id and operation='set_income_period' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  elsif exists(select 1 from public.period_closures where household_id=member.household_id and period=p_period and reopened_at is null) then failure:='PERIOD_CLOSED';
  else
    select * into income from private.income_periods where household_id=member.household_id and member_id=p_member and period=p_period;
    if coalesce(income.version,0)<>p_version then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message',case when failure='PERIOD_CLOSED' then 'Competência fechada; preserve o histórico e registre o ajuste em período aberto.' else 'Recarregue os dados antes de confirmar novamente.' end,'correlationId',correlation); end if;
  insert into private.income_periods(household_id,member_id,period,cents,confirmed,version)
    values(member.household_id,p_member,p_period,p_cents::bigint,true,coalesce(income.version,0)+1)
    on conflict(household_id,member_id,period) do update set cents=excluded.cents,confirmed=true,version=excluded.version,updated_at=now() returning id into new_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(member.household_id,member.id,'income.confirm',new_id,jsonb_build_object('before',jsonb_build_object('cents',income.cents::text,'confirmed',income.confirmed,'version',income.version),
      'after',jsonb_build_object('memberId',p_member,'period',p_period,'cents',p_cents,'confirmed',true,'version',coalesce(income.version,0)+1)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('memberId',p_member,'period',p_period,'cents',p_cents,'confirmed',true),'version',coalesce(income.version,0)+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(member.household_id,member.id,'set_income_period',p_key,fingerprint,result);
  return result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.undo_classification_rule_application(p_id uuid, p_preview jsonb, p_version integer, p_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.household_members;application private.classification_rule_applications;saved private.operation_keys;approved jsonb;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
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
$function$
;

CREATE OR REPLACE FUNCTION public.update_household_name(p_name text, p_reason text, p_version integer, p_key uuid, p_reverses uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;

