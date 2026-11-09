create table private.opening_balances (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),
  as_of date not null check(as_of between '0001-01-01'::date and '9999-12-31'::date),
  posting_date date not null check(posting_date between '0001-01-01'::date and '9999-12-31'::date),
  credit_a_cents bigint not null check(credit_a_cents between -999999999999999 and 999999999999999),
  member_a uuid not null,member_b uuid not null,proposed_by uuid not null,accepted_by uuid,accepted_at timestamptz,
  status text not null check(status in('PENDING','CONFIRMED','REVERSED')),version integer not null default 1,
  created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  unique(household_id,id),check(member_a<>member_b),check(proposed_by in(member_a,member_b)),
  check((accepted_by is null)=(accepted_at is null)),check(accepted_by is null or (accepted_by in(member_a,member_b) and accepted_by<>proposed_by)),
  check((status='PENDING' and version=1 and accepted_by is null and posting_date=as_of)
    or (status='CONFIRMED' and version=2 and accepted_by is not null and posting_date=as_of)
    or (status='REVERSED' and version=case when accepted_by is null then 2 else 3 end)),
  foreign key(household_id,member_a) references public.household_members(household_id,id),
  foreign key(household_id,member_b) references public.household_members(household_id,id),
  foreign key(household_id,proposed_by) references public.household_members(household_id,id),
  foreign key(household_id,accepted_by) references public.household_members(household_id,id)
);
create unique index opening_balance_active on private.opening_balances(household_id) where status<>'REVERSED';
alter table private.opening_balances enable row level security;
revoke all on private.opening_balances from public,anon,authenticated;
grant select on private.opening_balances to authenticated;
create policy opening_read on private.opening_balances for select to authenticated using(private.financial_member(household_id));
create view public.opening_balances_read with(security_invoker=true) as
  select id,household_id,as_of as date,posting_date,credit_a_cents::text as credit_a,(-credit_a_cents)::text as credit_b,
    member_a,member_b,proposed_by,accepted_by,accepted_at,status,version,created_at from private.opening_balances;
revoke all on public.opening_balances_read from public,anon,authenticated;
grant select on public.opening_balances_read to authenticated;

alter table private.settlement_postings alter column payment_id drop not null,alter column payment_version drop not null,
  add column opening_id uuid,add column opening_version integer check(opening_version>0),
  add constraint posting_one_origin check(
    (payment_id is not null and payment_version is not null and opening_id is null and opening_version is null)
    or (payment_id is null and payment_version is null and opening_id is not null and opening_version is not null)),
  add constraint posting_opening_fk foreign key(household_id,opening_id) references private.opening_balances(household_id,id),
  add constraint posting_opening_version unique(opening_id,opening_version,member_id);
create or replace view public.settlement_postings_read with(security_invoker=true) as
  select id,household_id,payment_id,payment_version,member_id,cents::text as cents,posting_date,kind,reverses,opening_id,opening_version from private.settlement_postings;

create function private.opening_transition() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if row(new.id,new.household_id,new.as_of,new.credit_a_cents,new.member_a,new.member_b,new.proposed_by,new.created_at)
    is distinct from row(old.id,old.household_id,old.as_of,old.credit_a_cents,old.member_a,old.member_b,old.proposed_by,old.created_at)
    or new.version<>old.version+1 or old.status='REVERSED' or new.status='PENDING'
    or (old.status='CONFIRMED' and (new.status<>'REVERSED' or row(new.accepted_by,new.accepted_at) is distinct from row(old.accepted_by,old.accepted_at))) then
    raise exception 'Preserve o acordo e use aceite ou reversão' using errcode='23514';end if;
  return new;
end;
$$;
revoke all on function private.opening_transition() from public,anon,authenticated;
create trigger opening_transition before update on private.opening_balances for each row execute function private.opening_transition();
create trigger immutable_opening before delete on private.opening_balances for each row execute function private.immutable_audit();

-- As duas origens compartilham o ledger e a mesma regra de inversão exata.
create function private.posting_reversal_origin() returns trigger language plpgsql security invoker set search_path='' as $$
declare original private.settlement_postings;
begin
  if new.kind='REVERSE' then
    select * into original from private.settlement_postings where id=new.reverses and household_id=new.household_id;
    if not found or original.kind<>'APPLY' or row(new.payment_id,new.opening_id,new.member_id,new.cents)
      is distinct from row(original.payment_id,original.opening_id,original.member_id,-original.cents) then
      raise exception 'Reversão deve negar a mesma origem e integrante' using errcode='23514';end if;
  end if;
  return new;
