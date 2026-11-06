create table private.payments (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),transaction_id uuid not null,
  amount_cents bigint not null check(amount_cents between 1 and 999999999999999),paid_on date not null,posting_date date not null,
  source text not null default 'MANUAL' check(source='MANUAL'),status text not null check(status in ('PROVISIONAL','CONFIRMED','REVERSED')),
  member_a uuid not null,member_b uuid not null,reported_by uuid not null,confirmed_by uuid,confirmed_at timestamptz,
  version integer not null default 1 check(version>0),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  check(member_a<>member_b),check(paid_on between '0001-01-01'::date and '9999-12-31'::date),check(posting_date between '0001-01-01'::date and '9999-12-31'::date),
  check((confirmed_by is null)=(confirmed_at is null)),check(status<>'PROVISIONAL' or confirmed_by is null),check(status<>'CONFIRMED' or confirmed_by is not null),
  unique(household_id,id),unique(transaction_id),
  foreign key(household_id,transaction_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,member_a) references public.household_members(household_id,id),foreign key(household_id,member_b) references public.household_members(household_id,id),
  foreign key(household_id,reported_by) references public.household_members(household_id,id),foreign key(household_id,confirmed_by) references public.household_members(household_id,id)
);
create index payments_period on private.payments(household_id,posting_date,id);
create table private.payment_contributions (
  household_id uuid not null,payment_id uuid not null,payment_version integer not null check(payment_version>0),member_id uuid not null,
  cents bigint not null check(cents between 0 and 999999999999999),created_at timestamptz not null default now(),primary key(payment_id,payment_version,member_id),
  foreign key(household_id,payment_id) references private.payments(household_id,id),foreign key(household_id,member_id) references public.household_members(household_id,id)
);
create index contributions_member on private.payment_contributions(household_id,member_id,payment_id);
create table private.payment_allocations (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,payment_id uuid not null,payment_version integer not null check(payment_version>0),obligation_id uuid not null,
  cents bigint not null check(cents between 1 and 999999999999999),financed_a_cents bigint not null check(financed_a_cents between 0 and 999999999999999),financed_b_cents bigint not null check(financed_b_cents between 0 and 999999999999999),
  basis text not null default 'CASH_PURCHASE' check(basis='CASH_PURCHASE'),created_at timestamptz not null default now(),
  check(financed_a_cents+financed_b_cents=cents),unique(household_id,id),unique(payment_id,payment_version,obligation_id),
  foreign key(household_id,payment_id) references private.payments(household_id,id),foreign key(household_id,obligation_id) references private.obligations(household_id,id)
);
create index allocations_obligation on private.payment_allocations(household_id,obligation_id,payment_id);
create table private.settlement_postings (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,payment_id uuid not null,payment_version integer not null check(payment_version>0),member_id uuid not null,
  cents bigint not null check(cents between -999999999999999 and 999999999999999),posting_date date not null check(posting_date between '0001-01-01'::date and '9999-12-31'::date),
  kind text not null check(kind in ('APPLY','REVERSE')),reverses uuid unique,created_at timestamptz not null default now(),
  check((kind='APPLY')=(reverses is null)),unique(household_id,id),unique(payment_id,payment_version,member_id),
  foreign key(household_id,payment_id) references private.payments(household_id,id),foreign key(household_id,member_id) references public.household_members(household_id,id),
  foreign key(household_id,reverses) references private.settlement_postings(household_id,id)
);
create index postings_member on private.settlement_postings(household_id,member_id,posting_date,id);
alter table private.payments enable row level security;
alter table private.payment_contributions enable row level security;
alter table private.payment_allocations enable row level security;
alter table private.settlement_postings enable row level security;
revoke all on private.payments,private.payment_contributions,private.payment_allocations,private.settlement_postings from public,anon,authenticated;
grant select on private.payments,private.payment_contributions,private.payment_allocations,private.settlement_postings to authenticated;
create policy payments_read on private.payments for select to authenticated using(private.financial_member(household_id));
create policy contributions_read on private.payment_contributions for select to authenticated using(private.financial_member(household_id));
create policy allocations_read on private.payment_allocations for select to authenticated using(private.financial_member(household_id));
create policy postings_read on private.settlement_postings for select to authenticated using(private.financial_member(household_id));
create view public.payments_read with(security_invoker=true) as select id,household_id,transaction_id,amount_cents::text as amount,paid_on,posting_date,source,status,member_a,member_b,reported_by,confirmed_by,confirmed_at,version,created_at from private.payments;
create view public.payment_contributions_read with(security_invoker=true) as select household_id,payment_id,payment_version,member_id,cents::text as cents from private.payment_contributions;
create view public.payment_allocations_read with(security_invoker=true) as select id,household_id,payment_id,payment_version,obligation_id,cents::text as cents,financed_a_cents::text as financed_a,financed_b_cents::text as financed_b,basis from private.payment_allocations;
create view public.settlement_postings_read with(security_invoker=true) as select id,household_id,payment_id,payment_version,member_id,cents::text as cents,posting_date,kind,reverses from private.settlement_postings;
create view public.settlement_balances_read with(security_invoker=true) as
  select m.household_id,m.id as member_id,
    coalesce((select sum(s.cents) from private.settlement_postings s where s.household_id=m.household_id and s.member_id=m.id),0)::text as confirmed,
    coalesce((select sum(c.cents-coalesce((select sum(case when c.member_id=p.member_a then a.financed_a_cents else a.financed_b_cents end)
      from private.payment_allocations a where a.household_id=p.household_id and a.payment_id=p.id and a.payment_version=p.version),0))
      from private.payment_contributions c join private.payments p on p.id=c.payment_id and p.version=c.payment_version
      where p.household_id=m.household_id and c.household_id=m.household_id and c.member_id=m.id and p.status='PROVISIONAL'),0)::text as provisional
  from public.household_members m where m.active and private.financial_member(m.household_id);
