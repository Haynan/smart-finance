create table private.bank_difference_versions (
  household_id uuid not null,
  obligation_id uuid not null,
  id uuid not null,
  version integer not null check(version>0),
  payment_id uuid not null,
  original_cents bigint check(original_cents between 1 and 999999999999999),
  regular_cents bigint not null check(regular_cents between 1 and 999999999999999),
  avoidable_cents bigint not null check(avoidable_cents>=0),
  discount_cents bigint not null check(discount_cents>=0),
  settlement_requested boolean not null,
  status text not null check(status in('COMPLETE','UNEXPLAINED')),
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
  created_at timestamptz not null default clock_timestamp(),
  primary key(household_id,obligation_id,version),
  unique(id,version),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id),
  foreign key(household_id,payment_id) references private.payments(household_id,id)
);
alter table private.bank_difference_versions enable row level security;
create policy bank_difference_read on private.bank_difference_versions for select to authenticated
  using(private.financial_member(household_id));
revoke all on private.bank_difference_versions from public,anon,authenticated,service_role;
grant select on private.bank_difference_versions to authenticated;
create trigger immutable_bank_difference before update or delete on private.bank_difference_versions
  for each row execute function private.immutable_audit();

create function private.plan_bank_reconciliation(p_household uuid,p_payload jsonb,p_patch jsonb) returns jsonb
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
  compose boolean;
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
    compose:=p_patch is not null and (p_patch->>'id')::uuid=obligation.id;
    if compose then
      if obligation.version<>(p_patch->>'beforeVersion')::integer then
        raise exception 'A obrigação foi atualizada.' using errcode='40001';end if;
      obligation.version:=(p_patch->>'version')::integer;
      obligation.snapshot:=p_patch->'snapshot';
      obligation.total_cents:=(obligation.snapshot->>'total')::bigint;
    end if;
    if obligation.version<>(item->>'obligationVersion')::integer then
      raise exception 'A obrigação foi atualizada.' using errcode='40001';end if;
    if not private.bank_reconciliation_month_open(p_household,obligation.period)
      or not private.bank_reconciliation_month_open(p_household,obligation.due_date) then
      raise exception 'A competência da obrigação está fechada.' using errcode='P0002';end if;

    members:=coalesce(members,obligation.snapshot->'members');
    if jsonb_typeof(members) is distinct from 'array' or jsonb_array_length(members)<>2
      or obligation.snapshot->'members' is distinct from members then
      raise exception 'As responsabilidades devem usar os mesmos integrantes.' using errcode='22023';end if;
    select * into responsibility from private.card_bill_adjustment_balance(p_household,obligation.id);
    if compose then
      -- Composição já foi validada sem cobertura de fatura.
      responsibility.due_a:=(obligation.snapshot#>>'{shares,0}')::bigint;
      responsibility.due_b:=(obligation.snapshot#>>'{shares,1}')::bigint;
      target:=jsonb_build_object('openCents',(obligation.total_cents-responsibility.paid_a-responsibility.paid_b)::text,
        'description',(select c.description from private.commitments c where c.household_id=p_household and c.id=obligation.commitment_id));
    else
      select t.details into target from private.payment_match_targets(p_household,null,obligation.id) t;
      if not found then raise exception 'A obrigação não possui saldo direto conciliável.' using errcode='22023';end if;
    end if;

    select coalesce(sum(a.cents),0) into reserved
    from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=p_household and a.obligation_id=obligation.id and p.status='PROVISIONAL' and p.card_bill_id is null
      and p.id is distinct from own_reserve_excluded;
    open_cents:=greatest((target->>'openCents')::bigint-reserved,0)::bigint;
    delta:=(item->>'cents')::bigint;
    applied_delta:=applied_delta+delta;
    if delta>open_cents or applied_delta>capacity then
      raise exception 'A alocação excede o saldo da obrigação ou da origem.' using errcode='22023';end if;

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



create or replace function private.plan_bank_reconciliation(p_household uuid,p_payload jsonb) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.plan_bank_reconciliation(p_household,p_payload,null);
$$;

create function private.bank_difference_state(p_household uuid,p_payment uuid,p_obligation uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  obligation private.obligations;
  payment private.payments;
  commitment private.commitments;
  occurrence private.recurrence_occurrences;
  r private.recurrences;
  previous private.bank_difference_versions;
  snapshot jsonb;
  paid bigint;
  pending bigint;
  regular bigint;
  original bigint;
  refund_cents bigint;
  due bigint;
  next_period date;
begin
  select * into obligation from private.active_obligations o where o.household_id=p_household and o.id=p_obligation;
  select * into commitment from private.commitments c where c.household_id=p_household and c.id=obligation.commitment_id;
  select p.* into payment from private.payments p join private.bank_reconciliation_versions v
    on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    where p.household_id=p_household and p.id=p_payment and p.status='CONFIRMED'
      and exists(select from private.payment_allocations a where a.household_id=p.household_id and a.payment_id=p.id
        and a.payment_version=p.version and a.obligation_id=p_obligation and a.basis='BANK_RECONCILIATION');
  if obligation.id is null or payment.id is null or commitment.kind not in('ONE_OFF','RECURRENCE') then
    raise exception 'Conciliação ou obrigação indisponível nesta família.' using errcode='42501';end if;
  select v.snapshot into strict snapshot from private.bank_reconciliation_versions v
    where v.household_id=p_household and v.payment_id=payment.id and v.payment_version=payment.version;
  pending:=(snapshot->>'pendingCents')::bigint;
  select coalesce(sum(a.cents),0)::bigint into paid from private.payment_allocations a
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=p_household and a.obligation_id=obligation.id and p.status='CONFIRMED';
  select * into previous from private.bank_difference_versions d where d.household_id=p_household and d.obligation_id=obligation.id
    order by d.version desc limit 1;
  select * into occurrence from private.recurrence_occurrences o
    where o.household_id=p_household and o.obligation_id=obligation.id;
  select * into r from private.recurrences rec where rec.household_id=p_household and rec.id=occurrence.recurrence_id;
  regular:=coalesce(previous.regular_cents,occurrence.charge_cents,occurrence.regular_cents,obligation.total_cents);
  original:=case when previous.id is not null then previous.original_cents when occurrence.id is not null
    then occurrence.original_amount_cents else obligation.total_cents end;
  if r.id is not null and (r.occurrence_count is null or occurrence.sequence<r.occurrence_count) then
    next_period:=(r.first_period+make_interval(months=>occurrence.sequence*r.interval_months))::date;
    if next_period>coalesce(r.end_period,date '9999-12-01') then next_period:=null;end if;
  end if;

  select coalesce(sum(refund.cents),0)::bigint into refund_cents from private.card_bill_refund_parts refund
    where refund.household_id=p_household and refund.obligation_id=p_obligation;
  due:=obligation.total_cents-refund_cents;
  return jsonb_build_object('paymentId',p_payment,'paymentVersion',payment.version,'obligationId',p_obligation,
    'obligationVersion',obligation.version,'explanationVersion',coalesce(previous.version,0),'description',commitment.description,
    'period',obligation.period,'members',obligation.snapshot->'members','originalCents',original::text,'regularCents',regular::text,
    'adjustedDueCents',due::text,'confirmedCents',paid::text,'remainingCents',greatest(due-paid,0)::text,
    'pendingMovementCents',pending::text,'differenceCents',(paid-regular)::text,
    'unexplainedCents',case when previous.settlement_requested then (paid-due)::text end,
    'avoidableCents',coalesce(previous.avoidable_cents,0)::text,
    'status',case when previous.settlement_requested and paid<>due then 'UNEXPLAINED'
      else coalesce(previous.status,case when pending=0 and paid=due then 'COMPLETE' else 'UNEXPLAINED' end) end,
    'recurrence',case when r.id is not null then jsonb_build_object('id',r.id,'version',commitment.version,'nextPeriod',next_period) end);
end;$$;

create function private.bank_difference_plan(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  selected_payment uuid;
  selected_obligation uuid;
  decision text;
  previous jsonb;
  proposed jsonb;
  obligation private.obligations;
  r private.recurrences;
  payment private.payments;
  movement private.bank_transactions;
  bank_proof jsonb;
  bank_snapshot jsonb;
  today date:=(now() at time zone 'America/Fortaleza')::date;
  current_date_period date:=date_trunc('month',today)::date;
  adjust jsonb;
  stored_adjustments jsonb:='[]';
  public_adjustments jsonb:='[]';
  components jsonb;
  detail jsonb;
  revised_base jsonb;
  basis jsonb;
  canonical_policy jsonb;
  weight_a bigint;
  weight_b bigint;
  regular_a bigint;
  regular_b bigint;
  next_shares bigint[];
  active_funded record;
  net_a bigint;
  net_b bigint;
  kind text;
  reason text;
  category uuid;
  base_category uuid;
  cents bigint;
  contingent bigint;
  regular bigint;
  due bigint;
  paid bigint;
  expected_version integer;
  avoidable boolean;
  avoidable_cost bigint;
  explicit_discount bigint;
  settle boolean;
  unfinished boolean:=false;
  future_option jsonb;
  future_payload jsonb;
  future_plan jsonb;
  banking_payload jsonb;
  banking_plan jsonb;
  applied_before jsonb;
  applied_after jsonb;
  effective_period date;
  snapshot jsonb;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or not p_payload?&array['paymentId','paymentVersion','obligationId','obligationVersion','explanationVersion','decision',
      'regularCents','future','adjustments','applyPendingCents','settle']
    or p_payload-array['paymentId','paymentVersion','obligationId','obligationVersion','explanationVersion','decision',
      'regularCents','future','adjustments','applyPendingCents','settle']<>'{}'
    or jsonb_typeof(p_payload->'paymentId') is distinct from 'string'
    or jsonb_typeof(p_payload->'obligationId') is distinct from 'string'
    or jsonb_typeof(p_payload->'paymentVersion') is distinct from 'number' or p_payload->>'paymentVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'obligationVersion') is distinct from 'number' or p_payload->>'obligationVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'explanationVersion') is distinct from 'number' or p_payload->>'explanationVersion'!~'^(0|[1-9][0-9]{0,9})$'
    or coalesce(p_payload->>'decision','') not in('EXPLAIN','NEEDS_REVIEW')
    or jsonb_typeof(p_payload->'regularCents') not in('null','string')
    or (p_payload->>'regularCents' is not null and p_payload->>'regularCents'!~'^[1-9][0-9]{0,14}$')
    or jsonb_typeof(p_payload->'future') not in('null','object')
    or jsonb_typeof(p_payload->'adjustments') is distinct from 'array'
    or jsonb_typeof(p_payload->'applyPendingCents') is distinct from 'string' or p_payload->>'applyPendingCents'!~'^(0|[1-9][0-9]{0,14})$'
    or jsonb_typeof(p_payload->'settle') is distinct from 'boolean'
  then raise exception 'Revise a seleção e os valores da explicação.' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'adjustments')>20 then
    raise exception 'Informe no máximo 20 ajustes de cada vez.' using errcode='22023';end if;

  selected_payment:=(p_payload->>'paymentId')::uuid;
  selected_obligation:=(p_payload->>'obligationId')::uuid;
  previous:=private.bank_difference_state(p_household,selected_payment,selected_obligation);
  if (previous->>'paymentVersion')::integer<>(p_payload->>'paymentVersion')::integer or
     (previous->>'obligationVersion')::integer<>(p_payload->>'obligationVersion')::integer or
     (previous->>'explanationVersion')::integer<>(p_payload->>'explanationVersion')::integer then
    raise exception 'A conciliação, a obrigação ou a explicação mudou.' using errcode='40001';end if;
  select * into strict obligation from private.active_obligations o where o.household_id=p_household and o.id=selected_obligation;
  select * into strict payment from private.payments p where p.household_id=p_household and p.id=selected_payment;
  if not private.bank_reconciliation_month_open(p_household,obligation.period)
    or not private.bank_reconciliation_month_open(p_household,obligation.due_date)
    or not private.bank_reconciliation_month_open(p_household,payment.posting_date) then
    raise exception 'A obrigação ou o pagamento está em competência fechada.' using errcode='P0002';end if;

  decision:=p_payload->>'decision';
  settle:=(p_payload->>'settle')::boolean;
  contingent:=(p_payload->>'applyPendingCents')::bigint;
  regular:=coalesce((p_payload->>'regularCents')::bigint,(previous->>'regularCents')::bigint);
  paid:=(previous->>'confirmedCents')::bigint;
  due:=(previous->>'adjustedDueCents')::bigint;
  avoidable_cost:=(previous->>'avoidableCents')::bigint;
  select coalesce(d.discount_cents,0) into explicit_discount from private.bank_difference_versions d
    where d.household_id=p_household and d.obligation_id=selected_obligation order by d.version desc limit 1;
  explicit_discount:=coalesce(explicit_discount,0);
  future_option:=nullif(p_payload->'future','null'::jsonb);
  expected_version:=obligation.version;
  snapshot:=obligation.snapshot;
  components:=snapshot->'components';

  if decision='NEEDS_REVIEW' then
    if p_payload->>'regularCents' is not null or future_option is not null or contingent<>0 or settle
      or jsonb_array_length(p_payload->'adjustments')>0 then
      raise exception 'A nota de revisão não altera a composição financeira.' using errcode='22023';end if;
  else
    select * into strict movement from private.bank_transactions t
      where t.household_id=p_household and t.id=payment.transaction_id;
    bank_proof:=private.bank_reconciliation_origin(movement);
    if (bank_proof->>'paidOn')::date<>payment.posting_date then
      raise exception 'Revise a data da origem bancária antes de explicar.' using errcode='22023';end if;
    if jsonb_array_length(p_payload->'adjustments')>0 or p_payload->>'regularCents' is not null or contingent>0 then
      if exists(select from private.card_bill_refund_parts refund where refund.household_id=p_household and refund.obligation_id=obligation.id)
        or private.payment_match_bill_coverage(p_household,obligation.id) is distinct from 0::numeric then
        raise exception 'A composição depende de fatura ou estorno. Revise-a pelo fluxo de faturas.' using errcode='22023';end if;
    end if;

    select coalesce(sum((c.value#>>'{shares,0}')::bigint),0)::bigint,
      coalesce(sum((c.value#>>'{shares,1}')::bigint),0)::bigint,
      case when count(distinct c.value->>'categoryId')=1 then min(c.value->>'categoryId')::uuid end
    into regular_a,regular_b,base_category from jsonb_array_elements(components) c(value)
      where not (c.value?'differenceKind');
    select * into r from private.recurrences rec where rec.household_id=p_household and rec.id=obligation.commitment_id;
    if r.id is null then
      weight_a:=regular_a;
      weight_b:=regular_b;
    else
      detail:=components->0;
      weight_a:=(detail#>>'{snapshot,weights,0}')::bigint;
      weight_b:=(detail#>>'{snapshot,weights,1}')::bigint;
    end if;

    if p_payload->>'regularCents' is not null then
      if r.id is null or r.kind='VARIABLE' or components#>>'{0,kind}'<>'BASE' then
        raise exception 'Reajuste regular exige uma recorrência com valor regular aprovado.' using errcode='22023';end if;
      if (previous#>>'{recurrence,nextPeriod}') is not null and future_option is null then
        raise exception 'Selecione e confira a vigência para as parcelas futuras.' using errcode='22023';end if;
      if regular<>(previous->>'regularCents')::bigint then
        next_shares:=private.allocate_pair(regular,weight_a,weight_b);
        due:=due+regular-(previous->>'regularCents')::bigint;
        revised_base:=(components->0)||jsonb_build_object('cents',regular::text,'signedCents',regular::text,
          'shares',jsonb_build_array(next_shares[1]::text,next_shares[2]::text));
        if revised_base#>>'{policy,mode}'='CUSTOM_AMOUNT' then
          revised_base:=jsonb_set(revised_base,'{policy,amounts}',revised_base->'shares');
        end if;
        components:=jsonb_set(components,'{0}',revised_base);
      end if;
    elsif future_option is not null then
      raise exception 'Informe o valor regular para revisar a vigência.' using errcode='22023';
    end if;

    if future_option is not null then
      if not future_option?&array['period','version','customAmounts'] or future_option-array['period','version','customAmounts']<>'{}'
        or jsonb_typeof(future_option->'period') is distinct from 'string' or future_option->>'period'!~'^[0-9]{4}-[0-9]{2}-01$'
        or jsonb_typeof(future_option->'version') is distinct from 'number' or future_option->>'version'!~'^[1-9][0-9]{0,9}$'
        or jsonb_typeof(future_option->'customAmounts') not in('array','null') then
        raise exception 'Revise a vigência e o rateio das parcelas futuras.' using errcode='22023';end if;
      effective_period:=(future_option->>'period')::date;
      if effective_period<=obligation.period or effective_period<current_date_period then
        raise exception 'A vigência precisa ser posterior à parcela conciliada.' using errcode='22023';end if;
      future_payload:=jsonb_build_object('id',r.id,'kind','AMOUNT','period',effective_period,'cents',regular::text,
        'customAmounts',future_option->'customAmounts');
      future_plan:=private.recurrence_revision_plan(p_household,future_payload,today);
      if (future_plan->>'version')::integer<>(future_option->>'version')::integer then
        raise exception 'A recorrência foi atualizada.' using errcode='40001';end if;
    end if;

    for adjust in select value from jsonb_array_elements(p_payload->'adjustments') loop
      if jsonb_typeof(adjust) is distinct from 'object'
        or not adjust?&array['kind','signedCents','avoidable','reason','policy','categoryId']
        or adjust-array['kind','signedCents','avoidable','reason','policy','categoryId']<>'{}'
        or coalesce(adjust->>'kind','') not in('CONTRACT_INTEREST','LATE_INTEREST','LATE_FEE','FEE','ONE_OFF_ADJUSTMENT','DISCOUNT','OTHER')
        or jsonb_typeof(adjust->'signedCents') is distinct from 'string' or adjust->>'signedCents'!~'^-?[1-9][0-9]{0,14}$'
        or jsonb_typeof(adjust->'avoidable') is distinct from 'boolean'
        or jsonb_typeof(adjust->'reason') is distinct from 'string' or length(btrim(adjust->>'reason')) not between 3 and 500
        or jsonb_typeof(adjust->'policy') is distinct from 'object'
        or jsonb_typeof(adjust->'categoryId') not in('null','string') then
        raise exception 'Informe o tipo, o valor, o rateio e a justificativa de cada ajuste.' using errcode='22023';end if;
      kind:=adjust->>'kind';
      cents:=(adjust->>'signedCents')::bigint;
      avoidable:=(adjust->>'avoidable')::boolean;
      reason:=btrim(adjust->>'reason');
      category:=(adjust->>'categoryId')::uuid;
      if (avoidable and kind not in('LATE_INTEREST','LATE_FEE','FEE')) or
        (kind='DISCOUNT' and cents>0) or (kind not in('DISCOUNT','ONE_OFF_ADJUSTMENT','OTHER') and cents<0) then
        raise exception 'O sinal ou a classificação evitável é incompatível com o tipo informado.' using errcode='22023';end if;
      if category is not null and not exists(select from private.categories c where c.household_id=p_household and c.id=category
        and not c.archived and c.kind in('CONSUMPTION','FINANCING','UNDECOMPOSED')) then
        raise exception 'Categoria de ajuste indisponível.' using errcode='22023';end if;
      if cents<0 then category:=coalesce(category,base_category);end if;
      canonical_policy:=adjust->'policy';
      if adjust->'policy'='{"mode":"MATCH_REGULAR"}' then
        next_shares:=private.allocate_pair(abs(cents),weight_a,weight_b);
        canonical_policy:=jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',jsonb_build_array(next_shares[1]::text,next_shares[2]::text));
        basis:=jsonb_build_object('mode','CUSTOM_AMOUNT','weights',canonical_policy->'amounts');
      else
        detail:=private.approve_purchase(p_household,jsonb_build_object('description',previous->>'description',
          'period',obligation.period,'dueDate',obligation.due_date,'total',abs(cents)::text,'components',jsonb_build_array(
            jsonb_build_object('description','Ajuste confirmado','kind','BASE','cents',abs(cents)::text,'policy',adjust->'policy'))));
        if detail->'members' is distinct from previous->'members' or detail#>>'{incomeBasis,status}'='projection'
          or detail#>'{components,0,policy}' is distinct from adjust->'policy' then
          raise exception 'Ajuste exige responsabilidade confirmada dos integrantes originais.' using errcode='22023';end if;
        next_shares:=array[(detail#>>'{shares,0}')::bigint,(detail#>>'{shares,1}')::bigint];
        basis:=(detail#>'{components,0,snapshot}')||jsonb_build_object('incomeBasis',detail->'incomeBasis');
      end if;
      if cents<0 then next_shares:=array[-next_shares[1],-next_shares[2]];end if;
      detail:=jsonb_build_object('kind',kind,'signedCents',cents::text,'avoidable',avoidable,'reason',reason,
        'shares',jsonb_build_array(next_shares[1]::text,next_shares[2]::text));
      public_adjustments:=public_adjustments||jsonb_build_array(detail);
      detail:=detail||jsonb_build_object('kind',case when cents<0 then 'DISCOUNT' else 'FEE' end,'differenceKind',kind,
        'description',left(reason,200),'cents',abs(cents)::text,'policy',canonical_policy,'snapshot',basis,'categoryId',category);
      stored_adjustments:=stored_adjustments||jsonb_build_array(detail);
      due:=due+cents;
      if avoidable then avoidable_cost:=avoidable_cost+cents;end if;
      if kind='DISCOUNT' then explicit_discount:=explicit_discount-cents;end if;
    end loop;

    components:=components||stored_adjustments;
    select sum((x.value#>>'{shares,0}')::bigint)::bigint,sum((x.value#>>'{shares,1}')::bigint)::bigint
      into net_a,net_b from jsonb_array_elements(components) x(value);
    select coalesce(sum(a.cents),0) as total,coalesce(sum(a.financed_a_cents),0) as a,coalesce(sum(a.financed_b_cents),0) as b
    into active_funded from private.payment_allocations a join private.payments p
      on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=p_household and a.obligation_id=obligation.id and p.status in('CONFIRMED','PROVISIONAL');
    if due not between 1 and 999999999999999 or jsonb_array_length(components)>100 or
      net_a<active_funded.a or net_b<active_funded.b or due<active_funded.total or
      contingent>(previous->>'pendingMovementCents')::bigint or due<paid+contingent
    then raise exception 'O devido ou o rateio ficaria abaixo do valor já confirmado, reservado ou selecionado.' using errcode='22023';end if;
    paid:=paid+contingent;
    unfinished:=(previous->>'pendingMovementCents')::bigint>0 and contingent=0
      and revised_base is null and jsonb_array_length(stored_adjustments)=0;
    if settle and unfinished then
      raise exception 'A sobra ainda exige uma destinação explícita.' using errcode='22023';end if;
    if settle and (paid<>due or active_funded.total>(previous->>'confirmedCents')::bigint) then
      raise exception 'A baixa integral exige diferença zero e ausência de reservas provisórias.' using errcode='22023';end if;

    snapshot:=snapshot||jsonb_build_object('components',components,'total',due::text,
      'shares',jsonb_build_array(net_a::text,net_b::text));
    if revised_base is not null or jsonb_array_length(stored_adjustments)>0 then expected_version:=expected_version+1;end if;

    if contingent>0 then
      bank_snapshot:=private.bank_reconciliation_active_snapshot(p_household,payment.transaction_id);
      banking_payload:=jsonb_build_object('transactionId',payment.transaction_id,'transactionVersion',movement.version,
        'contributions',bank_snapshot->'contributions','allocations',jsonb_build_array(jsonb_build_object(
          'obligationId',obligation.id,'obligationVersion',expected_version,'cents',contingent::text,'reportVersion',null)));
      banking_plan:=private.plan_bank_reconciliation(p_household,banking_payload,
        case when expected_version<>obligation.version then jsonb_build_object('id',obligation.id,
          'beforeVersion',obligation.version,'version',expected_version,'snapshot',snapshot) end)->'preview';
      select a.value into applied_before from jsonb_array_elements(bank_snapshot->'allocations') a(value)
        where a.value->>'obligationId'=selected_obligation::text;
      select a.value into applied_after from jsonb_array_elements(banking_plan->'allocations') a(value)
        where a.value->>'obligationId'=selected_obligation::text;
      if net_a<active_funded.a+(applied_after#>>'{financed,0}')::bigint-(applied_before#>>'{financed,0}')::bigint
        or net_b<active_funded.b+(applied_after#>>'{financed,1}')::bigint-(applied_before#>>'{financed,1}')::bigint then
        raise exception 'A aplicação deslocaria uma responsabilidade provisória já reservada.' using errcode='22023';end if;
    end if;
  end if;

  proposed:=previous||jsonb_build_object('paymentVersion',payment.version+case when banking_plan is not null then 2 else 0 end,
    'obligationVersion',expected_version,'explanationVersion',(previous->>'explanationVersion')::integer+1,
    'regularCents',regular::text,'adjustedDueCents',due::text,'confirmedCents',paid::text,'remainingCents',greatest(due-paid,0)::text,
    'pendingMovementCents',((previous->>'pendingMovementCents')::bigint-contingent)::text,
    'differenceCents',(paid-regular)::text,'unexplainedCents',case when settle then (paid-due)::text end,'avoidableCents',avoidable_cost::text,
    'status',case when decision='EXPLAIN' and not unfinished then 'COMPLETE' else 'UNEXPLAINED' end,
    'recurrence',case when future_plan is not null then
      jsonb_set(previous->'recurrence','{version}',to_jsonb((future_plan->>'version')::integer+1)) else previous->'recurrence' end);
  return jsonb_build_object('preview',jsonb_build_object('payload',p_payload,'before',previous,'after',proposed,
    'adjustments',public_adjustments,'future',future_plan,'newPayment',banking_plan),'snapshot',snapshot,'base',revised_base,
    'adjustments',stored_adjustments,'bankingPayload',banking_payload,'discountCents',explicit_discount::text);
end;$$;


create function public.read_bank_difference(p_payment_id uuid,p_obligation_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; state jsonb;
begin
  actor:=private.duplicate_actor();
  state:=private.bank_difference_state(actor.household_id,p_payment_id,p_obligation_id);
  return jsonb_build_object('ok',true,'data',state,'version',greatest(1,(state->>'explanationVersion')::integer),'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function public.preview_bank_difference(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; preview jsonb;
begin
  actor:=private.duplicate_actor();
  preview:=private.bank_difference_plan(actor.household_id,p_payload)->'preview';
  return jsonb_build_object('ok',true,'data',preview,'version',greatest(1,(preview#>>'{before,explanationVersion}')::integer),'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a composição da diferença.');
end;$$;

create function public.record_bank_difference(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  plan jsonb;
  preview jsonb;
  updated_state jsonb;
  selected_obligation uuid;
  payment_id uuid;
  explanation_id uuid;
  selected_component uuid;
  generation integer;
  position integer;
  detail jsonb;
  revised_base jsonb;
  child jsonb;
  receipt jsonb;
  fingerprint text;
  correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version not between 0 and 2147483646
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception 'Revise a justificativa e a versão da explicação.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'A autorização mudou.' using errcode='42501';end if;

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_bank_difference' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  plan:=private.bank_difference_plan(actor.household_id,p_payload);
  preview:=plan->'preview';
  if p_version is distinct from (preview#>>'{before,explanationVersion}')::integer or preview is distinct from p_preview then
    raise exception 'A composição, o saldo ou a vigência mudou. Revise a prévia.' using errcode='40001';end if;
  updated_state:=preview->'after';
  selected_obligation:=(updated_state->>'obligationId')::uuid;
  payment_id:=(updated_state->>'paymentId')::uuid;
  generation:=(updated_state->>'explanationVersion')::integer;
  select d.id into explanation_id from private.bank_difference_versions d
    where d.household_id=actor.household_id and d.obligation_id=(updated_state->>'obligationId')::uuid
    order by d.version desc limit 1;
  explanation_id:=coalesce(explanation_id,gen_random_uuid());

  if updated_state->>'obligationVersion'<>preview#>>'{before,obligationVersion}' then
    update private.obligations o set total_cents=(updated_state->>'adjustedDueCents')::bigint,snapshot=plan->'snapshot',
      version=(updated_state->>'obligationVersion')::integer,updated_at=clock_timestamp()
      where o.household_id=actor.household_id and o.id=selected_obligation;
    revised_base:=nullif(plan->'base','null'::jsonb);
    if revised_base is not null then
      update private.obligation_components c set cents=(revised_base->>'signedCents')::bigint,snapshot=revised_base
        where c.household_id=actor.household_id and c.obligation_id=selected_obligation and c.position=1
        returning id into strict selected_component;
      update private.component_shares s set cents=(revised_base->'shares'->>
          case when s.member_id=(updated_state#>>'{members,0}')::uuid then 0 else 1 end)::bigint
        where s.household_id=actor.household_id and s.component_id=selected_component;
    end if;
    select coalesce(max(c.position),0) into position from private.obligation_components c
      where c.household_id=actor.household_id and c.obligation_id=selected_obligation;
    for detail in select value from jsonb_array_elements(plan->'adjustments') loop
      position:=position+1;
      insert into private.obligation_components(household_id,obligation_id,position,description,kind,cents,snapshot,category_id)
        values(actor.household_id,selected_obligation,position,detail->>'description',detail->>'kind',(detail->>'signedCents')::bigint,
          detail,(detail->>'categoryId')::uuid) returning id into selected_component;
      insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
        select actor.household_id,selected_component,(updated_state->'members'->>i)::uuid,(detail#>'{snapshot,weights}'->>i)::bigint,
          (detail->'shares'->>i)::bigint,detail->'snapshot' from generate_series(0,1) i;
    end loop;
    update private.recurrence_occurrences o set approval=plan->'snapshot',version=o.version+1,updated_at=clock_timestamp()
      where o.household_id=actor.household_id and o.obligation_id=selected_obligation;
  end if;

  if preview->'future'<>'null'::jsonb then
    child:=public.save_recurrence_revision(preview#>'{future,payload}',preview->'future',(preview#>>'{future,version}')::integer,gen_random_uuid(),p_reason);
    if child->>'ok' is distinct from 'true' then
      raise exception 'A vigência não pôde ser registrada. Revise a prévia.' using
        errcode=case when child->>'code'='PERIOD_CLOSED' then 'P0002' else '40001' end;end if;
  end if;
  if preview->'newPayment'<>'null'::jsonb then
    child:=public.record_bank_reconciliation(plan->'bankingPayload',preview->'newPayment',
      (preview#>>'{newPayment,paymentVersion}')::integer,gen_random_uuid(),p_reason);
    if child->>'ok' is distinct from 'true' or child->>'version' is distinct from updated_state->>'paymentVersion' then
      raise exception 'O excedente não pôde ser aplicado. Revise a prévia.' using
        errcode=case when child->>'code'='PERIOD_CLOSED' then 'P0002' else '40001' end;end if;
  end if;

  insert into private.bank_difference_versions(household_id,obligation_id,id,version,payment_id,original_cents,regular_cents,
    avoidable_cents,discount_cents,settlement_requested,status,snapshot)
    values(actor.household_id,selected_obligation,explanation_id,generation,payment_id,(updated_state->>'originalCents')::bigint,
      (updated_state->>'regularCents')::bigint,(updated_state->>'avoidableCents')::bigint,(plan->>'discountCents')::bigint,
      (p_payload->>'settle')::boolean,updated_state->>'status',preview);
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'reconciliation.explain',explanation_id,jsonb_build_object('after',preview),btrim(p_reason),correlation);
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',explanation_id),'version',generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'record_bank_difference',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Conciliação ou obrigação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a composição da diferença.');
end;$$;

revoke all on function private.bank_difference_state(uuid,uuid,uuid),private.bank_difference_plan(uuid,jsonb),
  private.plan_bank_reconciliation(uuid,jsonb,jsonb),public.read_bank_difference(uuid,uuid),
  public.preview_bank_difference(jsonb),public.record_bank_difference(jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_bank_difference(uuid,uuid),public.preview_bank_difference(jsonb),
  public.record_bank_difference(jsonb,jsonb,integer,uuid,text) to authenticated;

create or replace view public.recurrence_occurrences_read with(security_invoker=true) as
  select o.id,o.household_id,o.recurrence_id,o.sequence,o.period,o.original_due_date,o.due_date,
    o.original_amount_cents::text as original_amount_cents,o.regular_cents::text as regular_cents,
    o.estimated_cents::text as estimated_cents,o.charge_cents::text as charge_cents,o.amount_effective_period,o.amount_revision,
    o.responsibility,o.approval,o.obligation_id,o.version,o.created_at,o.updated_at,
    c.description,r.category_id,r.account_id,r.expense_owner_id,r.operational_payer_id,r.kind,
    coalesce(explanation.regular_cents,o.charge_cents,o.regular_cents)::text as expected_cents,p.cents::text as paid_cents,
    case when p.cents>=amount.due then 'SETTLED' when p.cents>0 then 'PARTIAL'
      when o.due_date>d.today then 'PLANNED' else 'OPEN' end as payment_status,
    o.due_date<d.today and p.cents<coalesce(amount.due,1) as overdue,
    case when o.approval#>>'{incomeBasis,status}'='projection' then 'PROJECTED' when o.obligation_id is not null then 'APPROVED'
      when coalesce(o.charge_cents,o.regular_cents) is null then 'AWAITING_CHARGE' else 'UNAVAILABLE' end as responsibility_status,
    amount.due::text as adjusted_due_cents,
    (amount.due-coalesce(explanation.regular_cents,o.charge_cents,o.regular_cents))::text as adjustment_cents,
    case when amount.due is not null then greatest(amount.due-p.cents,0)::text end as remaining_cents,
    coalesce(explanation.avoidable_cents,0)::text as avoidable_cents,
    coalesce(explanation.discount_cents,0)::text as discount_cents,
    case when explanation.settlement_requested and p.cents<>amount.due then 'UNEXPLAINED'
      else explanation.status end as explanation_status,
    explanation.version as explanation_version
  from private.recurrence_occurrences o
  join private.recurrences r on r.household_id=o.household_id and r.id=o.recurrence_id
  join private.commitments c on c.household_id=r.household_id and c.id=r.id
  left join private.obligations obligation on obligation.household_id=o.household_id and obligation.id=o.obligation_id
  left join lateral (
    select e.regular_cents,e.avoidable_cents,e.discount_cents,e.settlement_requested,e.status,e.version
    from private.bank_difference_versions e where e.household_id=o.household_id and e.obligation_id=o.obligation_id
    order by e.version desc limit 1
  ) explanation on true
  left join lateral (
    select coalesce(sum(r.cents),0) as cents from private.card_bill_refund_parts r
    where r.household_id=o.household_id and r.obligation_id=o.obligation_id
  ) refunds on true
  cross join lateral (select coalesce(obligation.total_cents-refunds.cents,o.charge_cents,o.regular_cents) as due) amount
  cross join lateral (select (now() at time zone 'America/Fortaleza')::date as today) d
  cross join lateral (
    select coalesce(sum(a.cents),0) as cents from private.payment_allocations a
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=o.household_id and a.obligation_id=o.obligation_id and p.status='CONFIRMED'
  ) p;
create or replace view public.calendar_occurrences_read with(security_invoker=true) as
  select o.id,o.household_id,o.recurrence_id,o.sequence,o.period,o.original_due_date,o.due_date,o.original_amount_cents,
    o.regular_cents,o.estimated_cents,o.charge_cents,o.amount_effective_period,o.amount_revision,o.responsibility,o.approval,
    o.obligation_id,o.version,o.created_at,o.updated_at,o.description,o.category_id,o.account_id,o.expense_owner_id,
    o.operational_payer_id,o.kind,o.expected_cents,o.paid_cents,o.payment_status,o.overdue,o.responsibility_status,
    r.paid_on as reported_paid_on,r.cents::text as reported_cents,r.version as reported_version,
    case
      when o.payment_status in('SETTLED','PARTIAL') then o.payment_status
      when (r.occurrence_id is not null and matched.payment_id is null) or exists(
        select from private.payment_allocations a join private.payments p
          on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
        where a.household_id=o.household_id and a.obligation_id=o.obligation_id and p.status='PROVISIONAL') then 'REPORTED'
      when o.overdue then 'MISSING_PAYMENT'
      else o.payment_status
    end as calendar_payment_status,
    matched.payment_id as reported_payment_id,matched.payment_version as reported_payment_version,
    o.adjusted_due_cents,o.adjustment_cents,o.remaining_cents,o.avoidable_cents,o.discount_cents,o.explanation_status,o.explanation_version
  from public.recurrence_occurrences_read o left join private.recurrence_payment_reports r
    on r.household_id=o.household_id and r.occurrence_id=o.id
  left join lateral (
    select l.payment_id,l.payment_version from private.bank_reconciliation_reports l
    join private.payments p on p.household_id=l.household_id and p.id=l.payment_id and p.version=l.payment_version and p.status='CONFIRMED'
    where l.household_id=r.household_id and l.occurrence_id=r.occurrence_id and l.report_version=r.version
    order by l.payment_id limit 1
  ) matched on true;
