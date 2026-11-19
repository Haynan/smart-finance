create or replace function private.bank_reconciliation_origin(p_movement private.bank_transactions)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  sources uuid[];
  dates date[];
  batches uuid[];
  proof jsonb;
  account_type text;
begin
  select a.type into account_type from private.accounts a
    where a.household_id=p_movement.household_id and a.id=p_movement.account_id;
  if p_movement.import_undone_at is not null or p_movement.cents<=0 or p_movement.cents is null
    or p_movement.direction<>'OUT' or p_movement.currency<>'BRL'
    or (p_movement.status<>'POSTED' and (p_movement.source<>'MANUAL' or p_movement.status<>'PENDING'))
    or not coalesce(
      (account_type='BANK' and p_movement.economic_type in('UNCLASSIFIED','EXPENSE','FEE','LOAN_REPAYMENT'))
      or (account_type='CASH' and p_movement.source='MANUAL' and p_movement.economic_type='LOAN_REPAYMENT'
        and p_movement.civil_date<=(now() at time zone 'America/Fortaleza')::date),false)
    or private.effective_transaction_id(p_movement.household_id,p_movement.id)<>p_movement.id
    or private.classification_origin_pending(p_movement)
  then raise exception 'Movimento indisponível para conciliação.' using errcode='22023';end if;
  select array_agg(id order by id) into sources from private.identity_group(p_movement.household_id,p_movement.id);
  if exists(select from private.transfer_links l where l.household_id=p_movement.household_id and l.state<>'REVERSED'
      and (l.outgoing_transaction_id=any(sources) or l.incoming_transaction_id=any(sources)))
    or exists(select from private.card_bill_items i where i.household_id=p_movement.household_id and i.transaction_id=any(sources) and i.removed_at is null)
    or private.card_adjustment_transaction_used(p_movement.household_id,sources)
  then raise exception 'A origem já representa transferência ou fatura.' using errcode='22023';end if;

  if account_type='CASH' then
    if cardinality(sources)<>1 then raise exception 'Revise a duplicidade da origem em espécie.' using errcode='22023';end if;
    select jsonb_build_array(jsonb_build_object('kind','MOVEMENT','id',t.id,'version',t.version::text,
      'stamp',t.xmin::text||':'||t.ctid::text,'detail',jsonb_build_object('postedOn',t.civil_date,'status',t.status,
        'source',t.source,'accountId',t.account_id,'cents',t.cents::text,'confirmedBy',t.confirmed_by,'confirmedAt',t.confirmed_at)))
      into proof from private.bank_transactions t where t.household_id=p_movement.household_id and t.id=p_movement.id;
    return jsonb_build_object('proof',proof,'paidOn',p_movement.civil_date,'transactionIds',sources,'batchIds','[]'::jsonb,'accountType','CASH');
  end if;

  with physical as materialized (
    select t.* from private.bank_transactions t
      where t.household_id=p_movement.household_id and t.id=any(sources)
        and t.status='POSTED' and t.account_id=p_movement.account_id and t.cents=p_movement.cents
        and t.direction='OUT' and t.currency='BRL' and t.import_undone_at is null
        and t.economic_type in('UNCLASSIFIED','EXPENSE','FEE','LOAN_REPAYMENT') and private.payment_statement_row(t)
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

create or replace function private.payment_match_targets(p_household uuid,p_period date,p_id uuid)
returns table(id uuid,due_date date,details jsonb)
language sql stable security invoker set search_path='' as $$
  select o.id,o.due_date,jsonb_build_object(
    'id',o.id,'commitmentId',c.id,'version',o.version,'description',c.description,'dueDate',o.due_date,
    'openCents',balance.open::text,'expectedAccountId',r.account_id,
    'reported',case when report.occurrence_id is not null
      then jsonb_build_object('paidOn',report.paid_on,'cents',report.cents::text,'version',report.version) end,
    'status',case when paid.confirmed>0 then 'PARTIAL' when report.occurrence_id is not null or paid.provisional then 'REPORTED' else 'OPEN' end)||
      case when c.kind in('CASH_LOAN','THIRD_PARTY_CARD') then jsonb_build_object('targetKind',c.kind) else '{}'::jsonb end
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
    and c.kind in('ONE_OFF','RECURRENCE','CASH_LOAN','THIRD_PARTY_CARD') and bill.cents is not null and balance.open>0
    and o.snapshot#>>'{incomeBasis,status}' is distinct from 'projection';
$$;

create or replace function private.plan_bank_reconciliation(p_household uuid,p_payload jsonb,p_patch jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  movement private.bank_transactions;
  payment private.payments;
  obligation private.obligations;
  reported private.recurrence_payment_reports;
  origin jsonb;
  sources uuid[];
  bank_day date;
  posting_day date;
  approved_adjustment date;
  reentry jsonb;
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
  confirm_cash boolean;
  use_cash boolean;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or not (p_payload?&array['transactionId','transactionVersion','contributions','allocations'])
    or p_payload-array['transactionId','transactionVersion','contributions','allocations','confirmCash']<>'{}'::jsonb
    or (p_payload?'confirmCash' and p_payload->'confirmCash'<>'true'::jsonb)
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
  use_cash:=coalesce(origin->>'accountType'='CASH',false);
  confirm_cash:=use_cash and movement.status='PENDING';
  if confirm_cash<>(p_payload?'confirmCash') then
    raise exception 'Confirme explicitamente apenas o desembolso pendente em espécie.' using errcode='22023';end if;
  bank_day:=(origin->>'paidOn')::date;
  sources:=array(select value::uuid from jsonb_array_elements_text(origin->'transactionIds'));


  total:=movement.cents;
  contributed_a:=(p_payload#>>'{contributions,0}')::bigint;
  contributed_b:=(p_payload#>>'{contributions,1}')::bigint;
  if contributed_a+contributed_b<>total then
    raise exception 'As contribuições devem somar o valor do movimento.' using errcode='22023';end if;

  select * into payment from private.payments p where p.household_id=p_household and p.transaction_id=movement.id;
  if exists(select from private.payments p where p.household_id=p_household and p.transaction_id=any(sources)
    and p.transaction_id<>movement.id and p.status<>'REVERSED')
  then raise exception 'Outra origem do grupo tem pagamento ativo.' using errcode='22023';end if;

  approved_adjustment:=private.bank_reconciliation_open_adjustment(p_household,movement.id,bank_day);
  posting_day:=case when payment.status in('CONFIRMED','REVERSED') then greatest(bank_day,payment.posting_date) else bank_day end;
  if not private.bank_reconciliation_month_open(p_household,posting_day)
    or (not private.bank_reconciliation_month_open(p_household,bank_day) and approved_adjustment is null)
  then raise exception 'A competência de liquidação está fechada e não há compensação aberta aprovada.' using errcode='P0002';end if;
  if payment.status='REVERSED' then
    reentry:=private.bank_reconciliation_reentry_snapshot(p_household,movement.id);
    if reentry is null or reentry->'contributions' is distinct from p_payload->'contributions' then
      raise exception 'Preserve os aportes registrados antes da reversão.' using errcode='22023';end if;
  end if;

  capacity:=total;
  pending_a:=contributed_a;
  pending_b:=contributed_b;
  if payment.id is not null then
    if payment.card_bill_id is not null or payment.transfer_link_id is not null or payment.amount_cents<>total or (
      payment.status='REVERSED' and not exists(select from private.bank_reconciliation_reversals r
        where r.household_id=p_household and r.payment_id=payment.id and r.reversal_version=payment.version
          and r.snapshot->>'resultStatus'='REVERSED')) then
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
        if (approved_adjustment is null or obligation.id=any(requested_ids)) and (
          not private.bank_reconciliation_month_open(p_household,obligation.period)
          or not private.bank_reconciliation_month_open(p_household,obligation.due_date)
          or not private.bank_reconciliation_month_open(p_household,(previous_item#>>'{report,paidOn}')::date))
        then raise exception 'Uma obrigação ou informe da geração anterior está fechado.' using errcode='P0002';end if;
      end loop;
      capacity:=(previous->>'pendingCents')::bigint;
      pending_a:=(previous#>>'{pendingContributions,0}')::bigint;
      pending_b:=(previous#>>'{pendingContributions,1}')::bigint;
      allocations:=previous->'allocations';
    elsif payment.status='PROVISIONAL' then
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

    if movement.economic_type='LOAN_REPAYMENT' and target->>'targetKind' is null then
      raise exception 'Uma devolução só pode quitar prestações de financiamento de terceiro.' using errcode='22023';end if;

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
    'proofStamp',encode(extensions.digest((origin->'proof')::text,'sha256'),'hex'))||
    case when posting_day<>bank_day then jsonb_build_object('postingDate',posting_day) else '{}'::jsonb end||
    case when use_cash then jsonb_build_object('accountType','CASH') else '{}'::jsonb end||
    case when confirm_cash then jsonb_build_object('confirmCash',true) else '{}'::jsonb end);
end;$$;

create or replace function public.record_bank_reconciliation(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  previous private.payments;
  plan jsonb;
  preview jsonb;
  stored_preview jsonb;
  confirmed_movement private.bank_transactions;
  allocation jsonb;
  report jsonb;
  selected_payment uuid;
  generation integer;
  bank_day date;
  posting_day date;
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

  stored_preview:=preview;
  if preview->'confirmCash'='true'::jsonb then
    update private.bank_transactions t set status='POSTED',version=t.version+1,confirmed_by=actor.id,
      confirmed_at=clock_timestamp(),updated_at=clock_timestamp()
    where t.household_id=actor.household_id and t.id=(preview->>'transactionId')::uuid
      and t.version=(preview->>'transactionVersion')::integer and t.status='PENDING'
    returning * into confirmed_movement;
    if not found then raise exception 'A saída em espécie foi atualizada.' using errcode='40001';end if;
    plan:=private.bank_reconciliation_origin(confirmed_movement);
    stored_preview:=preview||jsonb_build_object('transactionVersion',confirmed_movement.version,
      'proofStamp',encode(extensions.digest((plan->'proof')::text,'sha256'),'hex'));
  end if;
  selected_payment:=previous.id;
  generation:=p_version+1;
  bank_day:=(preview->>'paidOn')::date;
  posting_day:=coalesce((preview->>'postingDate')::date,bank_day);
  if selected_payment is null then
    insert into private.payments(household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at)
    values(actor.household_id,(preview->>'transactionId')::uuid,(preview->>'amountCents')::bigint,bank_day,bank_day,'CONFIRMED',
      (preview#>>'{members,0}')::uuid,(preview#>>'{members,1}')::uuid,actor.id,actor.id,clock_timestamp())
    returning id into selected_payment;
  else
    if previous.status='CONFIRMED' then
      insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
      select s.household_id,s.payment_id,generation,s.member_id,-s.cents,posting_day,'REVERSE',s.id from private.settlement_postings s
        where s.household_id=actor.household_id and s.payment_id=previous.id and s.payment_version=previous.version and s.kind='APPLY';
      update private.payments set status='REVERSED',version=generation,updated_at=clock_timestamp() where id=selected_payment;
      generation:=generation+1;
    end if;
    update private.payments set status='CONFIRMED',version=generation,posting_date=posting_day,confirmed_by=actor.id,confirmed_at=clock_timestamp(),
      updated_at=clock_timestamp() where id=selected_payment;
  end if;
  insert into private.bank_reconciliation_versions(household_id,payment_id,payment_version,snapshot,proof,transaction_ids,batch_ids)
  values(actor.household_id,selected_payment,generation,stored_preview,plan->'proof',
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
      (preview->'credits'->>i)::bigint,posting_day,'APPLY' from generate_series(0,1) i;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,case when preview->>'accountType'='CASH' then 'reconciliation.cash_record' else 'reconciliation.record' end,selected_payment,jsonb_build_object('after',preview),btrim(p_reason),correlation);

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

create or replace function private.payment_match_available_before_bank_reconciliation(p_movement private.bank_transactions,p_obligation uuid) returns bigint
language plpgsql stable security invoker set search_path='' as $$
declare
  source_ids uuid[]:=array[p_movement.id];
  has_overlay boolean;
begin
  if p_movement.id is null or p_movement.import_undone_at is not null or p_movement.cents is null or p_movement.cents<=0
    or p_movement.direction<>'OUT' or p_movement.currency<>'BRL' or p_movement.status not in('POSTED','PENDING')
    or p_movement.economic_type not in('UNCLASSIFIED','EXPENSE','FEE','LOAN_REPAYMENT')
    or not exists(select from private.accounts a where a.household_id=p_movement.household_id and a.id=p_movement.account_id and a.type='BANK')
    or exists(select from private.transaction_duplicate_merges m where m.household_id=p_movement.household_id
      and m.shadow_id=p_movement.id and m.state='ACTIVE')
  then return null;end if;
  has_overlay:=exists(select from private.transaction_duplicate_merges m where m.household_id=p_movement.household_id
    and m.canonical_id=p_movement.id and m.state='ACTIVE');
  if has_overlay then
    select array_agg(id order by id) into source_ids from private.identity_group(p_movement.household_id,p_movement.id);
  end if;
  if has_overlay or exists(select from private.duplicate_candidates d where d.household_id=p_movement.household_id and d.state='OPEN'
      and (d.first_transaction_id=p_movement.id or d.second_transaction_id=p_movement.id)) then
    if private.classification_origin_pending(p_movement) then return null;end if;
  elsif exists(select from private.external_transaction_refs r where r.household_id=p_movement.household_id
      and r.transaction_id=p_movement.id and (r.source_missing_at is not null or r.pending_revision is not null))
    or exists(select from private.import_rows r where r.household_id=p_movement.household_id
      and r.transaction_id=p_movement.id and r.pending_revision is not null)
  then return null;end if;
  if not private.payment_statement_row(p_movement) then
    if not has_overlay or not exists(select from private.bank_transactions t where t.household_id=p_movement.household_id
      and t.id=any(source_ids) and t.id<>p_movement.id and t.account_id=p_movement.account_id and t.cents=p_movement.cents
      and t.direction=p_movement.direction and t.currency=p_movement.currency and t.import_undone_at is null
      and (t.status=p_movement.status or (p_movement.source='MANUAL' and t.status='POSTED'))
      and private.payment_statement_row(t))
    then return null;end if;
  end if;
  if exists(select from private.transfer_links l where l.household_id=p_movement.household_id and l.state<>'REVERSED'
      and (l.outgoing_transaction_id=any(source_ids) or l.incoming_transaction_id=any(source_ids)))
    or exists(select from private.transaction_obligation_links l join private.active_obligations o
      on o.household_id=l.household_id and o.id=l.obligation_id where l.household_id=p_movement.household_id
      and l.transaction_id=any(source_ids) and l.obligation_id<>p_obligation)
    or exists(select from private.payments p where p.household_id=p_movement.household_id and p.transaction_id=any(source_ids)
      and p.status<>'REVERSED' and (p.status<>'PROVISIONAL' or p.card_bill_id is not null or p.transaction_id<>p_movement.id
        or not exists(select from private.payment_allocations a where a.household_id=p.household_id and a.payment_id=p.id
          and a.payment_version=p.version and a.obligation_id=p_obligation)
        or exists(select from private.payment_allocations a where a.household_id=p.household_id and a.payment_id=p.id
          and a.payment_version=p.version and a.obligation_id<>p_obligation)))
  then return null;end if;
  return p_movement.cents;
end;$$;

create or replace function private.payment_match_available(p_movement private.bank_transactions,p_obligation uuid) returns bigint
language plpgsql stable security invoker set search_path='' as $$
declare
  active_snapshot jsonb:=private.bank_reconciliation_active_snapshot(p_movement.household_id,p_movement.id);
  remnant bigint;
  origin jsonb;
  adjustment_day date;
  physical_day date;
  cash_account boolean;
begin
  if p_movement.economic_type='LOAN_REPAYMENT' and not exists(
    select from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    where o.household_id=p_movement.household_id and o.id=p_obligation and c.kind in('CASH_LOAN','THIRD_PARTY_CARD')
  ) then return null;end if;
  if active_snapshot is null then
    cash_account:=exists(select from private.accounts a
      where a.household_id=p_movement.household_id and a.id=p_movement.account_id and a.type='CASH');
    if cash_account then
      if p_movement.economic_type<>'LOAN_REPAYMENT' or p_movement.source<>'MANUAL'
        or not private.bank_reconciliation_month_open(p_movement.household_id,p_movement.civil_date)
          and private.bank_reconciliation_open_adjustment(p_movement.household_id,p_movement.id,p_movement.civil_date) is null
        or exists(select from private.transaction_obligation_links l join private.active_obligations o
            on o.household_id=l.household_id and o.id=l.obligation_id
          where l.household_id=p_movement.household_id and l.transaction_id=p_movement.id)
        or exists(select from private.payments p where p.household_id=p_movement.household_id and p.transaction_id=p_movement.id
          and (p.status<>'REVERSED' or private.bank_reconciliation_reentry_snapshot(p_movement.household_id,p_movement.id) is null))
      then return null;end if;
      origin:=private.bank_reconciliation_origin(p_movement);
      remnant:=p_movement.cents;
    else
      remnant:=private.payment_match_available_before_bank_reconciliation(p_movement,p_obligation);
    end if;
    if remnant is null or private.bank_reconciliation_reentry_snapshot(p_movement.household_id,p_movement.id) is null then
      return remnant;end if;
    origin:=coalesce(origin,private.bank_reconciliation_origin(p_movement));
    physical_day:=(origin->>'paidOn')::date;
    adjustment_day:=private.bank_reconciliation_open_adjustment(p_movement.household_id,p_movement.id,physical_day);
    if not private.bank_reconciliation_month_open(p_movement.household_id,physical_day) and adjustment_day is null then
      return null;end if;
    if exists(select from private.payments p where p.household_id=p_movement.household_id and p.transaction_id=p_movement.id
      and not private.bank_reconciliation_month_open(p_movement.household_id,p.posting_date)) then return null;end if;
    return remnant;
  end if;
  remnant:=(active_snapshot->>'pendingCents')::bigint;
  if remnant<=0 then return null;end if;
  origin:=private.bank_reconciliation_origin(p_movement);
  if origin->>'paidOn' is distinct from active_snapshot->>'paidOn' then return null;end if;
  physical_day:=(origin->>'paidOn')::date;
  adjustment_day:=private.bank_reconciliation_open_adjustment(p_movement.household_id,p_movement.id,physical_day);
  if (not private.bank_reconciliation_month_open(p_movement.household_id,physical_day) and adjustment_day is null)
    or exists(select from private.payments p where p.household_id=p_movement.household_id and p.transaction_id=p_movement.id
      and not private.bank_reconciliation_month_open(p_movement.household_id,p.posting_date))
  then return null;end if;

  if exists(select from jsonb_array_elements(active_snapshot->'allocations') a(value)
    left join private.active_obligations o on o.household_id=p_movement.household_id and o.id=(a.value->>'obligationId')::uuid
    where o.id is null or ((adjustment_day is null or o.id=p_obligation) and
      (not private.bank_reconciliation_month_open(p_movement.household_id,o.period)
      or not private.bank_reconciliation_month_open(p_movement.household_id,o.due_date)
      or not private.bank_reconciliation_month_open(p_movement.household_id,(a.value#>>'{report,paidOn}')::date)))
  ) or exists(select from private.transaction_obligation_links l join private.active_obligations o
      on o.household_id=l.household_id and o.id=l.obligation_id
    where l.household_id=p_movement.household_id
      and l.transaction_id in(select value::uuid from jsonb_array_elements_text(origin->'transactionIds'))
      and l.obligation_id<>p_obligation
      and not exists(select from jsonb_array_elements(active_snapshot->'allocations') a(value)
        where a.value->>'obligationId'=l.obligation_id::text)
  ) then return null;end if;
  return remnant;
exception when invalid_parameter_value then return null;
end;$$;

create or replace function private.payment_match_candidate(p_movement private.bank_transactions,p_account_name text,p_available bigint,
  p_target jsonb,p_evidence jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  evidence_keys jsonb;
  score jsonb;
  evidence_kinds jsonb:='[]';
  due date:=(p_target->>'dueDate')::date;
  open_cents bigint:=(p_target->>'openCents')::bigint;
  posted boolean:=private.payment_match_posted(p_movement);
  cash_account boolean:=exists(select from private.accounts a
    where a.household_id=p_movement.household_id and a.id=p_movement.account_id and a.type='CASH');
begin
  if posted and not cash_account then
    evidence_keys:=private.payment_match_keys(p_movement);
    select coalesce(jsonb_agg(k.kind order by k.i),'[]') into evidence_kinds
      from unnest(array['REFERENCE','BENEFICIARY','ALIAS']) with ordinality k(kind,i)
      where evidence_keys->>k.kind is not null;
    score:=private.payment_candidate_score(due,open_cents,p_movement.civil_date,p_available,
      evidence_keys->>'REFERENCE'=p_evidence->>'REFERENCE',evidence_keys->>'BENEFICIARY'=p_evidence->>'BENEFICIARY',
      evidence_keys->>'ALIAS'=p_evidence->>'ALIAS',p_movement.account_id=(p_target->>'expectedAccountId')::uuid);
  else
    score:=jsonb_build_object('score',0,'factors','[]'::jsonb,'dateDistance',abs(p_movement.civil_date-due),
      'amountDistance',abs(open_cents-p_available)::text);
  end if;
  return score||jsonb_build_object('id',p_movement.id,'version',p_movement.version,'date',p_movement.civil_date,
    'description',p_movement.original_description,'accountId',p_movement.account_id,'accountName',p_account_name,
    'cents',p_movement.cents::text,'availableCents',p_available::text,'tied',false,'evidenceKinds',evidence_kinds,
    'blockedReason',case when not posted and not cash_account then 'NOT_POSTED' end,
    'lockedContributions',coalesce(private.bank_reconciliation_active_snapshot(p_movement.household_id,p_movement.id),
      private.bank_reconciliation_reentry_snapshot(p_movement.household_id,p_movement.id))->'contributions')||
    case when cash_account then jsonb_build_object('accountType','CASH') else '{}'::jsonb end||
    case when cash_account and not posted then jsonb_build_object('requiresCashConfirmation',true) else '{}'::jsonb end||
    case when p_movement.economic_type='LOAN_REPAYMENT' then jsonb_build_object('debtOnly',true) else '{}'::jsonb end;
end;$$;

create or replace function public.read_payment_candidates(p_obligation_id uuid,p_mode text default 'INITIAL',p_page integer default 1,
  p_from date default null,p_to date default null,p_account_id uuid default null,p_term text default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  target jsonb;
  terms jsonb;
  data jsonb;
  due date;
  first_day date:=p_from;
  last_day date:=p_to;
  search_term text:=private.normalized_rule_description(p_term);
begin
  actor:=private.duplicate_actor();
  if p_obligation_id is null or p_mode is null or p_mode not in('INITIAL','EXPANDED') or p_page is null or p_page not between 1 and 100000
    or (p_mode='INITIAL' and (p_page<>1 or num_nonnulls(p_from,p_to,p_account_id,p_term)>0))
    or p_from not between date '0001-01-01' and date '9999-12-31' or p_to not between date '0001-01-01' and date '9999-12-31'
    or p_from>p_to or (p_term is not null and (length(search_term) not between 1 and 200 or private.rule_control_text(p_term)))
  then return private.sync_error('VALIDATION_ERROR','Revise a busca de pagamentos.');end if;
  select t.details,t.due_date into target,due from private.payment_match_targets(actor.household_id,null,p_obligation_id) t;
  if not found then raise exception 'Obrigação indisponível' using errcode='42501';end if;
  if p_account_id is not null and not exists(select from private.accounts a where a.household_id=actor.household_id
    and a.id=p_account_id and (a.type='BANK' or (a.type='CASH' and target?'targetKind')))
    then raise exception 'Conta indisponível' using errcode='42501';end if;
  if p_mode='INITIAL' then
    first_day:=greatest(due-7,date '0001-01-01');
    last_day:=least(due+15,date '9999-12-31');
  end if;
  select coalesce(jsonb_object_agg(e.kind,e.evidence_key),'{}') into terms from private.payment_match_evidence e
    where e.household_id=actor.household_id and e.commitment_id=(target->>'commitmentId')::uuid;

  with scope as materialized (
    select t as movement,t.id,t.civil_date,a.name as account_name
    from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
      and (a.type='BANK' or (p_mode='EXPANDED' and target?'targetKind' and a.type='CASH' and t.source='MANUAL'))
    where t.household_id=actor.household_id and t.direction='OUT' and t.currency='BRL' and t.cents>0 and t.import_undone_at is null
      and (t.economic_type in('UNCLASSIFIED','EXPENSE','FEE') or (target?'targetKind' and t.economic_type='LOAN_REPAYMENT'))
      and (p_mode='EXPANDED' or t.status='POSTED' or t.source='MANUAL')
      and (first_day is null or (t.period>=date_trunc('month',first_day::timestamp)::date and t.civil_date>=first_day))
      and (last_day is null or (t.period<=date_trunc('month',last_day::timestamp)::date and t.civil_date<=last_day))
      and (p_account_id is null or t.account_id=p_account_id)
      and (search_term is null or position(search_term in private.normalized_rule_description(t.original_description))>0)
  ), available as materialized (
    select s.*,q.cents from scope s cross join lateral (
      select private.payment_match_available(s.movement,p_obligation_id) as cents offset 0
    ) q where q.cents is not null
  ), initial_scored as materialized (
    select a.id,private.payment_match_candidate(a.movement,a.account_name,a.cents,target,terms) as candidate
    from available a where p_mode='INITIAL'
  ), initial_ranked as (
    select s.candidate,row_number() over(order by (s.candidate->>'score')::integer desc,
      (s.candidate->>'dateDistance')::integer,(s.candidate->>'amountDistance')::numeric,s.id) as position,
      count(*) over(partition by s.candidate->>'score')>1 as tied
    from initial_scored s where (s.candidate->>'score')::integer>=30 and s.candidate->>'blockedReason' is null
  ), expanded_page as materialized (
    select * from available a where p_mode='EXPANDED' order by a.civil_date desc,a.id limit 20 offset (p_page-1)*20
  ), page as materialized (
    select i.candidate||jsonb_build_object('tied',i.tied) as candidate,i.position
    from initial_ranked i where i.position<=5
    union all
    select private.payment_match_candidate(e.movement,e.account_name,e.cents,target,terms),
      row_number() over(order by e.civil_date desc,e.id) from expanded_page e
  )
  select jsonb_build_object('obligation',target,'mode',p_mode,'page',p_page,'pageSize',case when p_mode='INITIAL' then 5 else 20 end,
    'total',case when p_mode='INITIAL' then count(*) else (select count(*) from available) end,
    'rows',coalesce(jsonb_agg(p.candidate order by p.position),'[]')) into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Obrigação ou conta indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create or replace function public.read_bank_reconciliation_reversal(p_payment_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  payment private.payments;
  movement private.bank_transactions;
  current_basis private.bank_reconciliation_versions;
  rows jsonb;
begin
  actor:=private.duplicate_actor();
  current_basis:=private.active_bank_reversal_basis(actor.household_id,p_payment_id);
  select * into strict payment from private.payments p where p.household_id=actor.household_id and p.id=p_payment_id;
  select * into movement from private.bank_transactions t where t.household_id=actor.household_id and t.id=payment.transaction_id;
  select coalesce(jsonb_agg(jsonb_build_object('obligationId',a.value->'obligationId','description',a.value->'description',
    'cents',a.value->'cents','hasReport',coalesce(jsonb_typeof(a.value->'report')='object',false)) order by a.value->>'obligationId'),'[]')
    into rows from jsonb_array_elements(current_basis.snapshot->'allocations') a(value);
  return jsonb_build_object('ok',true,'version',payment.version,'correlationId',gen_random_uuid(),'data',
    jsonb_build_object('paymentId',payment.id,'paymentVersion',payment.version,'paidOn',current_basis.snapshot->'paidOn',
      'postingDate',payment.posting_date,'amountCents',payment.amount_cents::text,'pendingCents',current_basis.snapshot->'pendingCents',
      'members',current_basis.snapshot->'members','credits',current_basis.snapshot->'credits',
      'sourceNeedsReview',private.bank_reversal_source_needs_review(movement,current_basis),
      'sourcePeriodClosed',not private.bank_reconciliation_month_open(actor.household_id,(current_basis.snapshot->>'paidOn')::date),
      'allocations',rows)||case when current_basis.snapshot->>'accountType'='CASH'
        then jsonb_build_object('accountType','CASH') else '{}'::jsonb end);
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create or replace function private.plan_bank_reconciliation_reversal(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  payment private.payments;
  movement private.bank_transactions;
  current_basis private.bank_reconciliation_versions;
  older jsonb;
  predecessor jsonb;
  previous_line jsonb;
  retained_amounts jsonb;
  predecessor_amounts jsonb;
  proposed jsonb;
  posting date;
  selected jsonb;
  candidate jsonb;
  reviewed jsonb:='[]';
  retained jsonb:='[]';
  target_id uuid;
  removed_by_id jsonb:='{}';
  removed bigint;
  previous_applied bigint;
  kept bigint;
  sum_removed bigint:=0;
  prior_financed bigint[];
  retained_financed bigint[];
  funded_a bigint:=0;
  funded_b bigint:=0;
  total_contributions bigint[];
  pending_before bigint[];
  retained_contributions bigint[];
  pending_after bigint[];
  credits_before bigint[];
  credits_after bigint[];
  after_version integer;
  has_report boolean;
  remaining bigint;
  status text;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or not (p_payload?&array['paymentId','paymentVersion','postingDate','allocations'])
    or p_payload-array['paymentId','paymentVersion','postingDate','allocations']<>'{}'
    or jsonb_typeof(p_payload->'paymentId') is distinct from 'string'
    or jsonb_typeof(p_payload->'paymentVersion') is distinct from 'number' or p_payload->>'paymentVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'postingDate') is distinct from 'string' or p_payload->>'postingDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'allocations') is distinct from 'array' then
    raise exception 'Informe o pagamento, a data e as alocações da reversão.' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'allocations') not between 1 and 100 then
    raise exception 'Selecione de uma a cem alocações.' using errcode='22023';end if;
  select * into payment from private.payments p where p.household_id=p_household and p.id=(p_payload->>'paymentId')::uuid;
  if not found then raise exception 'Conciliação indisponível nesta família.' using errcode='42501';end if;
  if payment.version<>(p_payload->>'paymentVersion')::integer then
    raise exception 'A conciliação já foi atualizada.' using errcode='40001';end if;
  current_basis:=private.active_bank_reversal_basis(p_household,payment.id);
  older:=current_basis.snapshot;
  select b.snapshot into predecessor from private.bank_reconciliation_versions b where b.household_id=p_household
    and b.payment_id=payment.id and b.payment_version=(older->>'paymentVersion')::integer and b.payment_version<payment.version;
  posting:=(p_payload->>'postingDate')::date;
  if posting not between date '0001-01-01' and date '9999-12-31' or posting<payment.posting_date then
    raise exception 'Escolha uma data igual ou posterior ao registro contábil da conciliação.' using errcode='22023';end if;
  if not private.bank_reconciliation_month_open(p_household,posting) then
    raise exception 'Escolha uma data de compensação em competência aberta.' using errcode='P0002';end if;

  for selected in select value from jsonb_array_elements(p_payload->'allocations') loop
    if jsonb_typeof(selected) is distinct from 'object' or not (selected?&array['obligationId','cents'])
      or selected-array['obligationId','cents']<>'{}'
      or jsonb_typeof(selected->'obligationId') is distinct from 'string'
      or jsonb_typeof(selected->'cents') is distinct from 'string' or selected->>'cents'!~'^[1-9][0-9]{0,14}$' then
      raise exception 'Revise os centavos de cada alocação.' using errcode='22023';end if;
    target_id:=(selected->>'obligationId')::uuid;
    if removed_by_id?target_id::text then raise exception 'Selecione a alocação apenas uma vez.' using errcode='22023';end if;
    select a.value into candidate from jsonb_array_elements(older->'allocations') a(value)
      where a.value->>'obligationId'=target_id::text;
    if not found or (selected->>'cents')::bigint>(candidate->>'cents')::bigint then
      raise exception 'A reversão excede os centavos alocados nesta obrigação.' using errcode='22023';end if;
    removed_by_id:=removed_by_id||jsonb_build_object(target_id::text,selected->>'cents');
  end loop;

  for candidate in select value from jsonb_array_elements(older->'allocations') a order by value->>'obligationId' loop
    target_id:=(candidate->>'obligationId')::uuid;
    removed:=coalesce((removed_by_id->>target_id::text)::bigint,0);
    previous_applied:=(candidate->>'cents')::bigint;
    kept:=previous_applied-removed;
    sum_removed:=sum_removed+removed;
    prior_financed:=array[(candidate#>>'{financed,0}')::bigint,(candidate#>>'{financed,1}')::bigint];
    select a.value into previous_line from jsonb_array_elements(predecessor->'allocations') a(value)
      where a.value->>'obligationId'=target_id::text;
    if removed>0 and kept=(previous_line->>'cents')::bigint
      and (previous_line#>>'{financed,0}')::bigint<=prior_financed[1]
      and (previous_line#>>'{financed,1}')::bigint<=prior_financed[2] then
      retained_financed:=array[(previous_line#>>'{financed,0}')::bigint,(previous_line#>>'{financed,1}')::bigint];
    else
      retained_financed:=private.allocate_pair(kept,prior_financed[1],prior_financed[2]);
    end if;
    has_report:=coalesce(jsonb_typeof(candidate->'report')='object',false);
    select greatest(b.due_a-b.paid_a+b.due_b-b.paid_b+removed,0) into remaining
      from private.card_bill_adjustment_balance(p_household,target_id) b;
    if remaining is null then raise exception 'Uma alocação não tem mais obrigação ativa.' using errcode='40001';end if;

    reviewed:=reviewed||jsonb_build_array(jsonb_build_object('obligationId',target_id,'description',candidate->'description',
      'appliedBeforeCents',previous_applied::text,'unappliedCents',removed::text,'appliedAfterCents',kept::text,'remainingCents',remaining::text,
      'reportAction',case when not has_report then 'NONE' when removed>0 then 'RELEASED' else 'RETAINED' end));
    if kept>0 then
      funded_a:=funded_a+retained_financed[1];
      funded_b:=funded_b+retained_financed[2];
      if removed>0 then
        candidate:=candidate||jsonb_build_object('cents',kept::text,
          'financed',jsonb_build_array(retained_financed[1]::text,retained_financed[2]::text),
          'openAfterCents',((candidate->>'openAfterCents')::bigint+removed)::text,'report',null);
      end if;
      retained:=retained||jsonb_build_array(candidate);
    end if;
  end loop;

  total_contributions:=array[(older#>>'{contributions,0}')::bigint,(older#>>'{contributions,1}')::bigint];
  pending_before:=array[(older#>>'{pendingContributions,0}')::bigint,(older#>>'{pendingContributions,1}')::bigint];
  select jsonb_object_agg(a.value->>'obligationId',a.value->'cents') into retained_amounts from jsonb_array_elements(retained) a(value);
  select jsonb_object_agg(a.value->>'obligationId',a.value->'cents') into predecessor_amounts
    from jsonb_array_elements(predecessor->'allocations') a(value);
  -- Restaurar exatamente uma geração conhecida preserva seu desempate e o histórico de aportes.
  if retained_amounts is not null and retained_amounts=predecessor_amounts and older->'contributions'=predecessor->'contributions' then
    pending_after:=array[(predecessor#>>'{pendingContributions,0}')::bigint,(predecessor#>>'{pendingContributions,1}')::bigint];
  else
    retained_contributions:=private.allocate_pair(payment.amount_cents-pending_before[1]-pending_before[2]-sum_removed,
      total_contributions[1]-pending_before[1],total_contributions[2]-pending_before[2]);
    pending_after:=array[total_contributions[1]-retained_contributions[1],total_contributions[2]-retained_contributions[2]];
  end if;
  credits_before:=array[(older#>>'{credits,0}')::bigint,(older#>>'{credits,1}')::bigint];
  credits_after:=private.contribution_credits(total_contributions[1]-pending_after[1],total_contributions[2]-pending_after[2],funded_a,funded_b);
  status:=case when jsonb_array_length(retained)>0 then 'CONFIRMED' else 'REVERSED' end;
  after_version:=payment.version+case when status='CONFIRMED' then 2 else 1 end;

  proposed:=(older-'postingDate')||jsonb_build_object('paymentId',payment.id,'paymentVersion',payment.version+1,
    'pendingCents',(pending_after[1]+pending_after[2])::text,'pendingContributions',jsonb_build_array(pending_after[1]::text,pending_after[2]::text),
    'credits',jsonb_build_array(credits_after[1]::text,credits_after[2]::text),'allocations',retained)||
    case when posting<>(older->>'paidOn')::date then jsonb_build_object('postingDate',posting) else '{}'::jsonb end;
  select * into movement from private.bank_transactions t where t.household_id=p_household and t.id=payment.transaction_id;
  return jsonb_build_object('paymentSnapshot',proposed,'preview',jsonb_build_object(
    'payload',p_payload,'paidOn',older->'paidOn','previousPostingDate',payment.posting_date,
    'sourceNeedsReview',private.bank_reversal_source_needs_review(movement,current_basis),
    'previousPeriodClosed',not private.bank_reconciliation_month_open(p_household,payment.posting_date),
    'resultPaymentVersion',after_version,'resultStatus',status,'members',older->'members','amountCents',payment.amount_cents::text,
    'pendingBeforeCents',older->'pendingCents','pendingAfterCents',proposed->'pendingCents','creditsBefore',older->'credits',
    'creditsAfter',proposed->'credits','creditsDelta',jsonb_build_array((credits_after[1]-credits_before[1])::text,(credits_after[2]-credits_before[2])::text),
    'allocations',reviewed)||case when older->>'accountType'='CASH'
      then jsonb_build_object('accountType','CASH') else '{}'::jsonb end);
end;$$;

create or replace function public.record_bank_reconciliation_reversal(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  payment private.payments;
  current_basis private.bank_reconciliation_versions;
  plan jsonb;
  preview jsonb;
  snapshot jsonb;
  row_plan jsonb;
  posting date;
  reversal_generation integer;
  applied_generation integer;
  prior_event uuid;
  apply_action text;
  reverse_action text;
  selected_event uuid;
  receipt jsonb;
  fingerprint text;
  reason text:=private.duplicate_reason(p_reason);
  correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_version is null or p_version<1 or p_key is null or reason is null or length(reason) not between 3 and 500 or private.rule_control_text(reason)
  then raise exception 'Informe a versão da conciliação e justifique a reversão.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  actor:=private.duplicate_actor();

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_bank_reconciliation_reversal' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  plan:=private.plan_bank_reconciliation_reversal(actor.household_id,p_payload);
  preview:=plan->'preview';
  if p_version is distinct from (preview#>>'{payload,paymentVersion}')::integer or p_preview is distinct from preview then
    raise exception 'A conciliação ou a prévia mudou. Confira novamente.' using errcode='40001';end if;
  select * into strict payment from private.payments p where p.household_id=actor.household_id and p.id=(p_payload->>'paymentId')::uuid;
  current_basis:=private.active_bank_reversal_basis(actor.household_id,payment.id);
  posting:=(p_payload->>'postingDate')::date;
  reversal_generation:=payment.version+1;
  applied_generation:=(preview->>'resultPaymentVersion')::integer;
  snapshot:=plan->'paymentSnapshot';
  apply_action:=case when preview->>'accountType'='CASH' then 'reconciliation.cash_record' else 'reconciliation.record' end;
  reverse_action:=case when preview->>'accountType'='CASH' then 'reconciliation.cash_reverse' else 'reconciliation.reverse' end;

  select e.id into prior_event from public.audit_events e
    where e.household_id=actor.household_id and e.entity_id=payment.id and (
      (e.action=reverse_action and e.changes#>>'{after,resultPaymentVersion}'=payment.version::text)
      or (e.action=apply_action and e.changes#>>'{after,paymentVersion}' in ((payment.version-1)::text,(payment.version-2)::text)))
      and not exists(select from public.audit_events back where back.household_id=e.household_id and back.reverses=e.id)
    order by (e.action=reverse_action) desc,
      case when e.action=apply_action then (e.changes#>>'{after,paymentVersion}')::integer end desc nulls last,e.id limit 1;

  insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
    select s.household_id,s.payment_id,reversal_generation,s.member_id,-s.cents,posting,'REVERSE',s.id
      from private.settlement_postings s where s.household_id=actor.household_id and s.payment_id=payment.id
        and s.payment_version=payment.version and s.kind='APPLY';
  update private.payments p set status='REVERSED',version=reversal_generation,posting_date=posting,updated_at=clock_timestamp()
    where p.household_id=actor.household_id and p.id=payment.id;

  if preview->>'resultStatus'='CONFIRMED' then
    update private.payments p set status='CONFIRMED',version=applied_generation,posting_date=posting,
      confirmed_by=actor.id,confirmed_at=clock_timestamp(),updated_at=clock_timestamp() where p.household_id=actor.household_id and p.id=payment.id;
    insert into private.bank_reconciliation_versions(household_id,payment_id,payment_version,snapshot,proof,transaction_ids,batch_ids)
      values(actor.household_id,payment.id,applied_generation,snapshot,current_basis.proof,current_basis.transaction_ids,current_basis.batch_ids);
    insert into private.bank_reconciliation_reports(household_id,payment_id,payment_version,occurrence_id,report_version,paid_on,cents,actor_id)
      select r.household_id,r.payment_id,applied_generation,r.occurrence_id,r.report_version,r.paid_on,r.cents,r.actor_id
      from private.bank_reconciliation_reports r join private.recurrence_occurrences o
        on o.household_id=r.household_id and o.id=r.occurrence_id
      where r.household_id=actor.household_id and r.payment_id=payment.id and r.payment_version=payment.version
        and exists(select from jsonb_array_elements(preview->'allocations') a(value)
          where a.value->>'obligationId'=o.obligation_id::text and a.value->>'reportAction'='RETAINED');
    for row_plan in select value from jsonb_array_elements(snapshot->'allocations') loop
      insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents,basis)
        values(actor.household_id,payment.id,applied_generation,(row_plan->>'obligationId')::uuid,(row_plan->>'cents')::bigint,
          (row_plan#>>'{financed,0}')::bigint,(row_plan#>>'{financed,1}')::bigint,'BANK_RECONCILIATION');
    end loop;
    insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents,pending_cents)
      select actor.household_id,payment.id,applied_generation,(snapshot->'members'->>i)::uuid,
        (snapshot->'contributions'->>i)::bigint,(snapshot->'pendingContributions'->>i)::bigint from generate_series(0,1) i;
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
      select actor.household_id,payment.id,applied_generation,(snapshot->'members'->>i)::uuid,(snapshot->'credits'->>i)::bigint,
        posting,'APPLY' from generate_series(0,1) i;
  end if;

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id,reverses)
    values(actor.household_id,actor.id,reverse_action,payment.id,jsonb_build_object('after',preview),reason,correlation,prior_event)
    returning id into selected_event;
  insert into private.bank_reconciliation_reversals(household_id,payment_id,reversal_version,audit_event_id,posting_date,snapshot)
    values(actor.household_id,payment.id,reversal_generation,selected_event,posting,preview);
  insert into private.bank_reconciliation_reversal_parts(household_id,payment_id,reversal_version,obligation_id,cents)
    select actor.household_id,payment.id,reversal_generation,(a.value->>'obligationId')::uuid,(a.value->>'unappliedCents')::bigint
      from jsonb_array_elements(preview->'allocations') a(value) where a.value->>'unappliedCents'<>'0';

  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',payment.id),'version',applied_generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'record_bank_reconciliation_reversal',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Conciliação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A conciliação mudou. Confira uma nova prévia.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a composição da reversão.');
end;$$;

create or replace view public.third_party_cards_read with(security_invoker=true) as
  select t.repayment_id as id,t.household_id,r.description,p.name as creditor_name,
    (a.first_due_date+make_interval(months=>a.installment_count-1))::date as acquisition_last_due_date,
    (r.first_due_date+make_interval(months=>r.installment_count-1))::date as repayment_last_due_date,
    balance.open_cents,balance.remaining_installments,t.preview,balance.next_due_date
  from private.third_party_card_terms t
  join private.third_parties p on p.household_id=t.household_id and p.id=t.third_party_id
  join private.commitments r on r.household_id=t.household_id and r.id=t.repayment_id
  join private.commitments a on a.household_id=t.household_id and a.id=t.acquisition_id
  cross join lateral (
    select coalesce(sum(i.open_cents::bigint),0)::text as open_cents,
      count(*) filter(where i.open_cents::bigint>0) as remaining_installments,
      min(i.due_date) filter(where i.open_cents::bigint>0) as next_due_date
    from public.third_party_card_installments_read i
    where i.household_id=t.household_id and i.card_id=t.repayment_id and i.plan_kind='REPAYMENT'
  ) balance;

create function private.list_reconciliation_targets(p_period date,p_page integer,p_debt_only boolean) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare actor public.household_members; data jsonb;
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01'
    or extract(day from p_period)<>1 or p_page is null or p_page not between 1 and 100000
  then return private.sync_error('VALIDATION_ERROR','Informe a competência e a página.');end if;
  with targets as materialized (
    select * from private.payment_match_targets(actor.household_id,p_period,null) t
    where not p_debt_only or t.details?'targetKind'
  ), page as (select * from targets order by due_date,id limit 20 offset (p_page-1)*20)
  select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from targets),
    'rows',coalesce(jsonb_agg(p.details order by p.due_date,p.id),'[]')) into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Conciliação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create or replace function public.list_reconciliation_targets(p_period date,p_page integer default 1) returns jsonb
language sql stable security definer set search_path='' as $$
  select private.list_reconciliation_targets(p_period,p_page,false);
$$;

create function public.list_debt_reconciliation_targets(p_period date,p_page integer default 1) returns jsonb
language sql stable security definer set search_path='' as $$
  select private.list_reconciliation_targets(p_period,p_page,true);
$$;

revoke all on function private.list_reconciliation_targets(date,integer,boolean),public.list_debt_reconciliation_targets(date,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.list_debt_reconciliation_targets(date,integer) to authenticated;
