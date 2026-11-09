create sequence private.payment_projection_order;
revoke all on sequence private.payment_projection_order from public,anon,authenticated;
alter table private.payments add column projection_order bigint not null default nextval('private.payment_projection_order');

-- A ordem dos relatos não depende do relógio e não altera os snapshots confirmados.
create function private.order_provisional_payment() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.status='PROVISIONAL' then new.projection_order:=nextval('private.payment_projection_order');end if;
  return new;
end;
$$;
revoke all on function private.order_provisional_payment() from public,anon,authenticated;
create trigger order_provisional_payment before update on private.payments for each row execute function private.order_provisional_payment();

create function private.provisional_allocations(p_exclude uuid default null) returns table(id uuid,financed_a bigint,financed_b bigint)
language plpgsql stable security definer set search_path='' as $$
declare selected_household uuid;
begin
  select m.household_id into selected_household from public.household_members m where m.user_id=(select auth.uid()) and m.active;
  if selected_household is null or not private.financial_member(selected_household) then return;end if;
  return query
    with confirmed as (
      select a.obligation_id,sum(a.financed_a_cents)::bigint as used_a,sum(a.financed_b_cents)::bigint as used_b
      from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      where a.household_id=selected_household and p.status='CONFIRMED' and p.id is distinct from p_exclude group by a.obligation_id
    ), pending as (
      select a.id,a.cents,o.snapshot,coalesce(c.used_a,0) as used_a,coalesce(c.used_b,0) as used_b,
        (sum(a.cents) over(partition by a.obligation_id order by p.projection_order,p.id rows unbounded preceding))::bigint as accumulated
      from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      join private.obligations o on o.household_id=a.household_id and o.id=a.obligation_id
      left join confirmed c on c.obligation_id=a.obligation_id
      where a.household_id=selected_household and p.status='PROVISIONAL' and p.id is distinct from p_exclude
    ), projected as (
      select a.id,
        private.funded_responsibility(a.accumulated,(a.snapshot->'shares'->>0)::bigint,(a.snapshot->'shares'->>1)::bigint,a.used_a,a.used_b) as after_shares,
        private.funded_responsibility(a.accumulated-a.cents,(a.snapshot->'shares'->>0)::bigint,(a.snapshot->'shares'->>1)::bigint,a.used_a,a.used_b) as before_shares
      from pending a
    ) select p.id,(p.after_shares)[1]-(p.before_shares)[1],(p.after_shares)[2]-(p.before_shares)[2] from projected p;
end;
$$;
revoke all on function private.provisional_allocations(uuid) from public,anon;
grant execute on function private.provisional_allocations(uuid) to authenticated;

create or replace view public.payment_allocations_read with(security_invoker=true) as
  select a.id,a.household_id,a.payment_id,a.payment_version,a.obligation_id,a.cents::text as cents,
    (case when p.status='PROVISIONAL' and p.version=a.payment_version then f.financed_a else a.financed_a_cents end)::text as financed_a,
    (case when p.status='PROVISIONAL' and p.version=a.payment_version then f.financed_b else a.financed_b_cents end)::text as financed_b,a.basis
  from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id
  left join private.provisional_allocations() f on f.id=a.id;

create or replace view public.settlement_balances_read with(security_invoker=true) as
  with projected as materialized (
    select a.household_id,a.payment_id,a.payment_version,sum(f.financed_a) as financed_a,sum(f.financed_b) as financed_b
    from private.provisional_allocations() f join private.payment_allocations a on a.id=f.id
    group by a.household_id,a.payment_id,a.payment_version
  ) select m.household_id,m.id as member_id,
    coalesce((select sum(s.cents) from private.settlement_postings s where s.household_id=m.household_id and s.member_id=m.id),0)::text as confirmed,
    coalesce((select sum(c.cents-case when c.member_id=p.member_a then f.financed_a else f.financed_b end)
      from private.payment_contributions c join private.payments p on p.household_id=c.household_id and p.id=c.payment_id and p.version=c.payment_version
      join projected f on f.household_id=p.household_id and f.payment_id=p.id and f.payment_version=p.version
      where p.household_id=m.household_id and c.member_id=m.id and p.status='PROVISIONAL'),0)::text as provisional
  from public.household_members m where m.active and private.financial_member(m.household_id);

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

