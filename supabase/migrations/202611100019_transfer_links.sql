create table private.transfer_links (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),
  kind text not null check(kind in('OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT')),
  outgoing_transaction_id uuid,incoming_transaction_id uuid,cents bigint not null check(cents between 1 and 999999999999999),
  state text not null check(state in('PENDING_COUNTERPART','LINKED','REVERSED')),from_member_id uuid,to_member_id uuid,
  outgoing_basis jsonb,incoming_basis jsonb,version integer not null default 1 check(version>0),created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),reversed_at timestamptz,
  check(outgoing_transaction_id is not null or incoming_transaction_id is not null),check(outgoing_transaction_id is distinct from incoming_transaction_id),
  check((state='REVERSED')=(reversed_at is not null)),
  check(state='REVERSED' or (state='LINKED')=(outgoing_transaction_id is not null and incoming_transaction_id is not null)),
  check((outgoing_transaction_id is null)=(outgoing_basis is null)),check((incoming_transaction_id is null)=(incoming_basis is null)),
  check((kind='COUPLE_SETTLEMENT' and from_member_id is not null and to_member_id is not null and from_member_id<>to_member_id)
    or (kind<>'COUPLE_SETTLEMENT' and from_member_id is null and to_member_id is null)),unique(household_id,id),
  foreign key(household_id,outgoing_transaction_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,incoming_transaction_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,from_member_id) references public.household_members(household_id,id),
  foreign key(household_id,to_member_id) references public.household_members(household_id,id),
  foreign key(household_id,created_by) references public.household_members(household_id,id)
);
create unique index transfer_outgoing_active on private.transfer_links(outgoing_transaction_id) where state<>'REVERSED';
create unique index transfer_incoming_active on private.transfer_links(incoming_transaction_id) where state<>'REVERSED';
create index transfer_history on private.transfer_links(household_id,created_at desc,id);
alter table private.transfer_links enable row level security;
revoke all on private.transfer_links from public,anon,authenticated,service_role;
grant select on private.transfer_links to authenticated;
create policy transfer_read on private.transfer_links for select to authenticated using(private.financial_member(household_id));

create function private.active_transfer_id(p_household uuid,p_transaction uuid) returns uuid
language sql stable security invoker set search_path='' as $$select id from private.transfer_links where household_id=p_household and state<>'REVERSED'
  and (outgoing_transaction_id=p_transaction or incoming_transaction_id=p_transaction) limit 1;$$;