end;
$$;
revoke all on function private.posting_reversal_origin() from public,anon,authenticated;
create trigger posting_reversal_origin before insert on private.settlement_postings for each row execute function private.posting_reversal_origin();

create function private.check_opening_graph() returns trigger language plpgsql security invoker set search_path='' as $$
declare ids uuid[];item uuid;entry private.opening_balances;applied integer;reversed integer;
begin
  if tg_table_name='opening_balances' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.opening_id end,case when tg_op<>'DELETE' then new.opening_id end];end if;
  for item in select distinct unnest(ids) loop
    select * into entry from private.opening_balances where id=item;if not found then continue;end if;
    select count(*) filter(where kind='APPLY'),count(*) filter(where kind='REVERSE') into applied,reversed from private.settlement_postings where opening_id=item;
    if applied<>(case when entry.accepted_by is null then 0 else 2 end)
      or reversed<>(case when entry.status='REVERSED' and entry.accepted_by is not null then 2 else 0 end) then
      raise exception 'Saldo inicial exige aceite e par completo de postings' using errcode='23514';end if;
    if exists(select 1 from private.settlement_postings s where s.opening_id=item and
      (s.member_id not in(entry.member_a,entry.member_b)
      or (s.kind='APPLY' and (s.opening_version<>2 or s.posting_date<>entry.as_of or s.cents<>case when s.member_id=entry.member_a then entry.credit_a_cents else -entry.credit_a_cents end))
      or (s.kind='REVERSE' and (s.opening_version<>3 or s.posting_date<>entry.posting_date)))) then
      raise exception 'Posting diverge do saldo inicial aprovado' using errcode='23514';end if;
    if coalesce((select sum(cents) from private.settlement_postings where opening_id=item),0)<>0 then
      raise exception 'Saldo inicial bilateral deve somar zero' using errcode='23514';end if;
    if entry.status='REVERSED' and exists(select 1 from private.settlement_postings s where s.opening_id=item and s.kind='APPLY'
      and not exists(select 1 from private.settlement_postings r where r.reverses=s.id and r.opening_id=item)) then
      raise exception 'Reversão deve anular ambos os postings originais' using errcode='23514';end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.check_opening_graph() from public,anon,authenticated;
create constraint trigger opening_conservation after insert or update or delete on private.opening_balances deferrable initially deferred for each row execute function private.check_opening_graph();
create constraint trigger opening_postings_conservation after insert or update or delete on private.settlement_postings deferrable initially deferred for each row execute function private.check_opening_graph();

create function private.opening_snapshot(entry private.opening_balances) returns jsonb language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('id',entry.id,'date',entry.as_of,'postingDate',entry.posting_date,
    'members',jsonb_build_array(entry.member_a,entry.member_b),'credits',jsonb_build_array(entry.credit_a_cents::text,(-entry.credit_a_cents)::text),
    'proposedBy',entry.proposed_by,'acceptedBy',entry.accepted_by,'status',entry.status,'version',entry.version);
$$;
revoke all on function private.opening_snapshot(private.opening_balances) from public,anon,authenticated;

create function public.propose_opening_balance(p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;entry private.opening_balances;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;
  people uuid[];posting date;a bigint;b bigint;n integer;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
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
$$;
revoke all on function public.propose_opening_balance(jsonb,integer,uuid,text) from public,anon;grant execute on function public.propose_opening_balance(jsonb,integer,uuid,text) to authenticated;

create function public.accept_opening_balance(p_id uuid,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;entry private.opening_balances;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;previous jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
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
$$;
revoke all on function public.accept_opening_balance(uuid,integer,uuid,text) from public,anon;grant execute on function public.accept_opening_balance(uuid,integer,uuid,text) to authenticated;

create function public.reverse_opening_balance(p_id uuid,p_date text,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;entry private.opening_balances;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;previous jsonb;posting date;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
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
$$;
revoke all on function public.reverse_opening_balance(uuid,text,integer,uuid,text) from public,anon;grant execute on function public.reverse_opening_balance(uuid,text,integer,uuid,text) to authenticated;
