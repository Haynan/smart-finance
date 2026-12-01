alter table private.bank_transactions
  add column original_cents bigint check(original_cents between -999999999999999 and 999999999999999),
  add column original_currency text check(original_currency~'^[A-Z]{3}$'),
  add column source_instant timestamptz;
update private.bank_transactions t set original_cents=(r.data->>'originalCents')::bigint,
  original_currency=r.data->>'originalCurrency',source_instant=(r.data->>'instant')::timestamptz
  from private.external_transaction_refs r where r.transaction_id=t.id and r.household_id=t.household_id;
alter table private.bank_transactions add constraint imported_original_required check(source<>'PLUGGY' or
  (original_cents is not null and original_currency is not null and
    ((date_semantic='CIVIL' and source_instant is null) or
      (date_semantic='INSTANT' and source_instant is not null and (source_instant at time zone 'America/Fortaleza')::date=civil_date))));

alter table private.external_transaction_refs drop constraint external_transaction_refs_transaction_id_key;
create index transaction_aliases on private.external_transaction_refs(household_id,transaction_id,provider_updated_at);
create index provider_aliases on private.external_transaction_refs(household_id,provider_id) where provider_id is not null;

create table private.transaction_identity_aliases (
  household_id uuid not null,ref_id uuid not null,kind text not null check(kind in('PROVIDER_ID','BANK_REFERENCE')),
  value text not null check(length(btrim(value)) between 1 and 200),created_at timestamptz not null default now(),
  primary key(household_id,ref_id,kind,value),
  foreign key(household_id,ref_id) references private.external_transaction_refs(household_id,id)
);
create index identity_lookup on private.transaction_identity_aliases(household_id,kind,value);
alter table private.transaction_identity_aliases enable row level security;
revoke all on private.transaction_identity_aliases from public,anon,authenticated;
grant select on private.transaction_identity_aliases to authenticated;
create policy identity_alias_read on private.transaction_identity_aliases for select to authenticated using(private.financial_member(household_id));
insert into private.transaction_identity_aliases(household_id,ref_id,kind,value)
  select r.household_id,r.id,v.kind,v.value from private.external_transaction_refs r
    cross join lateral(values('PROVIDER_ID',r.provider_id),('BANK_REFERENCE',r.provider_code)) v(kind,value) where v.value is not null;

create function private.remember_transaction_identifiers(p_ref uuid,p_provider text,p_bank text) returns void
language sql security invoker set search_path='' as $$
  insert into private.transaction_identity_aliases(household_id,ref_id,kind,value)
    select r.household_id,r.id,v.kind,v.value from private.external_transaction_refs r
      cross join(values('PROVIDER_ID',p_provider),('BANK_REFERENCE',p_bank)) v(kind,value)
      where r.id=p_ref and v.value is not null on conflict do nothing;
$$;
revoke all on function private.remember_transaction_identifiers(uuid,text,text) from public,anon,authenticated,service_role;

create table private.duplicate_candidates (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,account_id uuid not null,
  first_transaction_id uuid not null,second_transaction_id uuid not null,
  match_kind text not null check(match_kind in('ATTRIBUTES','PROVIDER_ID','BANK_REFERENCE')),
  matched_value text check(length(btrim(matched_value)) between 1 and 200),created_at timestamptz not null default now(),
  check(first_transaction_id<second_transaction_id),check((match_kind='ATTRIBUTES')=(matched_value is null)),
  unique(household_id,id),unique(household_id,first_transaction_id,second_transaction_id),
  foreign key(household_id,account_id) references private.accounts(household_id,id),
  foreign key(household_id,first_transaction_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,second_transaction_id) references private.bank_transactions(household_id,id)
);
create index duplicate_account on private.duplicate_candidates(household_id,account_id,created_at,id);
alter table private.duplicate_candidates enable row level security;
revoke all on private.duplicate_candidates from public,anon,authenticated;
grant select on private.duplicate_candidates to authenticated;
create policy duplicate_candidate_read on private.duplicate_candidates for select to authenticated using(private.financial_member(household_id));
create view public.duplicate_candidates_read with(security_invoker=true) as
  select c.id,c.household_id,c.account_id,c.first_transaction_id,c.second_transaction_id,c.match_kind,c.matched_value,c.created_at,
    jsonb_build_object('id',a.id,'description',a.original_description,'date',a.civil_date,'direction',a.direction,'source',a.source,
      'cents',a.cents::text,'originalCents',a.original_cents::text,'originalCurrency',coalesce(a.original_currency,a.currency)) as first_record,
    jsonb_build_object('id',b.id,'description',b.original_description,'date',b.civil_date,'direction',b.direction,'source',b.source,
      'cents',b.cents::text,'originalCents',b.original_cents::text,'originalCurrency',coalesce(b.original_currency,b.currency)) as second_record
  from private.duplicate_candidates c join private.bank_transactions a on a.id=c.first_transaction_id and a.household_id=c.household_id
    join private.bank_transactions b on b.id=c.second_transaction_id and b.household_id=c.household_id;
