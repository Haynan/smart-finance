create table private.bank_reconciliation_versions (
  household_id uuid not null,
  payment_id uuid not null,
  payment_version integer not null check(payment_version>0),
  snapshot jsonb not null,
  proof jsonb not null,
  transaction_ids uuid[] not null check(cardinality(transaction_ids)>0),
  batch_ids uuid[] not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(payment_id,payment_version),
  unique(household_id,payment_id,payment_version),
  foreign key(household_id,payment_id) references private.payments(household_id,id)
);
create index bank_reconciliations_household on private.bank_reconciliation_versions(household_id,payment_id);
alter table private.bank_reconciliation_versions enable row level security;
revoke all on private.bank_reconciliation_versions from public,anon,authenticated,service_role;
create trigger immutable_bank_reconciliation before update or delete on private.bank_reconciliation_versions
  for each row execute function private.immutable_audit();

create table private.bank_reconciliation_reports (
  household_id uuid not null,
  payment_id uuid not null,
  payment_version integer not null,
  occurrence_id uuid not null,
  report_version integer not null check(report_version>0),
  paid_on date not null,
  cents bigint not null check(cents>0),
  actor_id uuid not null,
  primary key(payment_id,payment_version,occurrence_id,report_version),
  foreign key(household_id,payment_id,payment_version) references private.bank_reconciliation_versions(household_id,payment_id,payment_version),
  foreign key(household_id,occurrence_id) references private.recurrence_occurrences(household_id,id),
  foreign key(household_id,actor_id) references public.household_members(household_id,id)
);
create index bank_reconciliation_reports_occurrence on private.bank_reconciliation_reports(household_id,occurrence_id,report_version);
alter table private.bank_reconciliation_reports enable row level security;
create policy bank_reconciliation_reports_read on private.bank_reconciliation_reports for select to authenticated
  using(private.financial_member(household_id));
revoke all on private.bank_reconciliation_reports from public,anon,authenticated,service_role;
grant select on private.bank_reconciliation_reports to authenticated;
create trigger immutable_bank_reconciliation_report before update or delete on private.bank_reconciliation_reports
  for each row execute function private.immutable_audit();

alter table private.payment_allocations drop constraint payment_allocations_check1;
alter table private.payment_allocations add constraint payment_allocation_basis check(
  (basis in('CASH_PURCHASE','BANK_RECONCILIATION') and card_bill_item_id is null)
  or (basis='OWN_CARD_PAYMENT' and card_bill_item_id is not null)
);

create or replace view public.calendar_occurrences_read with(security_invoker=true) as
  select o.*,r.paid_on as reported_paid_on,r.cents::text as reported_cents,r.version as reported_version,
    case
      when o.payment_status in('SETTLED','PARTIAL') then o.payment_status
      when (r.occurrence_id is not null and matched.payment_id is null) or exists(
        select from private.payment_allocations a join private.payments p
          on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
        where a.household_id=o.household_id and a.obligation_id=o.obligation_id and p.status='PROVISIONAL') then 'REPORTED'
      when o.overdue then 'MISSING_PAYMENT'
      else o.payment_status
    end as calendar_payment_status,
    matched.payment_id as reported_payment_id,matched.payment_version as reported_payment_version
  from public.recurrence_occurrences_read o left join private.recurrence_payment_reports r
    on r.household_id=o.household_id and r.occurrence_id=o.id
  left join lateral (
    select l.payment_id,l.payment_version from private.bank_reconciliation_reports l
    join private.payments p on p.household_id=l.household_id and p.id=l.payment_id and p.version=l.payment_version and p.status='CONFIRMED'
    where l.household_id=r.household_id and l.occurrence_id=r.occurrence_id and l.report_version=r.version
    order by l.payment_id limit 1
  ) matched on true;

create function private.bank_reconciliation_source_used(p_household uuid,p_ids uuid[],p_batch uuid default null)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(
    select from private.bank_reconciliation_versions v join private.payments p
      on p.household_id=v.household_id and p.id=v.payment_id and p.version=v.payment_version and p.status='CONFIRMED'
    where v.household_id=p_household and (v.transaction_ids&&p_ids or p_batch=any(v.batch_ids))
  );
$$;

create function private.bank_reconciliation_origin(p_movement private.bank_transactions)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  sources uuid[];
  dates date[];
  batches uuid[];
  proof jsonb;