revoke all on function private.active_transfer_id(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.active_transfer_id(uuid,uuid) to authenticated;

create function private.guard_transfer_direction() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.state<>'REVERSED' and ((new.outgoing_transaction_id is not null and not exists(select 1 from private.bank_transactions where household_id=new.household_id and id=new.outgoing_transaction_id and direction='OUT'))
    or (new.incoming_transaction_id is not null and not exists(select 1 from private.bank_transactions where household_id=new.household_id and id=new.incoming_transaction_id and direction='IN'))) then
    raise exception 'Posição incompatível com direção da origem' using errcode='23514';end if;
  return new;
end;
$$;
revoke all on function private.guard_transfer_direction() from public,anon,authenticated,service_role;
create trigger transfer_direction before insert or update on private.transfer_links for each row execute function private.guard_transfer_direction();
create trigger immutable_transfer before delete on private.transfer_links for each row execute function private.immutable_audit();

create function private.transfer_basis(p_household uuid,p_transaction uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select jsonb_build_object('accountId',t.account_id,'accountType',a.type,'direction',t.direction,'cents',t.cents::text,'currency',t.currency,'date',t.civil_date,'economicType',t.economic_type)
  from private.bank_transactions t join private.accounts a on a.id=t.account_id where t.household_id=p_household and t.id=p_transaction;$$;
revoke all on function private.transfer_basis(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.transfer_basis(uuid,uuid) to authenticated;

create view public.transfer_transactions_read with(security_invoker=true) as
  select r.*,exists(select 1 from private.payments p where p.transaction_id=r.id and p.status<>'REVERSED') as has_payment,
    exists(select 1 from public.period_closures c where c.household_id=r.household_id and c.period=r.period and c.reopened_at is null) as period_closed,
    private.active_transfer_id(r.household_id,r.id) as active_transfer_id,
    private.classification_origin_pending(t) or exists(select 1 from private.external_transaction_refs e where e.household_id=r.household_id and e.transaction_id=r.id and e.source_missing_at is not null) as transfer_needs_review
    from public.review_transactions_read r join private.bank_transactions t on t.id=r.id;
revoke all on public.transfer_transactions_read from public,anon,authenticated,service_role;
grant select on public.transfer_transactions_read to authenticated;

create function private.transfer_leg(p_household uuid,p_transaction uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select jsonb_build_object('id',r.id,'version',r.version,'description',r.description,'date',r.civil_date,'cents',r.cents,
  'accountId',r.account_id,'accountName',r.account_name,'accountType',r.account_type,'ownership',r.ownership,'ownerId',r.owner_id,'direction',r.direction,'status',r.status,'source',r.source,
  'economicType',r.economic_type,'reviewState',r.review_state,'needsReview',r.transfer_needs_review,
  'importUndoneAt',r.import_undone_at,'hasObligation',r.has_obligation,'hasPayment',r.has_payment,'periodClosed',r.period_closed,'activeTransferId',r.active_transfer_id)
  from public.transfer_transactions_read r where r.household_id=p_household and r.id=p_transaction;$$;
revoke all on function private.transfer_leg(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.transfer_leg(uuid,uuid) to authenticated;
grant execute on function private.classification_origin_pending(private.bank_transactions) to authenticated;

create function private.transfer_preview(p_link private.transfer_links) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare outgoing jsonb:=private.transfer_leg(p_link.household_id,p_link.outgoing_transaction_id);incoming jsonb:=private.transfer_leg(p_link.household_id,p_link.incoming_transaction_id);
  effects jsonb:='[]';leg jsonb;warnings text[]:='{}';
begin
  if outgoing is null or incoming is null then warnings:=array_append(warnings,'COUNTERPART_PENDING');end if;
  if outgoing->>'status'='PENDING' or incoming->>'status'='PENDING' then warnings:=array_append(warnings,'BANK_PENDING');end if;
  if p_link.kind='OWN_TRANSFER' and (outgoing->>'ownership'='JOINT' or incoming->>'ownership'='JOINT'
    or (outgoing is not null and incoming is not null and outgoing->>'ownerId' is distinct from incoming->>'ownerId')) then warnings:=array_append(warnings,'PATRIMONIAL_FAMILY');end if;
  if p_link.kind='CARD_PAYMENT' then warnings:=array_append(warnings,'CARD_SETTLEMENT_PENDING');end if;
  if p_link.kind='COUPLE_SETTLEMENT' then
    warnings:=array_append(warnings,'COUPLE_SETTLEMENT_PENDING');
    if (outgoing->>'ownership'='INDIVIDUAL' and outgoing->>'ownerId' is distinct from p_link.from_member_id::text)
      or (incoming->>'ownership'='INDIVIDUAL' and incoming->>'ownerId' is distinct from p_link.to_member_id::text) then warnings:=array_append(warnings,'DECLARED_MEMBERS');end if;
  end if;
  if p_link.state='REVERSED' then warnings:=array_append(warnings,'CLASSIFICATION_PRESERVED');end if;
  foreach leg in array array[outgoing,incoming] loop
    if leg->>'accountType' in('BANK','CASH') then effects:=effects||jsonb_build_array(jsonb_build_object('transactionId',leg->'id','accountId',leg->'accountId',
      'centsSigned',(case when leg->>'direction'='OUT' then -(leg->>'cents')::bigint else (leg->>'cents')::bigint end)::text,'status',leg->'status','accountType',leg->'accountType'));end if;
  end loop;
  return jsonb_build_object('id',p_link.id,'version',p_link.version,'kind',p_link.kind,'cents',p_link.cents::text,'state',p_link.state,'outgoing',outgoing,'incoming',incoming,
    'fromMemberId',p_link.from_member_id,'toMemberId',p_link.to_member_id,'incomeDelta','0','consumptionDelta','0','cashEffects',effects,'warnings',to_jsonb(warnings));
end;
$$;
revoke all on function private.transfer_preview(private.transfer_links) from public,anon,authenticated,service_role;
grant execute on function private.transfer_preview(private.transfer_links) to authenticated;

create view public.transfer_links_read with(security_invoker=true) as
  select l.id,l.household_id,l.kind,l.cents::text as cents,l.state,l.from_member_id,l.to_member_id,l.outgoing_transaction_id,l.incoming_transaction_id,
    display.value->'outgoing' as outgoing,display.value->'incoming' as incoming,display.value->'cashEffects' as cash_effects,display.value->'warnings' as warnings,
    '0'::text as income_delta,'0'::text as consumption_delta,l.version,l.created_by,l.created_at,l.updated_at,l.reversed_at,
    coalesce((display.value->'outgoing'->>'needsReview')::boolean,false) or coalesce((display.value->'incoming'->>'needsReview')::boolean,false)
      or (l.outgoing_transaction_id is not null and private.transfer_basis(l.household_id,l.outgoing_transaction_id) is distinct from l.outgoing_basis)
      or (l.incoming_transaction_id is not null and private.transfer_basis(l.household_id,l.incoming_transaction_id) is distinct from l.incoming_basis) as needs_review,
    l.outgoing_basis,l.incoming_basis
    from private.transfer_links l join lateral(select private.transfer_preview(l) as value offset 0) display on true;
revoke all on public.transfer_links_read from public,anon,authenticated,service_role;
grant select on public.transfer_links_read to authenticated;

create function private.plan_transfer_link(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare proposed private.transfer_links;previous private.transfer_links;selection jsonb;leg jsonb;outgoing jsonb;incoming jsonb;field text;side text;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['id','kind','outgoing','incoming','fromMemberId','toMemberId']<>'{}'::jsonb
    or coalesce(p_payload->>'kind','') not in('OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT') then raise exception 'Vínculo inválido' using errcode='22023';end if;
  foreach field in array array['id','fromMemberId','toMemberId'] loop
    if jsonb_typeof(p_payload->field) is null or jsonb_typeof(p_payload->field) not in('string','null') then raise exception 'Identificador inválido' using errcode='22023';end if;
  end loop;
  proposed.household_id:=p_household;proposed.id:=(p_payload->>'id')::uuid;proposed.kind:=p_payload->>'kind';proposed.version:=0;
  proposed.from_member_id:=(p_payload->>'fromMemberId')::uuid;proposed.to_member_id:=(p_payload->>'toMemberId')::uuid;
  if proposed.id is not null then
    select * into previous from private.transfer_links where household_id=p_household and id=proposed.id;
    if not found then raise exception 'Vínculo indisponível' using errcode='42501';end if;
    if previous.state='REVERSED' then raise exception 'Vínculo já revertido' using errcode='40001';end if;
    if (proposed.kind,proposed.from_member_id,proposed.to_member_id) is distinct from (previous.kind,previous.from_member_id,previous.to_member_id) then
      raise exception 'Reverta o vínculo antes de alterar o propósito' using errcode='22023';end if;
    proposed.version:=previous.version;
  end if;
  foreach side in array array['outgoing','incoming'] loop
    selection:=p_payload->side;
    if jsonb_typeof(selection) is null or jsonb_typeof(selection) not in('object','null') then raise exception 'Seleção inválida' using errcode='22023';end if;
    if selection<>'null'::jsonb then
      if selection-array['id','version']<>'{}'::jsonb or jsonb_typeof(selection->'id') is distinct from 'string' or jsonb_typeof(selection->'version') is distinct from 'number'
        or coalesce(selection->>'version','')!~'^[1-9][0-9]{0,9}$' then raise exception 'Seleção inválida' using errcode='22023';end if;
      leg:=private.transfer_leg(p_household,(selection->>'id')::uuid);
      if leg is null then raise exception 'Origem indisponível' using errcode='42501';end if;
      if leg->>'version' is distinct from selection->>'version' then raise exception 'Origem alterada' using errcode='40001';end if;
      if leg->>'periodClosed'='true' then raise exception 'Competência fechada' using errcode='P0002';end if;
      if leg->>'cents' is null or leg->>'cents'!~'^[1-9][0-9]{0,14}$' or leg->>'hasObligation'='true' or leg->>'hasPayment'='true' or leg->>'needsReview'='true'
        or leg->>'economicType' not in('UNCLASSIFIED',proposed.kind)
        or (leg->>'activeTransferId' is not null and leg->>'activeTransferId' is distinct from proposed.id::text)
        or leg->>'direction' is distinct from (case when side='outgoing' then 'OUT' else 'IN' end) then raise exception 'Origem incompatível com vínculo' using errcode='22023';end if;
      if (proposed.kind in('OWN_TRANSFER','COUPLE_SETTLEMENT') and leg->>'accountType' not in('BANK','CASH'))
        or (proposed.kind='CARD_PAYMENT' and leg->>'accountType' is distinct from (case when side='incoming' then 'CREDIT_CARD' else leg->>'accountType' end))
        or (proposed.kind='CARD_PAYMENT' and side='outgoing' and leg->>'accountType' not in('BANK','CASH')) then raise exception 'Conta incompatível com propósito' using errcode='22023';end if;
      if side='outgoing' then proposed.outgoing_transaction_id:=(leg->>'id')::uuid;outgoing:=leg;
      else proposed.incoming_transaction_id:=(leg->>'id')::uuid;incoming:=leg;end if;
    end if;
  end loop;
  if outgoing is null and incoming is null then raise exception 'Selecione ao menos uma ponta' using errcode='22023';end if;
  if outgoing is not null and incoming is not null and (outgoing->>'id'=incoming->>'id' or outgoing->>'accountId'=incoming->>'accountId' or outgoing->>'cents'<>incoming->>'cents') then
    raise exception 'Contas ou valores incompatíveis' using errcode='22023';end if;
  if (previous.outgoing_transaction_id is not null and proposed.outgoing_transaction_id is distinct from previous.outgoing_transaction_id)
    or (previous.incoming_transaction_id is not null and proposed.incoming_transaction_id is distinct from previous.incoming_transaction_id) then
    raise exception 'Reverta antes de remover ou substituir uma ponta' using errcode='22023';end if;
  if proposed.kind='COUPLE_SETTLEMENT' then
    if proposed.from_member_id is null or proposed.to_member_id is null or proposed.from_member_id=proposed.to_member_id
      or (select count(*) from public.household_members where household_id=p_household and active and id in(proposed.from_member_id,proposed.to_member_id))<>2 then
      raise exception 'Declare integrantes distintos desta família' using errcode='22023';end if;
  elsif proposed.from_member_id is not null or proposed.to_member_id is not null then raise exception 'Este propósito não atribui integrantes' using errcode='22023';end if;
  proposed.cents:=coalesce((outgoing->>'cents')::bigint,(incoming->>'cents')::bigint);
  proposed.state:=case when outgoing is not null and incoming is not null then 'LINKED' else 'PENDING_COUNTERPART' end;
  return private.transfer_preview(proposed);
end;
$$;
revoke all on function private.plan_transfer_link(uuid,jsonb) from public,anon,authenticated,service_role;

create function public.preview_transfer_link(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  return jsonb_build_object('ok',true,'data',private.plan_transfer_link(actor.household_id,p_payload),'version',1,'correlationId',correlation);
exception when insufficient_privilege or serialization_failure or no_data_found or data_exception or check_violation then
  failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise as pontas, o propósito e as versões do vínculo.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_transfer_link(jsonb) from public,anon;
grant execute on function public.preview_transfer_link(jsonb) to authenticated;

create function public.save_transfer_link(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;previous private.transfer_links;saved private.operation_keys;approved jsonb;before_snapshot jsonb;after_snapshot jsonb;fingerprint text;result jsonb;created uuid;movement_id uuid;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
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
$$;
revoke all on function public.save_transfer_link(jsonb,jsonb,integer,uuid,text) from public,anon;
grant execute on function public.save_transfer_link(jsonb,jsonb,integer,uuid,text) to authenticated;

create function private.plan_transfer_reversal(p_household uuid,p_id uuid,p_version integer) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare link private.transfer_links;leg jsonb;accepted jsonb;
begin
  select * into link from private.transfer_links where household_id=p_household and id=p_id;
  if not found then raise exception 'Vínculo indisponível' using errcode='42501';end if;
  if link.state='REVERSED' or link.version is distinct from p_version then raise exception 'Vínculo alterado' using errcode='40001';end if;
  foreach leg in array array[private.transfer_leg(p_household,link.outgoing_transaction_id),private.transfer_leg(p_household,link.incoming_transaction_id)] loop
    if leg is not null then
      if leg->>'periodClosed'='true' then raise exception 'Competência fechada' using errcode='P0002';end if;
      if leg->>'hasPayment'='true' or leg->>'hasObligation'='true' then raise exception 'Origem possui dependência financeira' using errcode='22023';end if;
    end if;
  end loop;
  foreach accepted in array array[link.outgoing_basis,link.incoming_basis] loop
    if exists(select 1 from public.period_closures where household_id=p_household and period=date_trunc('month',(accepted->>'date')::date)::date and reopened_at is null) then
      raise exception 'Competência aprovada fechada' using errcode='P0002';end if;
  end loop;
  link.state:='REVERSED';return private.transfer_preview(link);
end;
$$;
revoke all on function private.plan_transfer_reversal(uuid,uuid,integer) from public,anon,authenticated,service_role;

create function public.preview_transfer_reversal(p_id uuid,p_version integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  return jsonb_build_object('ok',true,'data',private.plan_transfer_reversal(actor.household_id,p_id,p_version),'version',p_version,'correlationId',correlation);
exception when insufficient_privilege or serialization_failure or no_data_found or data_exception or check_violation then
  failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise o vínculo e suas dependências antes de reverter.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_transfer_reversal(uuid,integer) from public,anon;
grant execute on function public.preview_transfer_reversal(uuid,integer) to authenticated;

create function public.reverse_transfer_link(p_id uuid,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;approved jsonb;before_snapshot jsonb;after_snapshot jsonb;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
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
$$;
revoke all on function public.reverse_transfer_link(uuid,jsonb,integer,uuid,text) from public,anon;
grant execute on function public.reverse_transfer_link(uuid,jsonb,integer,uuid,text) to authenticated;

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
    if exists(select 1 from private.transfer_links l where l.household_id=p_household and l.state<>'REVERSED' and (l.outgoing_transaction_id=movement.id or l.incoming_transaction_id=movement.id) and l.kind is distinct from p_payload->>'economicType') then
      raise exception 'Reverta a transferência antes de alterar seu propósito' using errcode='22023';end if;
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
create or replace function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare application private.classification_rule_applications;movement private.bank_transactions;obligation private.obligations;
begin
  select * into application from private.classification_rule_applications where household_id=p_household and id=p_id;
  if not found then raise exception 'Aplicação indisponível' using errcode='42501';end if;
  if application.state<>'APPLIED' then raise exception 'Aplicação já mudou' using errcode='40001';end if;
  if private.active_transfer_id(p_household,application.transaction_id) is not null then raise exception 'Reverta a transferência antes de desfazer a regra' using errcode='22023';end if;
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
create or replace function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare b private.import_batches;ids uuid[];versions integer[];blocked jsonb;
begin
  select * into b from private.import_batches where id=p_batch and household_id=p_household;
  if not found then raise exception 'Lote indisponível' using errcode='42501';end if;
  select coalesce(array_agg(t.id order by t.id),'{}'),coalesce(array_agg(t.version order by t.id),'{}') into ids,versions from private.bank_transactions t
    where t.household_id=p_household and t.import_batch_id=b.id and t.import_undone_at is null;
  if exists(select 1 from private.bank_transactions t join public.period_closures c on c.household_id=t.household_id and c.period=t.period and c.reopened_at is null where t.household_id=p_household and t.id=any(ids)) then
    blocked:=jsonb_build_object('code','PERIOD_CLOSED','reason','Reabra a competência antes de desfazer a importação.');
  elsif exists(select 1 from private.transfer_links l where l.household_id=p_household and l.state<>'REVERSED' and (l.outgoing_transaction_id=any(ids) or l.incoming_transaction_id=any(ids)))
    or exists(select 1 from private.active_transaction_obligation_links where household_id=p_household and transaction_id=any(ids))
    or exists(select 1 from private.payments where household_id=p_household and transaction_id=any(ids) and status<>'REVERSED')
    or exists(select 1 from private.import_rows r join private.import_batches other on other.household_id=r.household_id and other.id=r.batch_id where r.household_id=p_household and r.transaction_id=any(ids) and other.id<>b.id and other.state<>'UNDONE') then
    blocked:=jsonb_build_object('code','VALIDATION_ERROR','reason','Desfaça primeiro os vínculos, pagamentos e outros lotes que usam esta origem.');end if;
  return jsonb_build_object('approval',jsonb_build_object('batchId',b.id,'version',b.version,'transactionIds',to_jsonb(ids),'transactionVersions',to_jsonb(versions)),'rows',cardinality(ids),'blocked',blocked);
end;
$$;
create or replace function private.guard_undone_file_link() returns trigger language plpgsql security definer set search_path='' as $$
declare undone timestamptz;
begin
  if private.active_transfer_id(new.household_id,new.transaction_id) is not null then raise exception 'Transferência ativa não pode vincular consumo' using errcode='23514';end if;
  select import_undone_at into undone from private.bank_transactions where household_id=new.household_id and id=new.transaction_id for update;
  if undone is not null then raise exception 'Origem desfeita não admite novo vínculo' using errcode='23514';end if;
  return new;
end;
$$;