create or replace function private.check_payment_graph() returns trigger language plpgsql security invoker set search_path='' as $$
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
      select coalesce(sum(a.cents),0) into allocated from private.payment_allocations a
        join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
        where a.household_id=entry.household_id and a.obligation_id=obligation.id and p.status in('CONFIRMED','PROVISIONAL');
      if allocated>obligation.total_cents then raise exception 'O conjunto ativo excede o devido' using errcode='23514';end if;
    end loop;
  end loop;
  return null;
end;
$$;

create function private.payment_reversal_plan(p_household uuid,p_id uuid,p_date text,p_version integer) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare payment private.payments;posting date;before_a numeric;before_b numeric;after_a numeric;after_b numeric;paid_a bigint:=0;paid_b bigint:=0;credit_a numeric:=0;credit_b numeric:=0;
begin
  if not private.financial_member(p_household) then raise exception 'Acesso indisponível' using errcode='42501';end if;
  if p_id is null or p_version is null or p_version<1 or p_date is null or p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Prévia inválida' using errcode='22023';end if;
  select * into payment from private.payments where household_id=p_household and id=p_id;
  if not found then raise exception 'Origem indisponível' using errcode='42501';end if;
  if payment.version<>p_version or payment.status='REVERSED' then raise exception 'Origem alterada' using errcode='40001';end if;
  posting:=p_date::date;
  if posting not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023';end if;
  if exists(select 1 from public.period_closures where household_id=p_household and period=make_date(extract(year from posting)::int,extract(month from posting)::int,1) and reopened_at is null) then raise exception 'Competência fechada' using errcode='P0002';end if;
  select coalesce(sum(f.financed_a),0),coalesce(sum(f.financed_b),0) into before_a,before_b from private.provisional_allocations() f;
  select coalesce(sum(f.financed_a),0),coalesce(sum(f.financed_b),0) into after_a,after_b from private.provisional_allocations(p_id) f;
  if payment.status='PROVISIONAL' then
    select coalesce(sum(c.cents) filter(where c.member_id=payment.member_a),0)::bigint,coalesce(sum(c.cents) filter(where c.member_id=payment.member_b),0)::bigint into paid_a,paid_b
      from private.payment_contributions c where c.household_id=p_household and c.payment_id=p_id and c.payment_version=p_version;
  else
    select coalesce(sum(-s.cents) filter(where s.member_id=payment.member_a),0),coalesce(sum(-s.cents) filter(where s.member_id=payment.member_b),0) into credit_a,credit_b
      from private.settlement_postings s where s.household_id=p_household and s.payment_id=p_id and s.payment_version=p_version and s.kind='APPLY';
  end if;
  return jsonb_build_object('id',p_id,'date',posting,'version',p_version,'status',payment.status,'members',jsonb_build_array(payment.member_a,payment.member_b),
    'confirmedDelta',jsonb_build_array(credit_a::text,credit_b::text),'provisionalDelta',jsonb_build_array((before_a-after_a-paid_a)::text,(before_b-after_b-paid_b)::text));
end;
$$;
revoke all on function private.payment_reversal_plan(uuid,uuid,text,integer) from public,anon,authenticated;

create function public.preview_payment_reversal(p_id uuid,p_date text,p_version integer) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;failure text;correlation uuid:=gen_random_uuid();plan jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  plan:=private.payment_reversal_plan(actor.household_id,p_id,p_date,p_version);
  return jsonb_build_object('ok',true,'data',plan,'version',p_version,'correlationId',correlation);
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise a data da reversão.','correlationId',correlation);
  when serialization_failure then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','O pagamento mudou. Atualize e revise novamente.','correlationId',correlation);
  when insufficient_privilege then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data em competência aberta.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_payment_reversal(uuid,text,integer) from public,anon;
grant execute on function public.preview_payment_reversal(uuid,text,integer) to authenticated;

drop function public.reverse_payment(uuid,text,integer,uuid,text);
create function public.reverse_payment(p_id uuid,p_date text,p_version integer,p_key uuid,p_reason text,p_preview jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;payment private.payments;saved private.operation_keys;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;plan jsonb;
  posting date;generation integer;credit_a bigint:=0;credit_b bigint:=0;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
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
$$;
revoke all on function public.reverse_payment(uuid,text,integer,uuid,text,jsonb) from public,anon;
grant execute on function public.reverse_payment(uuid,text,integer,uuid,text,jsonb) to authenticated;