begin
  if p_movement.import_undone_at is not null or p_movement.cents<=0 or p_movement.cents is null
    or p_movement.direction<>'OUT' or p_movement.currency<>'BRL'
    or (p_movement.status<>'POSTED' and (p_movement.source<>'MANUAL' or p_movement.status<>'PENDING'))
    or p_movement.economic_type not in('UNCLASSIFIED','EXPENSE','FEE')
    or not exists(select from private.accounts a where a.household_id=p_movement.household_id and a.id=p_movement.account_id and a.type='BANK')
    or private.effective_transaction_id(p_movement.household_id,p_movement.id)<>p_movement.id
    or private.classification_origin_pending(p_movement)
  then raise exception 'Movimento indisponível para conciliação.' using errcode='22023';end if;
  select array_agg(id order by id) into sources from private.identity_group(p_movement.household_id,p_movement.id);
  if exists(select from private.transfer_links l where l.household_id=p_movement.household_id and l.state<>'REVERSED'
      and (l.outgoing_transaction_id=any(sources) or l.incoming_transaction_id=any(sources)))
    or exists(select from private.card_bill_items i where i.household_id=p_movement.household_id and i.transaction_id=any(sources) and i.removed_at is null)
    or private.card_adjustment_transaction_used(p_movement.household_id,sources)
  then raise exception 'A origem já representa transferência ou fatura.' using errcode='22023';end if;

  with physical as materialized (
    select t.* from private.bank_transactions t
      where t.household_id=p_movement.household_id and t.id=any(sources)
        and t.status='POSTED' and t.account_id=p_movement.account_id and t.cents=p_movement.cents
        and t.direction='OUT' and t.currency='BRL' and t.import_undone_at is null
        and t.economic_type in('UNCLASSIFIED','EXPENSE','FEE') and private.payment_statement_row(t)
  ), batch_rows as materialized (
    select distinct b.id,b.version,b.ctid::text as stamp
      from private.import_rows r join private.import_batches b on b.household_id=r.household_id and b.id=r.batch_id
      where r.household_id=p_movement.household_id and r.transaction_id=any(sources) and b.state='COMPLETE'
  ), components as (
    select 'MOVEMENT' as kind,t.id,t.version::text as version,t.xmin::text||':'||t.ctid::text as stamp,
      jsonb_build_object('postedOn',t.civil_date,'status',t.status,'source',t.source,'accountId',t.account_id,'cents',t.cents::text) as detail
      from private.bank_transactions t where t.household_id=p_movement.household_id and t.id=any(sources)
    union all
    select 'PROVIDER',r.id,r.xmin::text,r.ctid::text,jsonb_build_object('transactionId',r.transaction_id,'accountRefId',r.account_ref_id)
      from private.external_transaction_refs r where r.household_id=p_movement.household_id and r.transaction_id=any(sources)
    union all
    select 'FILE_ROW',r.id,r.xmin::text,r.ctid::text,jsonb_build_object('transactionId',r.transaction_id,'batchId',r.batch_id)
      from private.import_rows r where r.household_id=p_movement.household_id and r.transaction_id=any(sources)
    union all select 'FILE_BATCH',b.id,b.version::text,b.stamp,null from batch_rows b
    union all
    select 'MERGE',m.id,m.version::text,m.ctid::text,jsonb_build_object('canonicalId',m.canonical_id,'shadowId',m.shadow_id)
      from private.transaction_duplicate_merges m where m.household_id=p_movement.household_id and m.canonical_id=p_movement.id and m.state='ACTIVE'
  )
  select (select array_agg(distinct p.civil_date) from physical p),
    array(select b.id from batch_rows b order by b.id),
    (select jsonb_agg(jsonb_build_object('kind',c.kind,'id',c.id,'version',c.version,'stamp',c.stamp,'detail',c.detail)
       order by c.kind,c.id) from components c)
    into dates,batches,proof;
  if coalesce(cardinality(dates),0)<>1 or dates[1] is null then
    raise exception 'A origem exige uma data de liquidação bancária inequívoca.' using errcode='22023';end if;
  return jsonb_build_object('proof',proof,'paidOn',dates[1],'transactionIds',sources,'batchIds',batches);
end;$$;

create function private.bank_reconciliation_month_open(p_household uuid,p_day date) returns boolean
language sql stable security invoker set search_path='' as $$
  select not exists(select from public.period_closures c where c.household_id=p_household
    and c.period=date_trunc('month',p_day::timestamp)::date and c.reopened_at is null);
$$;