revoke all on public.duplicate_candidates_read from public,anon,authenticated;
grant select on public.duplicate_candidates_read to authenticated;

create or replace view public.imported_transactions_read with(security_invoker=true) as
  select distinct on(a.connection_id,r.transaction_id)
    r.id as ref_id,r.household_id,a.connection_id,a.account_id,r.account_ref_id,r.external_id,r.transaction_id,
    r.provider_id,r.provider_code,r.provider_updated_at,r.last_seen_at,
    exists(select 1 from private.external_transaction_refs pending where pending.household_id=r.household_id and pending.transaction_id=r.transaction_id and pending.pending_revision is not null) as needs_review,
    t.original_description as description,t.civil_date,t.source_date_raw,t.date_semantic,t.direction,t.status,t.economic_type,
    t.cents::text as cents,t.original_cents::text as original_cents,t.original_currency,
    to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as instant,r.data->'cardMetadata' as card_metadata
  from private.external_transaction_refs r join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
    join private.bank_transactions t on t.id=r.transaction_id and t.household_id=r.household_id
  order by a.connection_id,r.transaction_id,r.provider_updated_at desc nulls last,r.last_seen_at desc,r.id;

create function private.import_connection_batch_core(p_actor public.household_members,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare actor public.household_members;connection private.bank_connections;alias private.external_account_refs;account private.accounts;
  previous private.external_transaction_refs;movement private.bank_transactions;saved private.operation_keys;
  snapshot jsonb;entry jsonb;result jsonb;fingerprint text;correlation uuid:=gen_random_uuid();created uuid;
  inserted integer:=0;unchanged integer:=0;review integer:=0;bills integer:=0;financial_change boolean;matched uuid[];watermark timestamptz;new_ref uuid;
begin
  actor:=p_actor;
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
  if connection.mode='personal' and exists(select 1 from private.bank_connections c where c.household_id=actor.household_id and c.owner_id<>actor.id and c.mode='personal')
    and (select pluggy_family_status from public.households where id=actor.household_id)<>'APPROVED' then raise exception 'Uso familiar não confirmado' using errcode='42501';end if;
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
  select max(a.provider_updated_at) into watermark from private.external_account_refs a
    join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id
    where a.household_id=actor.household_id and a.account_id=account.id and c.mode=connection.mode;
  if alias.provider_updated_at is null or (snapshot->>'providerUpdatedAt')::timestamptz>=alias.provider_updated_at then
    update private.external_account_refs set provider_snapshot=snapshot,provider_updated_at=(snapshot->>'providerUpdatedAt')::timestamptz,updated_at=now() where id=alias.id;
    if snapshot->>'balanceCents' is not null and (watermark is null or (snapshot->>'providerUpdatedAt')::timestamptz>=watermark) then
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
    if previous.id is null and entry->>'providerId' is not null then
      select array_agg(distinct r.transaction_id) into matched from private.transaction_identity_aliases i
        join private.external_transaction_refs r on r.id=i.ref_id and r.household_id=i.household_id
        join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
        join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id
        where r.household_id=actor.household_id and a.account_id=account.id and c.slot=connection.slot and c.mode=connection.mode
          and c.owner_id=actor.id and i.kind='PROVIDER_ID' and i.value=entry->>'providerId';
      if cardinality(matched)=1 then
        insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,provider_code,data,provider_updated_at)
          values(actor.household_id,alias.id,entry->>'externalId',matched[1],entry->>'providerId',entry->>'providerCode',entry,(entry->>'providerUpdatedAt')::timestamptz)
          returning * into previous;
      end if;
    end if;
    if previous.id is not null then
      select * into movement from private.bank_transactions where id=previous.transaction_id and household_id=actor.household_id;
      created:=movement.id;
      perform private.remember_transaction_identifiers(previous.id,entry->>'providerId',entry->>'providerCode');
      select max(r.provider_updated_at) into watermark from private.external_transaction_refs r where r.household_id=actor.household_id and r.transaction_id=previous.transaction_id;
      if watermark is not null and (entry->>'providerUpdatedAt' is null or (entry->>'providerUpdatedAt')::timestamptz<watermark) then unchanged:=unchanged+1;continue;end if;
      financial_change:=(movement.cents,movement.direction,movement.civil_date,movement.original_cents::text,movement.original_currency) is distinct from
        ((entry->>'cents')::bigint,entry->>'direction',(entry->>'civilDate')::date,entry->>'originalCents',entry->>'originalCurrency') or (movement.status='POSTED' and entry->>'status'='PENDING');
      if financial_change then
        if previous.pending_revision is distinct from entry then update private.bank_transactions set version=version+1,updated_at=now() where id=movement.id;end if;
        update private.external_transaction_refs set pending_revision=entry,data=entry,provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;review:=review+1;
      else
        update private.bank_transactions set original_description=entry->>'description',status=entry->>'status',source_date_raw=entry->>'sourceDateRaw',date_semantic=entry->>'dateSemantic',source_instant=(entry->>'instant')::timestamptz,version=version+1,updated_at=now() where id=movement.id
          and (original_description,status,source_date_raw,date_semantic,source_instant) is distinct from (entry->>'description',entry->>'status',entry->>'sourceDateRaw',entry->>'dateSemantic',(entry->>'instant')::timestamptz);
        update private.external_transaction_refs set data=entry,provider_id=entry->>'providerId',provider_code=entry->>'providerCode',
          provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;unchanged:=unchanged+1;
      end if;
    else
      insert into private.bank_transactions(household_id,account_id,source,source_date_raw,date_semantic,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency,source_instant)
        values(actor.household_id,account.id,'PLUGGY',entry->>'sourceDateRaw',entry->>'dateSemantic',(entry->>'civilDate')::date,entry->>'description',(entry->>'cents')::bigint,
          entry->>'direction','UNCLASSIFIED',entry->>'status',actor.id,(entry->>'originalCents')::bigint,entry->>'originalCurrency',(entry->>'instant')::timestamptz) returning id into created;
      insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,provider_code,data,provider_updated_at)
        values(actor.household_id,alias.id,entry->>'externalId',created,entry->>'providerId',entry->>'providerCode',entry,(entry->>'providerUpdatedAt')::timestamptz) returning id into new_ref;
      perform private.remember_transaction_identifiers(new_ref,entry->>'providerId',entry->>'providerCode');inserted:=inserted+1;
    end if;
    insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind,matched_value)
      select actor.household_id,account.id,least(current.id,peer.id),greatest(current.id,peer.id),coalesce(shared.kind,'ATTRIBUTES'),shared.value
      from private.bank_transactions current join private.bank_transactions peer on peer.household_id=current.household_id and peer.account_id=current.account_id and peer.id<>current.id
      left join lateral(
        select a.kind,a.value from private.external_transaction_refs ar join private.transaction_identity_aliases a on a.ref_id=ar.id and a.household_id=ar.household_id
          join private.transaction_identity_aliases b on b.household_id=a.household_id and b.kind=a.kind and b.value=a.value
          join private.external_transaction_refs br on br.id=b.ref_id and br.household_id=b.household_id
          where ar.household_id=current.household_id and ar.transaction_id=current.id and br.transaction_id=peer.id
          order by case a.kind when 'PROVIDER_ID' then 0 else 1 end,a.value limit 1
      ) shared on true
      where current.id=created and current.household_id=actor.household_id
        and (peer.source<>'PLUGGY' or exists(select 1 from private.external_transaction_refs r join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
          join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id where r.household_id=actor.household_id and r.transaction_id=peer.id and c.mode=connection.mode))
        and (shared.kind is not null or (current.civil_date=peer.civil_date and current.direction=peer.direction and lower(btrim(current.original_description))=lower(btrim(peer.original_description))
          and ((current.cents is not null and peer.cents=current.cents) or (current.cents is null and peer.cents is null and current.original_currency=peer.original_currency and abs(current.original_cents)=abs(peer.original_cents)))))
      on conflict(household_id,first_transaction_id,second_transaction_id) do nothing;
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
revoke all on function private.import_connection_batch_core(public.household_members,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;

create or replace function public.import_connection_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;correlation uuid:=gen_random_uuid();
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  return private.import_connection_batch_core(actor,p_payload,p_version,p_key,p_reason);
exception when invalid_authorization_specification then return jsonb_build_object('ok',false,'code','MFA_REQUIRED','message','Confirme a segurança da sessão.','correlationId',correlation);
  when insufficient_privilege then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Importação indisponível para este titular.','correlationId',correlation);
end;
$$;
revoke all on function public.import_connection_batch(uuid,text,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.import_connection_batch(uuid,text,jsonb,integer,uuid,text) to service_role;

create function public.reconnect_external_account(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;previous private.external_account_refs;old_connection private.bank_connections;
  connection private.bank_connections;account private.accounts;current_alias private.external_account_refs;
  saved private.operation_keys;fingerprint text;result jsonb;entry uuid;correlation uuid:=gen_random_uuid();
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or p_version is null or p_version<1
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or jsonb_typeof(p_payload->'oldAliasId') is distinct from 'string' or jsonb_typeof(p_payload->'connectionId') is distinct from 'string'
    or jsonb_typeof(p_payload->'oldAliasVersion') is distinct from 'number' or coalesce(p_payload->>'oldAliasVersion','')!~'^[1-9][0-9]{0,8}$'
    or jsonb_typeof(p_payload->'externalAccountId') is distinct from 'string' or length(btrim(p_payload->>'externalAccountId')) not between 1 and 200
    or jsonb_typeof(p_payload->'connectorId') is distinct from 'number' or jsonb_typeof(p_payload->'isSandbox') is distinct from 'boolean' then
    raise exception 'Reconexão inválida' using errcode='22023';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='reconnect_external_account' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);end if;
  select * into previous from private.external_account_refs where household_id=actor.household_id and id=(p_payload->>'oldAliasId')::uuid;
  if not found then raise exception 'Correspondência indisponível' using errcode='42501';end if;
  select * into old_connection from private.bank_connections where household_id=actor.household_id and id=previous.connection_id and owner_id=actor.id;
  if not found then raise exception 'Titular anterior indisponível' using errcode='42501';end if;
  select * into connection from private.bank_connections where household_id=actor.household_id and id=(p_payload->>'connectionId')::uuid and owner_id=actor.id and status='ACTIVE';
  if not found or connection.mode<>old_connection.mode or connection.slot<>old_connection.slot then raise exception 'Conexão incompatível' using errcode='42501';end if;
  if connection.version<>p_version or previous.valid_until is not null or previous.version<>(p_payload->>'oldAliasVersion')::integer then
    return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A correspondência mudou. Atualize a página antes de reconectar.','correlationId',correlation);end if;
  if connection.mode='personal' and exists(select 1 from private.bank_connections c where c.household_id=actor.household_id and c.owner_id<>actor.id and c.mode='personal')
    and (select pluggy_family_status from public.households where id=actor.household_id)<>'APPROVED' then raise exception 'Uso familiar não confirmado' using errcode='42501';end if;
  select * into account from private.accounts where household_id=actor.household_id and id=previous.account_id and type in('BANK','CREDIT_CARD') and (ownership='JOINT' or owner_id=actor.id);
  if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
  if connection.mode is distinct from p_payload->>'mode' or connection.item_id is distinct from p_payload->>'itemId'
    or connection.connector_id is distinct from (p_payload->>'connectorId')::integer or connection.is_sandbox is distinct from (p_payload->>'isSandbox')::boolean
    or account.type is distinct from p_payload->>'type' or account.currency is distinct from p_payload->>'currency' then
    raise exception 'Prova externa incompatível' using errcode='22023';end if;
  if connection.consent_expires_at<=now() then return jsonb_build_object('ok',false,'code','CONSENT_EXPIRED','message','A nova autorização venceu. O histórico foi preservado.','correlationId',correlation);end if;
  select * into current_alias from private.external_account_refs where household_id=actor.household_id and connection_id=connection.id and external_account_id=p_payload->>'externalAccountId' and valid_until is null;
  if current_alias.id=previous.id then raise exception 'Selecione uma nova referência' using errcode='22023';end if;
  if current_alias.id is not null and current_alias.account_id<>account.id then
    return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A nova referência já corresponde a outra conta. Revise as correspondências.','correlationId',correlation);end if;
  update private.external_account_refs set valid_until=now(),version=version+1,updated_at=now() where id=previous.id;
  if current_alias.id is null then
    insert into private.external_account_refs(household_id,connection_id,account_id,external_account_id)
      values(actor.household_id,connection.id,account.id,p_payload->>'externalAccountId') returning * into current_alias;
  end if;
  entry:=current_alias.id;
  if old_connection.id<>connection.id and not exists(select 1 from private.external_account_refs where connection_id=old_connection.id and valid_until is null) then
    update private.bank_connections set status='ARCHIVED',version=version+1,updated_at=now() where id=old_connection.id;end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'connection.reconnect',entry,jsonb_build_object(
      'before',jsonb_build_object('aliasId',previous.id,'connectionId',old_connection.id,'accountId',account.id,'externalAccountId',previous.external_account_id),
      'after',jsonb_build_object('aliasId',entry,'connectionId',connection.id,'accountId',account.id,'externalAccountId',current_alias.external_account_id)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',entry),'version',current_alias.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'reconnect_external_account',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return jsonb_build_object('ok',false,'code','MFA_REQUIRED','message','Confirme a segurança da sessão.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Conta ou conexão indisponível nesta sessão.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise a nova referência e o motivo da reconexão.','correlationId',correlation);
  when unique_violation then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A correspondência mudou. Atualize a página.','correlationId',correlation);
end;
$$;
revoke all on function public.reconnect_external_account(uuid,text,jsonb,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.reconnect_external_account(uuid,text,jsonb,integer,uuid,text) to service_role;
