alter table private.bank_transactions
  drop constraint bank_transactions_source_check,
  drop constraint bank_transactions_date_semantic_check,
  drop constraint bank_transactions_cents_check,
  drop constraint bank_transactions_original_description_check,
  drop constraint bank_transactions_check,
  alter column cents drop not null,
  add constraint bank_transactions_source_check check(source in('MANUAL','PLUGGY')),
  add constraint bank_transactions_date_semantic_check check(date_semantic in('CIVIL','INSTANT') and (source<>'MANUAL' or date_semantic='CIVIL')),
  add constraint bank_transactions_cents_check check((source='MANUAL' and cents is not null and cents between 1 and 999999999999999) or
    (source='PLUGGY' and (cents is null or cents between 0 and 999999999999999))),
  add constraint bank_transactions_original_description_check check((source='MANUAL' and length(btrim(original_description)) between 3 and 200) or
    (source='PLUGGY' and length(btrim(original_description)) between 1 and 1000)),
  add constraint bank_transactions_check check((source='MANUAL' and
    ((status='PENDING' and confirmed_by is null and confirmed_at is null) or (status='POSTED' and confirmed_by is not null and confirmed_at is not null))) or
    (source='PLUGGY' and confirmed_by is null and confirmed_at is null));

-- A constraint adiada roda no COMMIT do chamador, fora do ingresso SECURITY DEFINER.
create or replace function private.check_transaction_links() returns trigger
language plpgsql security definer set search_path='' as $$
declare ids uuid[];item uuid;amount bigint;linked bigint;
begin
  if tg_table_name='bank_transactions' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.transaction_id end,case when tg_op<>'DELETE' then new.transaction_id end];end if;
  for item in select distinct unnest(ids) loop
    select cents into amount from private.bank_transactions where id=item;
    if found then
      select coalesce(sum(cents),0) into linked from private.transaction_obligation_links where transaction_id=item;
      if (amount is null and linked>0) or linked>amount then raise exception 'Vínculos excedem movimento' using errcode='23514';end if;
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.check_transaction_links() from public,anon,authenticated,service_role;

alter table private.external_account_refs add column provider_snapshot jsonb,add column provider_updated_at timestamptz;
create table private.external_transaction_refs (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),account_ref_id uuid not null,
  external_id text not null check(length(external_id) between 1 and 200),transaction_id uuid not null,
  provider_id text check(length(provider_id) between 1 and 200),provider_code text check(length(provider_code) between 1 and 200),
  data jsonb not null check(jsonb_typeof(data)='object'),pending_revision jsonb check(jsonb_typeof(pending_revision)='object'),
  provider_updated_at timestamptz,last_seen_at timestamptz not null default now(),
  unique(account_ref_id,external_id),unique(household_id,id),unique(transaction_id),
  foreign key(household_id,account_ref_id) references private.external_account_refs(household_id,id),
  foreign key(household_id,transaction_id) references private.bank_transactions(household_id,id)
);
create index imported_account on private.external_transaction_refs(household_id,account_ref_id);
create table private.imported_bills (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),account_ref_id uuid not null,
  external_id text not null check(length(external_id) between 1 and 200),data jsonb not null check(jsonb_typeof(data)='object'),
  last_seen_at timestamptz not null default now(),unique(account_ref_id,external_id),unique(household_id,id),
  foreign key(household_id,account_ref_id) references private.external_account_refs(household_id,id)
);
alter table private.external_transaction_refs enable row level security;
alter table private.imported_bills enable row level security;
revoke all on private.external_transaction_refs,private.imported_bills from public,anon,authenticated;
grant select on private.external_transaction_refs,private.imported_bills to authenticated;
create policy imported_transaction_read on private.external_transaction_refs for select to authenticated using(private.financial_member(household_id));
create policy imported_bill_read on private.imported_bills for select to authenticated using(private.financial_member(household_id));
create view public.imported_transactions_read with(security_invoker=true) as
  select r.id as ref_id,r.household_id,a.connection_id,a.account_id,r.account_ref_id,r.external_id,r.transaction_id,
    r.provider_id,r.provider_code,r.provider_updated_at,r.last_seen_at,r.pending_revision is not null as needs_review,
    t.original_description as description,t.civil_date,t.source_date_raw,t.date_semantic,t.direction,t.status,t.economic_type,
    t.cents::text as cents,r.data->>'originalCents' as original_cents,r.data->>'originalCurrency' as original_currency,
    r.data->>'instant' as instant,r.data->'cardMetadata' as card_metadata
  from private.external_transaction_refs r join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
    join private.bank_transactions t on t.id=r.transaction_id and t.household_id=r.household_id;
create view public.imported_bills_read with(security_invoker=true) as
  select b.id,b.household_id,a.connection_id,a.account_id,b.account_ref_id,b.external_id,b.data,b.last_seen_at
  from private.imported_bills b join private.external_account_refs a on a.id=b.account_ref_id and a.household_id=b.household_id;