create or replace function private.check_payment_graph() returns trigger language plpgsql security definer set search_path='' as $$
declare ids uuid[];item uuid;entry private.payments;gen integer;contributed numeric;pending numeric;allocated numeric;funded_a numeric;funded_b numeric;counted integer;obligation private.obligations;is_bank boolean;
begin
  if tg_table_name='payments' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.payment_id end,case when tg_op<>'DELETE' then new.payment_id end];end if;
  for item in select distinct unnest(ids) loop
    select * into entry from private.payments p where p.id=item;if not found then continue;end if;
    if not exists(select 1 from private.payment_contributions c where c.payment_id=item) then raise exception 'Pagamento exige contribuições e alocações' using errcode='23514';end if;
    for gen in select c.payment_version from private.payment_contributions c where c.payment_id=item union select a.payment_version from private.payment_allocations a where a.payment_id=item loop
      is_bank:=exists(select from private.bank_reconciliation_versions v where v.payment_id=item and v.payment_version=gen);
      select count(*),sum(c.cents),sum(c.pending_cents) into counted,contributed,pending from private.payment_contributions c where c.payment_id=item and c.payment_version=gen;
      select coalesce(sum(a.cents),0),coalesce(sum(a.financed_a_cents),0),coalesce(sum(a.financed_b_cents),0) into allocated,funded_a,funded_b from private.payment_allocations a where a.payment_id=item and a.payment_version=gen;
      if gen>entry.version or counted<>2 or contributed is distinct from entry.amount_cents::numeric or allocated+pending is distinct from contributed
        or (entry.card_bill_id is null and (
          (not is_bank and pending<>0) or (is_bank and allocated=0)
          or exists(select from private.payment_allocations a where a.payment_id=item and a.payment_version=gen
            and a.basis<>case when is_bank then 'BANK_RECONCILIATION' else 'CASH_PURCHASE' end)))
        or (entry.card_bill_id is not null and is_bank)
        or (entry.card_bill_id is not null and not exists(select from private.card_payment_versions v where v.payment_id=item and v.payment_version=gen and v.kind='APPLY'))
        or exists(select 1 from private.payment_contributions c where c.payment_id=item and c.payment_version=gen and c.member_id not in(entry.member_a,entry.member_b)) then
        raise exception 'Pagamento, contribuições e alocações devem conservar o valor' using errcode='23514';end if;
      if exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=gen and s.kind='APPLY') and exists(
        select 1 from private.settlement_postings s join private.payment_contributions c on c.payment_id=s.payment_id and c.payment_version=s.payment_version and c.member_id=s.member_id
        where s.payment_id=item and s.payment_version=gen and s.kind='APPLY' and s.cents<>c.cents-c.pending_cents-case when s.member_id=entry.member_a then funded_a else funded_b end) then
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