revoke all on public.payments_read,public.payment_contributions_read,public.payment_allocations_read,public.settlement_postings_read,public.settlement_balances_read from public,anon,authenticated;
grant select on public.payments_read,public.payment_contributions_read,public.payment_allocations_read,public.settlement_postings_read,public.settlement_balances_read to authenticated;

create trigger immutable_contribution before update or delete on private.payment_contributions for each row execute function private.immutable_audit();
create trigger immutable_allocation before update or delete on private.payment_allocations for each row execute function private.immutable_audit();
create trigger immutable_posting before update or delete on private.settlement_postings for each row execute function private.immutable_audit();
create function private.payment_transition() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if row(new.id,new.household_id,new.transaction_id,new.amount_cents,new.paid_on,new.source,new.member_a,new.member_b,new.reported_by)
    is distinct from row(old.id,old.household_id,old.transaction_id,old.amount_cents,old.paid_on,old.source,old.member_a,old.member_b,old.reported_by)
    or new.version<>old.version+1 or (old.status='CONFIRMED' and new.status<>'REVERSED') then
    raise exception 'Preserve a origem e reverta o pagamento antes de reaplicar' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function private.payment_transition() from public,anon,authenticated;
create trigger payment_transition before update on private.payments for each row execute function private.payment_transition();