revoke all on public.imported_transactions_read,public.imported_bills_read from public,anon,authenticated;
grant select on public.imported_transactions_read,public.imported_bills_read to authenticated;
-- A view anterior usava SELECT *; novas colunas precisam ser expostas explicitamente.
create or replace view public.external_account_refs_read with(security_invoker=true) as select * from private.external_account_refs;

create function public.import_connection_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;connection private.bank_connections;alias private.external_account_refs;account private.accounts;
  previous private.external_transaction_refs;movement private.bank_transactions;saved private.operation_keys;
  snapshot jsonb;entry jsonb;result jsonb;fingerprint text;correlation uuid:=gen_random_uuid();created uuid;
  inserted integer:=0;unchanged integer:=0;review integer:=0;bills integer:=0;financial_change boolean;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is null or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or jsonb_typeof(p_payload->'isSandbox') is distinct from 'boolean'
    or jsonb_typeof(p_payload->'account') is distinct from 'object'
    or jsonb_typeof(p_payload->'transactions') is distinct from 'array' or jsonb_typeof(p_payload->'bills') is distinct from 'array' then
    raise exception 'Lote inválido' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'transactions')+jsonb_array_length(p_payload->'bills')>500 then raise exception 'Lote excede limite' using errcode='22023';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='import_connection_batch' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);end if;
  select * into connection from private.bank_connections where id=(p_payload->>'connectionId')::uuid and household_id=actor.household_id and owner_id=actor.id and status='ACTIVE';
  if not found then raise exception 'Conexão indisponível' using errcode='42501';end if;
  if connection.version<>p_version then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A configuração mudou. Recarregue antes de buscar.','correlationId',correlation);end if;
  if connection.mode is distinct from p_payload->>'mode' or connection.item_id is distinct from p_payload->>'itemId'
    or connection.connector_id is distinct from (p_payload->>'connectorId')::integer
    or connection.is_sandbox is distinct from (p_payload->>'isSandbox')::boolean then raise exception 'Prova externa divergente' using errcode='22023';end if;
  if connection.consent_expires_at<=now() then return jsonb_build_object('ok',false,'code','CONSENT_EXPIRED','message','Autorização vencida. Histórico preservado.','correlationId',correlation);end if;
  select * into alias from private.external_account_refs where id=(p_payload->>'aliasId')::uuid and household_id=actor.household_id and connection_id=connection.id and valid_until is null;
  if not found then raise exception 'Correspondência indisponível' using errcode='42501';end if;
  if alias.version is distinct from (p_payload->>'aliasVersion')::integer then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A correspondência mudou. Recarregue antes de buscar.','correlationId',correlation);end if;
  select * into account from private.accounts where household_id=actor.household_id and id=alias.account_id and (ownership='JOINT' or owner_id=actor.id);
  if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
  snapshot:=p_payload->'account';
  if snapshot->>'externalId' is distinct from alias.external_account_id or snapshot->>'itemId' is distinct from connection.item_id
    or snapshot->>'type' is distinct from account.type or snapshot->>'currency' is distinct from account.currency
    or jsonb_typeof(snapshot->'balanceCents') is null or jsonb_typeof(snapshot->'balanceDate') is null
    or (snapshot->>'balanceCents' is null) is distinct from (snapshot->>'balanceDate' is null)
    or (snapshot->>'balanceCents' is not null and (coalesce(snapshot->>'balanceCents','')!~'^(0|-?[1-9][0-9]{0,14})$' or account.type<>'BANK')) then
    raise exception 'Saldo ou conta incompatíveis' using errcode='22023';end if;
  if alias.provider_updated_at is null or (snapshot->>'providerUpdatedAt')::timestamptz>=alias.provider_updated_at then
    update private.external_account_refs set provider_snapshot=snapshot,provider_updated_at=(snapshot->>'providerUpdatedAt')::timestamptz,updated_at=now() where id=alias.id;
    if snapshot->>'balanceCents' is not null then
      update private.accounts set balance_cents=(snapshot->>'balanceCents')::bigint,balance_date=(snapshot->>'balanceDate')::date,updated_at=now() where id=account.id;end if;
  end if;
  for entry in select value from jsonb_array_elements(p_payload->'transactions') loop
    if jsonb_typeof(entry) is distinct from 'object' or length(coalesce(entry->>'externalId','')) not between 1 and 200
      or entry->>'externalAccountId' is distinct from alias.external_account_id or entry->>'accountType' is distinct from account.type
      or coalesce(entry->>'economicType','')<>'UNCLASSIFIED' or coalesce(entry->>'direction','') not in('IN','OUT') or coalesce(entry->>'status','') not in('PENDING','POSTED')
      or coalesce(entry->>'dateSemantic','') not in('CIVIL','INSTANT') or coalesce(entry->>'civilDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or length(coalesce(entry->>'description','')) not between 1 and 1000 or length(coalesce(entry->>'sourceDateRaw','')) not between 1 and 100
      or jsonb_typeof(entry->'cents') is null or jsonb_typeof(entry->'cents') not in('string','null')
      or (entry->>'cents' is not null and entry->>'cents'!~'^(0|[1-9][0-9]{0,14})$')
      or jsonb_typeof(entry->'originalCents') is distinct from 'string' or coalesce(entry->>'originalCents','')!~'^(0|-?[1-9][0-9]{0,14})$'
      or coalesce(entry->>'originalCurrency','')!~'^[A-Z]{3}$' then raise exception 'Movimento inválido' using errcode='22023';end if;
    if (entry->>'cents' is null and entry->>'originalCurrency'='BRL') or
      (entry->>'dateSemantic'='CIVIL' and (entry->>'sourceDateRaw' is distinct from entry->>'civilDate' or entry->>'instant' is not null)) or
      (entry->>'dateSemantic'='INSTANT' and ((entry->>'instant')::timestamptz is distinct from (entry->>'sourceDateRaw')::timestamptz or
        ((entry->>'instant')::timestamptz at time zone 'America/Fortaleza')::date is distinct from (entry->>'civilDate')::date)) then
      raise exception 'Data ou moeda incoerentes' using errcode='22023';end if;
    select * into previous from private.external_transaction_refs where account_ref_id=alias.id and external_id=entry->>'externalId';
    if found then
      select * into movement from private.bank_transactions where id=previous.transaction_id and household_id=actor.household_id;
      if previous.provider_updated_at is not null and (entry->>'providerUpdatedAt' is null or (entry->>'providerUpdatedAt')::timestamptz<previous.provider_updated_at) then unchanged:=unchanged+1;continue;end if;
      financial_change:=(movement.cents,movement.direction,movement.civil_date,previous.data->>'originalCents',previous.data->>'originalCurrency') is distinct from
        ((entry->>'cents')::bigint,entry->>'direction',(entry->>'civilDate')::date,entry->>'originalCents',entry->>'originalCurrency');
      if financial_change then
        update private.external_transaction_refs set pending_revision=entry,provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;review:=review+1;
      else
        update private.bank_transactions set original_description=entry->>'description',status=entry->>'status',updated_at=now() where id=movement.id;
        update private.external_transaction_refs set data=entry,pending_revision=null,provider_id=entry->>'providerId',provider_code=entry->>'providerCode',
          provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;unchanged:=unchanged+1;
      end if;
    else
      insert into private.bank_transactions(household_id,account_id,source,source_date_raw,date_semantic,civil_date,original_description,cents,direction,economic_type,status,reported_by)
        values(actor.household_id,account.id,'PLUGGY',entry->>'sourceDateRaw',entry->>'dateSemantic',(entry->>'civilDate')::date,entry->>'description',(entry->>'cents')::bigint,
          entry->>'direction','UNCLASSIFIED',entry->>'status',actor.id) returning id into created;
      insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,provider_code,data,provider_updated_at)
        values(actor.household_id,alias.id,entry->>'externalId',created,entry->>'providerId',entry->>'providerCode',entry,(entry->>'providerUpdatedAt')::timestamptz);inserted:=inserted+1;
    end if;
  end loop;
  for entry in select value from jsonb_array_elements(p_payload->'bills') loop
    if account.type<>'CREDIT_CARD' or jsonb_typeof(entry) is distinct from 'object' or length(coalesce(entry->>'externalId','')) not between 1 and 200
      or coalesce(entry->>'dueDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or coalesce(entry->>'currency','')!~'^[A-Z]{3}$'
      or coalesce(entry->>'originalTotalCents','')!~'^(0|-?[1-9][0-9]{0,14})$' or jsonb_typeof(entry->'totalCents') is null
      or (entry->>'currency'='BRL' and entry->>'totalCents' is distinct from entry->>'originalTotalCents')
      or (entry->>'currency'<>'BRL' and entry->>'totalCents' is not null) then raise exception 'Fatura inválida' using errcode='22023';end if;
    perform (entry->>'dueDate')::date;
    insert into private.imported_bills(household_id,account_ref_id,external_id,data) values(actor.household_id,alias.id,entry->>'externalId',entry)
      on conflict(account_ref_id,external_id) do update set data=excluded.data,last_seen_at=now();bills:=bills+1;
  end loop;
  update private.bank_connections set last_attempt_at=now(),updated_at=now() where id=connection.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'connection.import',connection.id,jsonb_build_object('after',jsonb_build_object('inserted',inserted,'unchanged',unchanged,'review',review,'bills',bills)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('inserted',inserted,'unchanged',unchanged,'review',review,'bills',bills),'version',connection.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'import_connection_batch',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return jsonb_build_object('ok',false,'code','MFA_REQUIRED','message','Confirme a segurança da sessão.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Importação indisponível para este titular.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Lote recusado. Histórico preservado.','correlationId',correlation);
end;
$$;
revoke all on function public.import_connection_batch(uuid,text,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.import_connection_batch(uuid,text,jsonb,integer,uuid,text) to service_role;