create function private.plan_bank_reconciliation(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  movement private.bank_transactions;
  payment private.payments;
  obligation private.obligations;
  reported private.recurrence_payment_reports;
  origin jsonb;
  sources uuid[];
  bank_day date;
  requested_ids uuid[];
  previous jsonb;
  previous_item jsonb;
  allocations jsonb:='[]';
  item jsonb;
  target jsonb;
  report jsonb;
  members jsonb;
  total bigint;
  capacity bigint;
  delta bigint;
  applied_delta bigint:=0;
  own_reserve_excluded uuid;
  reserved numeric;
  open_cents bigint;
  current_financed bigint[];
  new_financed bigint[];
  financed_a bigint:=0;
  financed_b bigint:=0;
  contributed_a bigint;
  contributed_b bigint;
  pending_a bigint;
  pending_b bigint;
  applied bigint[];
  credits bigint[];
  responsibility record;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or not (p_payload?&array['transactionId','transactionVersion','contributions','allocations'])
    or p_payload-array['transactionId','transactionVersion','contributions','allocations']<>'{}'::jsonb
    or jsonb_typeof(p_payload->'transactionId') is distinct from 'string'
    or jsonb_typeof(p_payload->'transactionVersion') is distinct from 'number'
    or p_payload->>'transactionVersion' !~ '^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'contributions') is distinct from 'array'
    or jsonb_typeof(p_payload->'allocations') is distinct from 'array'
  then raise exception 'Revise os dados da alocação.' using errcode='22023';end if;

  if jsonb_array_length(p_payload->'contributions')<>2 or jsonb_array_length(p_payload->'allocations') not between 1 and 100
    or exists(select from jsonb_array_elements(p_payload->'contributions') as c(value)
      where jsonb_typeof(c.value)<>'string' or (c.value#>>'{}') !~ '^(0|[1-9][0-9]{0,14})$')
  then raise exception 'Informe as contribuições dos dois integrantes e as alocações.' using errcode='22023';end if;

  for item in select value from jsonb_array_elements(p_payload->'allocations') loop
    if jsonb_typeof(item) is distinct from 'object'
      or not (item?&array['obligationId','obligationVersion','cents','reportVersion'])
      or item-array['obligationId','obligationVersion','cents','reportVersion']<>'{}'::jsonb
      or jsonb_typeof(item->'obligationId') is distinct from 'string'
      or jsonb_typeof(item->'obligationVersion') is distinct from 'number'
      or item->>'obligationVersion' !~ '^[1-9][0-9]{0,9}$'
      or jsonb_typeof(item->'cents') is distinct from 'string' or item->>'cents' !~ '^[1-9][0-9]{0,14}$'
      or (item->'reportVersion'<>'null'::jsonb and
        (jsonb_typeof(item->'reportVersion') is distinct from 'number' or item->>'reportVersion' !~ '^[1-9][0-9]{0,9}$'))
    then raise exception 'Revise a obrigação, o valor e a versão do informe.' using errcode='22023';end if;
  end loop;
  select array_agg(distinct (value->>'obligationId')::uuid) into requested_ids from jsonb_array_elements(p_payload->'allocations');
  if cardinality(requested_ids)<>jsonb_array_length(p_payload->'allocations') then
    raise exception 'Selecione cada obrigação uma única vez.' using errcode='22023';end if;

  select * into movement from private.bank_transactions t where t.household_id=p_household and t.id=(p_payload->>'transactionId')::uuid;
  if not found then raise exception 'Movimento indisponível nesta família.' using errcode='42501';end if;
  if movement.version<>(p_payload->>'transactionVersion')::integer then
    raise exception 'O movimento foi atualizado.' using errcode='40001';end if;
  origin:=private.bank_reconciliation_origin(movement);
  bank_day:=(origin->>'paidOn')::date;
  sources:=array(select value::uuid from jsonb_array_elements_text(origin->'transactionIds'));
  if not private.bank_reconciliation_month_open(p_household,bank_day) then
    raise exception 'A competência de liquidação está fechada.' using errcode='P0002';end if;

  total:=movement.cents;
  contributed_a:=(p_payload#>>'{contributions,0}')::bigint;
  contributed_b:=(p_payload#>>'{contributions,1}')::bigint;
  if contributed_a+contributed_b<>total then
    raise exception 'As contribuições devem somar o valor do movimento.' using errcode='22023';end if;

  select * into payment from private.payments p where p.household_id=p_household and p.transaction_id=movement.id;
  if exists(select from private.payments p where p.household_id=p_household and p.transaction_id=any(sources)
    and p.transaction_id<>movement.id and p.status<>'REVERSED')
  then raise exception 'Outra origem do grupo tem pagamento ativo.' using errcode='22023';end if;

  capacity:=total;
  pending_a:=contributed_a;
  pending_b:=contributed_b;
  if payment.id is not null then
    if payment.card_bill_id is not null or payment.transfer_link_id is not null or payment.amount_cents<>total or payment.status='REVERSED' then
      raise exception 'A origem está vinculada a outro pagamento.' using errcode='22023';end if;
    members:=jsonb_build_array(payment.member_a,payment.member_b);
    if not private.bank_reconciliation_month_open(p_household,payment.posting_date) then
      raise exception 'A geração anterior está em competência fechada.' using errcode='P0002';end if;
    if payment.status='CONFIRMED' then
      select v.snapshot into previous from private.bank_reconciliation_versions v where v.household_id=p_household and v.payment_id=payment.id
        and v.payment_version=payment.version;
      if previous is null or previous->>'paidOn'<>bank_day::text or previous->'contributions'<>p_payload->'contributions' then
        raise exception 'Preserve a data e as contribuições registradas da origem.' using errcode='22023';end if;
      for previous_item in select value from jsonb_array_elements(previous->'allocations') loop
        select * into obligation from private.active_obligations o where o.household_id=p_household and o.id=(previous_item->>'obligationId')::uuid;
        if not found then raise exception 'A obrigação originalmente conciliada foi alterada.' using errcode='40001';end if;
        if not private.bank_reconciliation_month_open(p_household,obligation.period)
          or not private.bank_reconciliation_month_open(p_household,obligation.due_date)
          or not private.bank_reconciliation_month_open(p_household,(previous_item#>>'{report,paidOn}')::date)
        then raise exception 'Uma obrigação ou informe da geração anterior está fechado.' using errcode='P0002';end if;
      end loop;
      capacity:=(previous->>'pendingCents')::bigint;
      pending_a:=(previous#>>'{pendingContributions,0}')::bigint;
      pending_b:=(previous#>>'{pendingContributions,1}')::bigint;
      allocations:=previous->'allocations';
    else
      own_reserve_excluded:=payment.id;
      if exists(select from private.payment_allocations a where a.household_id=p_household and a.payment_id=payment.id
        and a.payment_version=payment.version and not (a.obligation_id=any(requested_ids))) then
        raise exception 'Uma reserva provisória pertence a outra obrigação.' using errcode='22023';end if;
    end if;
  end if;

  if exists(select from private.transaction_obligation_links l join private.active_obligations o
    on o.household_id=l.household_id and o.id=l.obligation_id
    where l.household_id=p_household and l.transaction_id=any(sources) and not (l.obligation_id=any(requested_ids))
      and not exists(select from jsonb_array_elements(allocations) as prior(value) where prior.value->>'obligationId'=l.obligation_id::text))
  then raise exception 'Uma associação ativa da origem pertence a outra obrigação.' using errcode='22023';end if;

  for item in select value from jsonb_array_elements(p_payload->'allocations') loop
    select * into obligation from private.active_obligations o where o.household_id=p_household and o.id=(item->>'obligationId')::uuid;
    if not found then raise exception 'Obrigação indisponível nesta família.' using errcode='42501';end if;
    if obligation.version<>(item->>'obligationVersion')::integer then
      raise exception 'A obrigação foi atualizada.' using errcode='40001';end if;
    if not private.bank_reconciliation_month_open(p_household,obligation.period)
      or not private.bank_reconciliation_month_open(p_household,obligation.due_date) then
      raise exception 'A competência da obrigação está fechada.' using errcode='P0002';end if;

    members:=coalesce(members,obligation.snapshot->'members');
    if jsonb_typeof(members) is distinct from 'array' or jsonb_array_length(members)<>2
      or obligation.snapshot->'members' is distinct from members then
      raise exception 'As responsabilidades devem usar os mesmos integrantes.' using errcode='22023';end if;
    select t.details into target from private.payment_match_targets(p_household,null,obligation.id) t;
    if not found then raise exception 'A obrigação não possui saldo direto conciliável.' using errcode='22023';end if;

    select coalesce(sum(a.cents),0) into reserved
    from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=p_household and a.obligation_id=obligation.id and p.status='PROVISIONAL' and p.card_bill_id is null
      and p.id is distinct from own_reserve_excluded;
    open_cents:=greatest((target->>'openCents')::bigint-reserved,0)::bigint;
    delta:=(item->>'cents')::bigint;
    applied_delta:=applied_delta+delta;
    if delta>open_cents or applied_delta>capacity then
      raise exception 'A alocação excede o saldo da obrigação ou da origem.' using errcode='22023';end if;

    select * into responsibility from private.card_bill_adjustment_balance(p_household,obligation.id);
    new_financed:=private.funded_responsibility(delta,responsibility.due_a,responsibility.due_b,responsibility.paid_a,responsibility.paid_b);
    select a.value into previous_item from jsonb_array_elements(allocations) as a(value) where a.value->>'obligationId'=obligation.id::text;
    current_financed:=array[coalesce((previous_item#>>'{financed,0}')::bigint,0),coalesce((previous_item#>>'{financed,1}')::bigint,0)];
    report:=previous_item->'report';
    if item->>'reportVersion' is not null then
      select r.* into reported from private.recurrence_payment_reports r join private.recurrence_occurrences o
        on o.household_id=r.household_id and o.id=r.occurrence_id
        where r.household_id=p_household and o.obligation_id=obligation.id;
      if not found or reported.version<>(item->>'reportVersion')::integer then
        raise exception 'O informe selecionado foi atualizado.' using errcode='40001';end if;
      if not private.bank_reconciliation_month_open(p_household,reported.paid_on) then
        raise exception 'A competência do informe está fechada.' using errcode='P0002';end if;
      if (report is not null and report<>'null'::jsonb and report->>'version'<>reported.version::text) or exists(
        select from private.bank_reconciliation_reports l join private.payments p
          on p.household_id=l.household_id and p.id=l.payment_id and p.version=l.payment_version and p.status='CONFIRMED'
        where l.household_id=p_household and l.occurrence_id=reported.occurrence_id and l.report_version=reported.version
          and p.id is distinct from payment.id
      ) then raise exception 'O informe já possui vínculo confirmado.' using errcode='22023';end if;
      report:=jsonb_build_object('occurrenceId',reported.occurrence_id,'version',reported.version,'paidOn',reported.paid_on,'cents',reported.cents::text);
    end if;

    select coalesce(jsonb_agg(a.value),'[]'::jsonb) into allocations from jsonb_array_elements(allocations) as a(value)
      where a.value->>'obligationId'<>obligation.id::text;
    allocations:=allocations||jsonb_build_array(jsonb_build_object('obligationId',obligation.id,'obligationVersion',obligation.version,
      'description',target->>'description','openBeforeCents',(open_cents+coalesce((previous_item->>'cents')::bigint,0))::text,
      'openAfterCents',(open_cents-delta)::text,'cents',(delta+coalesce((previous_item->>'cents')::bigint,0))::text,
      'financed',jsonb_build_array((current_financed[1]+new_financed[1])::text,(current_financed[2]+new_financed[2])::text),'report',report));
  end loop;

  if jsonb_array_length(allocations)>100 then
    raise exception 'A geração pode conter no máximo 100 obrigações.' using errcode='22023';end if;

  select jsonb_agg(a.value order by a.value->>'obligationId'),sum((a.value#>>'{financed,0}')::bigint)::bigint,
    sum((a.value#>>'{financed,1}')::bigint)::bigint into allocations,financed_a,financed_b from jsonb_array_elements(allocations) a(value);
  applied:=private.allocate_pair(applied_delta,pending_a,pending_b);
  pending_a:=pending_a-applied[1];
  pending_b:=pending_b-applied[2];
  credits:=private.contribution_credits(contributed_a-pending_a,contributed_b-pending_b,financed_a,financed_b);
  return origin || jsonb_build_object('preview',jsonb_build_object(
    'transactionId',movement.id,'transactionVersion',movement.version,'paymentId',payment.id,'paymentVersion',coalesce(payment.version,0),
    'paidOn',bank_day,'amountCents',total::text,'members',members,'contributions',p_payload->'contributions',
    'pendingCents',(pending_a+pending_b)::text,'pendingContributions',jsonb_build_array(pending_a::text,pending_b::text),
    'credits',jsonb_build_array(credits[1]::text,credits[2]::text),'allocations',allocations,
    'proofStamp',encode(extensions.digest((origin->'proof')::text,'sha256'),'hex')));
end;$$;


create function public.preview_bank_reconciliation(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; preview jsonb;
begin
  actor:=private.duplicate_actor();
  preview:=private.plan_bank_reconciliation(actor.household_id,p_payload)->'preview';
  return jsonb_build_object('ok',true,'data',preview,'version',greatest(1,(preview->>'paymentVersion')::integer),'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da conciliação.');
end;$$;

create function public.record_bank_reconciliation(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  previous private.payments;
  plan jsonb;
  preview jsonb;
  allocation jsonb;
  report jsonb;
  selected_payment uuid;
  generation integer;
  bank_day date;
  correlation uuid:=gen_random_uuid();
  fingerprint text;
  receipt jsonb;
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
  then raise exception 'Revise o motivo e a versão do pagamento.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_bank_reconciliation' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  -- Check the payment generation before recalculating its residual, including concurrent confirmation.
  select * into previous from private.payments p where p.household_id=actor.household_id and p.transaction_id=(p_payload->>'transactionId')::uuid;
  if coalesce(previous.version,0)<>p_version then raise exception 'O pagamento foi atualizado.' using errcode='40001';end if;
  plan:=private.plan_bank_reconciliation(actor.household_id,p_payload);
  preview:=plan->'preview';
  if preview is distinct from p_preview then raise exception 'A origem, o informe ou o saldo mudou.' using errcode='40001';end if;

  selected_payment:=previous.id;
  generation:=p_version+1;
  bank_day:=(preview->>'paidOn')::date;
  if selected_payment is null then
    insert into private.payments(household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at)
    values(actor.household_id,(preview->>'transactionId')::uuid,(preview->>'amountCents')::bigint,bank_day,bank_day,'CONFIRMED',
      (preview#>>'{members,0}')::uuid,(preview#>>'{members,1}')::uuid,actor.id,actor.id,clock_timestamp())
    returning id into selected_payment;
  else
    if previous.status='CONFIRMED' then
      insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
      select s.household_id,s.payment_id,generation,s.member_id,-s.cents,bank_day,'REVERSE',s.id from private.settlement_postings s
        where s.household_id=actor.household_id and s.payment_id=previous.id and s.payment_version=previous.version and s.kind='APPLY';
      update private.payments set status='REVERSED',version=generation,updated_at=clock_timestamp() where id=selected_payment;
      generation:=generation+1;
    end if;
    update private.payments set status='CONFIRMED',version=generation,posting_date=bank_day,confirmed_by=actor.id,confirmed_at=clock_timestamp(),
      updated_at=clock_timestamp() where id=selected_payment;
  end if;
  insert into private.bank_reconciliation_versions(household_id,payment_id,payment_version,snapshot,proof,transaction_ids,batch_ids)
  values(actor.household_id,selected_payment,generation,preview,plan->'proof',
    array(select value::uuid from jsonb_array_elements_text(plan->'transactionIds')),
    array(select value::uuid from jsonb_array_elements_text(plan->'batchIds')));

  if previous.status='CONFIRMED' then
    insert into private.bank_reconciliation_reports(household_id,payment_id,payment_version,occurrence_id,report_version,paid_on,cents,actor_id)
      select l.household_id,l.payment_id,generation,l.occurrence_id,l.report_version,l.paid_on,l.cents,l.actor_id
        from private.bank_reconciliation_reports l where l.household_id=actor.household_id and l.payment_id=previous.id and l.payment_version=previous.version;
  end if;
  for allocation in select value from jsonb_array_elements(preview->'allocations') loop
    insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents,basis)
      values(actor.household_id,selected_payment,generation,(allocation->>'obligationId')::uuid,(allocation->>'cents')::bigint,
        (allocation#>>'{financed,0}')::bigint,(allocation#>>'{financed,1}')::bigint,'BANK_RECONCILIATION');
    report:=allocation->'report';
    if report is not null and report<>'null'::jsonb and not exists(
      select from private.bank_reconciliation_reports l where l.household_id=actor.household_id and l.payment_id=selected_payment
        and l.payment_version=generation and l.occurrence_id=(report->>'occurrenceId')::uuid and l.report_version=(report->>'version')::int
    ) then
      insert into private.bank_reconciliation_reports(household_id,payment_id,payment_version,occurrence_id,report_version,paid_on,cents,actor_id)
      select r.household_id,selected_payment,generation,r.occurrence_id,r.version,r.paid_on,r.cents,r.actor_id
        from private.recurrence_payment_reports r where r.household_id=actor.household_id
          and r.occurrence_id=(report->>'occurrenceId')::uuid and r.version=(report->>'version')::integer;
      if not found then raise exception 'O informe foi atualizado.' using errcode='40001';end if;
    end if;
  end loop;

  insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents,pending_cents)
    select actor.household_id,selected_payment,generation,(preview->'members'->>i)::uuid,
      (preview->'contributions'->>i)::bigint,(preview->'pendingContributions'->>i)::bigint from generate_series(0,1) i;
  insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
    select actor.household_id,selected_payment,generation,(preview->'members'->>i)::uuid,
      (preview->'credits'->>i)::bigint,bank_day,'APPLY' from generate_series(0,1) i;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'reconciliation.record',selected_payment,jsonb_build_object('after',preview),btrim(p_reason),correlation);

  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',selected_payment),'version',generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'record_bank_reconciliation',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Obrigação ou movimento indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A composição ou a prova mudou. Revise a prévia.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da conciliação.');
end;$$;

alter function public.reverse_payment(uuid,text,integer,uuid,text,jsonb) set schema private;
alter function private.reverse_payment(uuid,text,integer,uuid,text,jsonb) rename to reverse_payment_before_bank_reconciliation;
create function public.reverse_payment(p_id uuid,p_date text,p_version integer,p_key uuid,p_reason text,p_preview jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.duplicate_actor();
  perform 1 from public.households where id=actor.household_id for update;
  if exists(select from private.bank_reconciliation_versions v where v.household_id=actor.household_id and v.payment_id=p_id) then
    return private.sync_error('VALIDATION_ERROR','A conciliação bancária exige reversão com revisão própria.');
  end if;
  return private.reverse_payment_before_bank_reconciliation(p_id,p_date,p_version,p_key,p_reason,p_preview);
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Pagamento indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

alter function private.plan_transaction_classification(uuid,jsonb) rename to plan_transaction_classification_before_bank_reconciliation;
create function private.plan_transaction_classification(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if jsonb_typeof(p_payload->'records')='array' and private.bank_reconciliation_source_used(p_household,
    array(select (value->>'id')::uuid from jsonb_array_elements(p_payload->'records'))) then
    raise exception 'Uma conciliação ativa mantém a origem vinculada.' using errcode='22023';
  end if;
  return private.plan_transaction_classification_before_bank_reconciliation(p_household,p_payload);
end;$$;

alter function private.evaluate_classification_rules(uuid,uuid[]) rename to evaluate_classification_rules_before_bank_reconciliation;
create function private.evaluate_classification_rules(p_household uuid,p_ids uuid[]) returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform private.evaluate_classification_rules_before_bank_reconciliation(p_household,
    array(select t.id from unnest(p_ids) t(id) where not private.bank_reconciliation_source_used(p_household,array[t.id])));
end;$$;

alter function private.duplicate_block(uuid,uuid,uuid,boolean) rename to duplicate_block_before_bank_reconciliation;
create function private.duplicate_block(p_household uuid,p_canonical uuid,p_shadow uuid,p_reversal boolean default false) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if private.bank_reconciliation_source_used(p_household,array[p_canonical,p_shadow]) then
    return jsonb_build_object('code','VALIDATION_ERROR','reason','Uma conciliação ativa mantém esta origem vinculada.');
  end if;
  return private.duplicate_block_before_bank_reconciliation(p_household,p_canonical,p_shadow,p_reversal);
end;$$;

alter function private.file_undo_preview(uuid,uuid) rename to file_undo_preview_before_bank_reconciliation;
create function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
  result:=private.file_undo_preview_before_bank_reconciliation(p_household,p_batch);
  if result#>>'{blocked,code}' is distinct from 'PERIOD_CLOSED' and private.bank_reconciliation_source_used(p_household,
    array(select t.id from private.bank_transactions t where t.household_id=p_household and t.import_batch_id=p_batch),p_batch)
  then return jsonb_set(result,'{blocked}',jsonb_build_object('code','VALIDATION_ERROR','reason','Uma conciliação ativa mantém este arquivo vinculado.'));end if;
  return result;
end;$$;

alter function private.rule_undo_preview(uuid,uuid) rename to rule_undo_preview_before_bank_reconciliation;
create function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
begin
  if exists(select from private.classification_rule_applications a where a.household_id=p_household and a.id=p_id and a.state='APPLIED'
    and private.bank_reconciliation_source_used(p_household,array[a.transaction_id])) then
    raise exception 'Uma conciliação ativa mantém esta classificação vinculada.' using errcode='22023';
  end if;
  return private.rule_undo_preview_before_bank_reconciliation(p_household,p_id);
end;$$;

revoke all on function private.bank_reconciliation_source_used(uuid,uuid[],uuid),
  private.bank_reconciliation_origin(private.bank_transactions),private.bank_reconciliation_month_open(uuid,date),
  private.plan_bank_reconciliation(uuid,jsonb),private.reverse_payment_before_bank_reconciliation(uuid,text,integer,uuid,text,jsonb),
  private.plan_transaction_classification(uuid,jsonb),private.evaluate_classification_rules(uuid,uuid[]),
  private.duplicate_block(uuid,uuid,uuid,boolean),private.file_undo_preview(uuid,uuid),private.rule_undo_preview(uuid,uuid),
  public.preview_bank_reconciliation(jsonb),public.record_bank_reconciliation(jsonb,jsonb,integer,uuid,text),
  public.reverse_payment(uuid,text,integer,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.preview_bank_reconciliation(jsonb),public.record_bank_reconciliation(jsonb,jsonb,integer,uuid,text),
  public.reverse_payment(uuid,text,integer,uuid,text,jsonb) to authenticated;

alter function public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) set schema private;
alter function private.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text) rename to commit_file_import_before_bank_reconciliation;
create function public.commit_file_import_batch(p_actor_user_id uuid,p_session_aal text,p_payload jsonb,p_approved jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  -- Serialize additions and revisions of file evidence with the command consuming that evidence.
  perform 1 from public.households where id=actor.household_id for update;
  return private.commit_file_import_before_bank_reconciliation(p_actor_user_id,p_session_aal,p_payload,p_approved,p_version,p_key,p_reason);
exception
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Lote indisponível nesta sessão.');
end;$$;

alter function public.undo_file_import(uuid,text,uuid,jsonb,integer,uuid,text) set schema private;
alter function private.undo_file_import(uuid,text,uuid,jsonb,integer,uuid,text) rename to undo_file_import_before_bank_reconciliation;
create function public.undo_file_import(p_actor_user_id uuid,p_session_aal text,p_batch_id uuid,p_approved jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  perform 1 from public.households where id=actor.household_id for update;
  return private.undo_file_import_before_bank_reconciliation(p_actor_user_id,p_session_aal,p_batch_id,p_approved,p_version,p_key,p_reason);
exception
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Lote indisponível nesta sessão.');
end;$$;

revoke all on function private.commit_file_import_before_bank_reconciliation(uuid,text,jsonb,jsonb,integer,uuid,text),
  private.undo_file_import_before_bank_reconciliation(uuid,text,uuid,jsonb,integer,uuid,text),
  public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text),public.undo_file_import(uuid,text,uuid,jsonb,integer,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.commit_file_import_batch(uuid,text,jsonb,jsonb,integer,uuid,text),
  public.undo_file_import(uuid,text,uuid,jsonb,integer,uuid,text) to service_role;


create or replace function private.payment_match_targets(p_household uuid,p_period date,p_id uuid)
returns table(id uuid,due_date date,details jsonb)
language sql stable security invoker set search_path='' as $$
  select o.id,o.due_date,jsonb_build_object(
    'id',o.id,'commitmentId',c.id,'version',o.version,'description',c.description,'dueDate',o.due_date,
    'openCents',balance.open::text,'expectedAccountId',r.account_id,
    'reported',case when report.occurrence_id is not null
      then jsonb_build_object('paidOn',report.paid_on,'cents',report.cents::text,'version',report.version) end,
    'status',case when paid.confirmed>0 then 'PARTIAL' when report.occurrence_id is not null or paid.provisional then 'REPORTED' else 'OPEN' end)
  from private.active_obligations o
  join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  left join private.recurrences r on r.household_id=c.household_id and r.id=c.id
  left join private.recurrence_occurrences occurrence on occurrence.household_id=o.household_id and occurrence.obligation_id=o.id
  left join private.recurrence_payment_reports report on report.household_id=o.household_id and report.occurrence_id=occurrence.id
    and not exists(select from private.bank_reconciliation_reports l join private.payments p
      on p.household_id=l.household_id and p.id=l.payment_id and p.version=l.payment_version and p.status='CONFIRMED'
      where l.household_id=report.household_id and l.occurrence_id=report.occurrence_id and l.report_version=report.version)
  cross join lateral (
    select coalesce(sum(a.cents) filter(where p.status='CONFIRMED'),0) as confirmed,
      coalesce(bool_or(p.status='PROVISIONAL' and p.card_bill_id is null),false) as provisional
    from private.payment_allocations a join private.payments p
      on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version and p.status<>'REVERSED'
    where a.household_id=o.household_id and a.obligation_id=o.id
  ) paid
  cross join lateral (select coalesce(sum(r.cents),0) as cents from private.card_bill_refund_parts r
    where r.household_id=o.household_id and r.obligation_id=o.id) refunds
  cross join lateral (select private.payment_match_bill_coverage(o.household_id,o.id) as cents offset 0) bill
  cross join lateral (select greatest(o.total_cents-paid.confirmed-refunds.cents-bill.cents,0) as open) balance
  where o.household_id=p_household and (p_period is null or o.period=p_period) and (p_id is null or o.id=p_id)
    and c.kind in('ONE_OFF','RECURRENCE') and bill.cents is not null and balance.open>0
    and o.snapshot#>>'{incomeBasis,status}' is distinct from 'projection';
$$;