create function private.check_payment_graph() returns trigger language plpgsql security invoker set search_path='' as $$
declare ids uuid[];item uuid;entry private.payments;gen integer;contributed numeric;allocated numeric;funded_a numeric;funded_b numeric;counted integer;obligation private.obligations;
begin
  if tg_table_name='payments' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.payment_id end,case when tg_op<>'DELETE' then new.payment_id end];end if;
  for item in select distinct unnest(ids) loop
    select * into entry from private.payments p where p.id=item;if not found then continue;end if;
    if not exists(select 1 from private.payment_contributions c where c.payment_id=item) then raise exception 'Pagamento exige contribuições e alocações' using errcode='23514';end if;
    for gen in select c.payment_version from private.payment_contributions c where c.payment_id=item union select a.payment_version from private.payment_allocations a where a.payment_id=item loop
      select count(*),sum(c.cents) into counted,contributed from private.payment_contributions c where c.payment_id=item and c.payment_version=gen;
      select sum(a.cents),sum(a.financed_a_cents),sum(a.financed_b_cents) into allocated,funded_a,funded_b from private.payment_allocations a where a.payment_id=item and a.payment_version=gen;
      if gen>entry.version or counted<>2 or contributed is distinct from entry.amount_cents::numeric or allocated is distinct from contributed
        or exists(select 1 from private.payment_contributions c where c.payment_id=item and c.payment_version=gen and c.member_id not in(entry.member_a,entry.member_b)) then
        raise exception 'Pagamento, contribuições e alocações devem conservar o valor' using errcode='23514';end if;
      if exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=gen and s.kind='APPLY') and exists(
        select 1 from private.settlement_postings s join private.payment_contributions c on c.payment_id=s.payment_id and c.payment_version=s.payment_version and c.member_id=s.member_id
        where s.payment_id=item and s.payment_version=gen and s.kind='APPLY' and s.cents<>c.cents-case when s.member_id=entry.member_a then funded_a else funded_b end) then
        raise exception 'Crédito deve corresponder à contribuição menos responsabilidade' using errcode='23514';end if;
    end loop;
    for gen in select distinct s.payment_version from private.settlement_postings s where s.payment_id=item loop
      if gen>entry.version or (exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=gen and s.kind='APPLY')
        and (select count(*) from private.payment_contributions c where c.payment_id=item and c.payment_version=gen)<>2) then raise exception 'Posting exige geração válida de pagamento' using errcode='23514';end if;
      if (select count(*)<>2 or sum(s.cents)<>0 or count(distinct s.kind)<>1 or bool_or(s.member_id not in(entry.member_a,entry.member_b))
        from private.settlement_postings s where s.payment_id=item and s.payment_version=gen) then raise exception 'Postings bilaterais exigem soma zero' using errcode='23514';end if;
    end loop;
    if exists(select 1 from private.settlement_postings s left join private.settlement_postings original on original.id=s.reverses
      where s.payment_id=item and s.kind='REVERSE' and (original.kind<>'APPLY' or original.payment_id<>item or original.member_id<>s.member_id or s.cents<>-original.cents)) then
      raise exception 'Reversão deve negar o snapshot original' using errcode='23514';end if;
    if exists(select 1 from private.settlement_postings s where s.payment_id=item and s.kind='APPLY' and not exists(select 1 from private.settlement_postings reversal where reversal.reverses=s.id)
      and (entry.status<>'CONFIRMED' or s.payment_version<>entry.version)) then raise exception 'Crédito anterior precisa ser revertido' using errcode='23514';end if;
    if entry.status='CONFIRMED' and ((select count(*) from private.settlement_postings s where s.payment_id=item and s.payment_version=entry.version and s.kind='APPLY')<>2
      or (select count(*) from private.payment_contributions c where c.payment_id=item and c.payment_version=entry.version)<>2) then
      raise exception 'Confirmação exige alocações e postings completos' using errcode='23514';end if;
    if entry.status='PROVISIONAL' and exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=entry.version) then
      raise exception 'Provisório não gera crédito confirmado' using errcode='23514';end if;
    for obligation in select distinct o.* from private.obligations o join private.payment_allocations a on a.obligation_id=o.id where a.payment_id=item loop
      if obligation.snapshot->'members' is distinct from jsonb_build_array(entry.member_a,entry.member_b) then raise exception 'Integrantes divergem da responsabilidade aprovada' using errcode='23514';end if;
      select coalesce(sum(a.cents),0),coalesce(sum(a.financed_a_cents),0),coalesce(sum(a.financed_b_cents),0) into allocated,funded_a,funded_b
        from private.payment_allocations a join private.payments p on p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED' where a.household_id=entry.household_id and a.obligation_id=obligation.id;
      if allocated>obligation.total_cents or funded_a>(obligation.snapshot->'shares'->>0)::bigint or funded_b>(obligation.snapshot->'shares'->>1)::bigint then
        raise exception 'Alocações excedem saldo da obrigação' using errcode='23514';end if;
    end loop;
  end loop;
  return null;
end;
$$;
revoke all on function private.check_payment_graph() from public,anon,authenticated;
create constraint trigger payments_conservation after insert or update or delete on private.payments deferrable initially deferred for each row execute function private.check_payment_graph();
create constraint trigger contributions_conservation after insert or update or delete on private.payment_contributions deferrable initially deferred for each row execute function private.check_payment_graph();
create constraint trigger allocations_conservation after insert or update or delete on private.payment_allocations deferrable initially deferred for each row execute function private.check_payment_graph();
create constraint trigger postings_conservation after insert or update or delete on private.settlement_postings deferrable initially deferred for each row execute function private.check_payment_graph();

create function private.plan_payment(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare movement private.bank_transactions;account private.accounts;payment private.payments;people uuid[];posting date;confirmed boolean;paid_a bigint;paid_b bigint;
  link record;used_a bigint;used_b bigint;financed bigint[];total_a bigint:=0;total_b bigint:=0;total numeric:=0;number integer:=0;credit bigint[];allocations jsonb:='[]';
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
  if not found then raise exception 'Movimento indisponível' using errcode='42501';end if;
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
  for link in select l.obligation_id,l.cents,o.total_cents,o.snapshot,c.kind,c.description from private.transaction_obligation_links l
    join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    where l.household_id=p_household and l.transaction_id=movement.id order by l.obligation_id loop
    number:=number+1;
    -- shortcut: até 100 alocações por movimento; ampliar somente com um fluxo de conciliação em lote.
    if number>100 or link.kind<>'ONE_OFF' or link.snapshot->'members' is distinct from to_jsonb(people) then raise exception 'Base de responsabilidade indisponível' using errcode='22023';end if;
    select coalesce(sum(a.financed_a_cents),0)::bigint,coalesce(sum(a.financed_b_cents),0)::bigint into used_a,used_b
      from private.payment_allocations a join private.payments p on p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED' where a.household_id=p_household and a.obligation_id=link.obligation_id;
    if link.cents>link.total_cents-used_a-used_b then raise exception 'Alocação excede saldo confirmado' using errcode='P0003';end if;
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
revoke all on function private.plan_payment(uuid,jsonb) from public,anon,authenticated;

create function public.preview_payment(p_payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;plan jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Confira a segurança e o acesso da sessão.','correlationId',correlation);end if;
  plan:=private.plan_payment(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'data',plan,'version',greatest((plan->>'paymentVersion')::int,1),'correlationId',correlation);
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise o movimento vinculado, as contribuições e a confirmação em espécie.','correlationId',correlation);
  when insufficient_privilege then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data de lançamento em competência aberta.','correlationId',correlation);
  when too_many_rows then return jsonb_build_object('ok',false,'code','ALLOCATION_EXCEEDS_BALANCE','message','O pagamento excede o saldo ainda aberto. Revise os pagamentos confirmados.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_payment(jsonb) from public,anon;grant execute on function public.preview_payment(jsonb) to authenticated;

create function public.record_payment(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;payment private.payments;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;plan jsonb;item jsonb;
  created uuid;generation integer;people uuid[];confirmed boolean;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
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
$$;
revoke all on function public.record_payment(jsonb,jsonb,integer,uuid,text) from public,anon;grant execute on function public.record_payment(jsonb,jsonb,integer,uuid,text) to authenticated;

create function public.reverse_payment(p_id uuid,p_date text,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;payment private.payments;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;
  posting date;generation integer;credit_a bigint:=0;credit_b bigint:=0;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_id is null or p_key is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or p_date is null or p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a data, o motivo e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_date,p_version,p_reason)::text,'sha256'),'hex');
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
$$;
revoke all on function public.reverse_payment(uuid,text,integer,uuid,text) from public,anon;grant execute on function public.reverse_payment(uuid,text,integer,uuid,text) to authenticated;
