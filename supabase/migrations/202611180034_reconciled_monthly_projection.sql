-- A confirmed bank movement may supply only its still-unapplied cents.
create function private.bank_reconciliation_active_snapshot(p_household uuid,p_transaction uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select v.snapshot from private.payments p join private.bank_reconciliation_versions v
    on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    where p.household_id=p_household and p.transaction_id=p_transaction and p.status='CONFIRMED';
$$;

alter function private.payment_match_available(private.bank_transactions,uuid) rename to payment_match_available_before_bank_reconciliation;
create function private.payment_match_available(p_movement private.bank_transactions,p_obligation uuid) returns bigint
language plpgsql stable security invoker set search_path='' as $$
declare
  active_snapshot jsonb:=private.bank_reconciliation_active_snapshot(p_movement.household_id,p_movement.id);
  remnant bigint;
  origin jsonb;
begin
  if active_snapshot is null then
    return private.payment_match_available_before_bank_reconciliation(p_movement,p_obligation);
  end if;
  remnant:=(active_snapshot->>'pendingCents')::bigint;
  if remnant<=0 or not private.bank_reconciliation_month_open(p_movement.household_id,(active_snapshot->>'paidOn')::date) then
    return null;
  end if;
  origin:=private.bank_reconciliation_origin(p_movement);
  if origin->>'paidOn' is distinct from active_snapshot->>'paidOn' then return null;end if;

  if exists(select from jsonb_array_elements(active_snapshot->'allocations') a(value)
    left join private.active_obligations o on o.household_id=p_movement.household_id and o.id=(a.value->>'obligationId')::uuid
    where o.id is null or not private.bank_reconciliation_month_open(p_movement.household_id,o.period)
      or not private.bank_reconciliation_month_open(p_movement.household_id,o.due_date)
      or not private.bank_reconciliation_month_open(p_movement.household_id,(a.value#>>'{report,paidOn}')::date)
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

revoke all on function private.bank_reconciliation_active_snapshot(uuid,uuid),
  private.payment_match_available(private.bank_transactions,uuid),private.payment_match_available_before_bank_reconciliation(private.bank_transactions,uuid)
  from public,anon,authenticated,service_role;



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
begin
  if posted then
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
    'blockedReason',case when not posted then 'NOT_POSTED' end,
    'lockedContributions',private.bank_reconciliation_active_snapshot(p_movement.household_id,p_movement.id)->'contributions');
end;$$;


create or replace function public.read_monthly_plan(p_period date,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  after_month date;
  today date:=(now() at time zone 'America/Fortaleza')::date;
  income jsonb;
  confirmed_income numeric;
  expected_income numeric;
  forecast_overdue boolean;
  data jsonb;
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01'
    or extract(day from p_period)<>1 or p_page is null or p_page not between 1 and 100000
  then return private.sync_error('VALIDATION_ERROR','Informe o mês e uma página válidos.'); end if;
  after_month:=(p_period+interval '1 month')::date;

  income:=private.income_basis(actor.household_id,p_period,false);
  confirmed_income:=case income->>'status' when 'confirmed' then
    (income#>>'{weights,0}')::numeric+(income#>>'{weights,1}')::numeric
    else case when income->>'reason'='ZERO' then 0::numeric end end;
  select coalesce(sum(e.cents),0),coalesce(bool_or(e.expected_on<=today),false)
    into expected_income,forecast_overdue
    from private.expected_incomes e where e.household_id=actor.household_id and e.period=p_period;

  with month_bills as materialized (
    select b.id,b.due_date,b.total_cents,(b.due_date>=p_period and b.due_date<after_month) as in_month
    from private.card_bills b where b.household_id=actor.household_id
      and ((b.due_date>=p_period and b.due_date<after_month) or (b.due_date is null and coalesce(b.total_cents,1)>0))
  ), possible_links as materialized (
    select l.obligation_id,i.bill_id,i.id as item_id
    from private.card_bill_items i join private.active_transaction_obligation_links l
      on l.household_id=i.household_id and l.transaction_id=private.effective_transaction_id(i.household_id,i.transaction_id)
    where i.household_id=actor.household_id and i.removed_at is null and i.transaction_id is not null
    union
    select a.obligation_id,a.bill_id,a.item_id from private.card_bill_adjustments a
      where a.household_id=actor.household_id and a.kind in('FEE','CARRY')
  ), obligations as materialized (
    select o.id,o.period,o.due_date,o.total_cents::numeric as total
    from private.active_obligations o
    where o.household_id=actor.household_id and (o.period=p_period or
      (o.due_date>=p_period and o.due_date<after_month) or exists(
        select 1 from possible_links x join month_bills b on b.id=x.bill_id where x.obligation_id=o.id))
  ), recurring as materialized (
    select o.obligation_id,o.period,o.due_date,o.category_id,o.expected_cents::numeric as expected,o.estimated_cents::numeric as estimate
    from public.recurrence_occurrences_read o where o.household_id=actor.household_id and o.obligation_id is null
      and (o.period=p_period or (o.due_date>=p_period and o.due_date<after_month))
  ), bills as materialized (
    select b.id,coalesce(b.due_date>=p_period and b.due_date<after_month,false) as in_month,b.due_date,
      case when b.total_cents is not null then least(greatest(b.total_cents::numeric-s.paid_cents::numeric,0),
        s.open_cents::numeric+s.reserved_cents::numeric) end as remaining
    from private.card_bills b join public.card_bill_payment_states_read s
      on s.household_id=b.household_id and s.bill_id=b.id
    where b.household_id=actor.household_id and (exists(select 1 from month_bills m where m.id=b.id)
      or exists(select 1 from possible_links x join obligations o on o.id=x.obligation_id where x.bill_id=b.id))
  ), reserved_targets as (
    select p.card_bill_id as bill_id,(u->>'itemId')::uuid as item_id,sum((u->>'cents')::numeric) as reserved
    from bills b join private.payments p on p.household_id=actor.household_id and p.card_bill_id=b.id and p.status='PROVISIONAL'
    join private.card_payment_versions v on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    cross join lateral jsonb_array_elements(v.snapshot->'targetUses') u
    group by p.card_bill_id,(u->>'itemId')::uuid
  ), targets as materialized (
    select b.id as bill_id,b.in_month,t.item_id,t.obligation_id,
      least(t.capacity::numeric,t.available::numeric+coalesce(rt.reserved,0)) as represented
    from bills b cross join lateral private.card_bill_payment_targets(actor.household_id,b.id) t
    left join reserved_targets rt on rt.bill_id=b.id and rt.item_id=t.item_id
    where t.obligation_id is not null
  ), overrepresented as (
    select b.id from bills b join targets t on t.bill_id=b.id
    where b.remaining is not null group by b.id,b.remaining having sum(t.represented)>b.remaining
  ), coverage as (
    select x.obligation_id,coalesce(sum(t.represented),0) as owned,
      coalesce(sum(t.represented) filter(where t.in_month),0) as in_month,
      bool_or(t.item_id is null or t.represented is null or bad.id is not null) as uncertain
    from possible_links x join obligations o on o.id=x.obligation_id
    left join targets t on t.bill_id=x.bill_id and t.item_id=x.item_id and t.obligation_id=x.obligation_id
    left join overrepresented bad on bad.id=x.bill_id group by x.obligation_id
  ), applied as (
    select a.obligation_id,sum(a.cents) as cents
    from obligations o join private.payment_allocations a
      on a.household_id=actor.household_id and a.obligation_id=o.id
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id
      and p.version=a.payment_version and p.status='CONFIRMED'
    group by a.obligation_id
  ), components as materialized (
    select item.obligation_id,item.category_id,item.cents::numeric as cents,c.kind
    from obligations o join private.obligation_components item on item.household_id=actor.household_id and item.obligation_id=o.id
    left join private.categories c on c.household_id=item.household_id and c.id=item.category_id
  ), obligation_due as (
    select o.id,o.due_date,o.total,
      greatest(o.total-coalesce(p.cents,0)-coalesce(refunds.cents,0),0) as outstanding,
      coalesce(c.owned,0) as owned,coalesce(c.in_month,0) as owned_in_month,coalesce(c.uncertain,false) as uncertain,
      f.cents as financing
    from obligations o left join applied p on p.obligation_id=o.id left join coverage c on c.obligation_id=o.id
    cross join lateral (select sum(r.cents) as cents from private.card_bill_refund_parts r
      where r.household_id=actor.household_id and r.obligation_id=o.id) refunds
    cross join lateral (select coalesce(sum(item.cents) filter(where item.kind='FINANCING'),0) as cents
      from components item where item.obligation_id=o.id) f
  ), scheduled_obligations as materialized (
    select o.*,
      case when o.due_date>=p_period and o.due_date<after_month then
        case when o.uncertain and o.outstanding>0 then null else greatest(o.outstanding-o.owned,0) end
      else 0 end as direct_due
    from obligation_due o
  ), schedules as (
    -- Um valor só muda de dono quando a fatura comprova a parcela incorporada.
    select case when b.due_date is not null then b.remaining end as known,null::numeric as estimate
    from bills b where b.in_month or (b.due_date is null and exists(select 1 from month_bills m where m.id=b.id))
    union all
    select expected,case when expected is null then estimate end
    from recurring where due_date>=p_period and due_date<after_month
    union all
    select direct_due,null::numeric from scheduled_obligations
    where due_date>=p_period and due_date<after_month
  ), due as (
    select coalesce(sum(known),0) as known,coalesce(sum(estimate),0) as estimated,
      count(*) filter(where known is null and estimate is null) as unknown
    from schedules
  ), financing_components as (
    select case when o.uncertain then null
      when o.financing=o.total then least(o.outstanding,o.direct_due+o.owned_in_month)
      when o.outstanding=o.total and o.direct_due+o.owned_in_month=o.total then o.financing end as known
    from scheduled_obligations o where o.financing>0 and o.outstanding>0
      and (o.due_date>=p_period and o.due_date<after_month or o.owned_in_month>0)
    union all
    select r.expected from recurring r join private.categories c on c.household_id=actor.household_id and c.id=r.category_id
    where c.kind='FINANCING' and r.due_date>=p_period and r.due_date<after_month
  ), financing as (
    select coalesce(sum(known),0) as known,count(*) filter(where known is null) as unknown from financing_components
  ), balances as (
    select sum(balance_cents) filter(where balance_date<=today and balance_date<after_month) as known,
      min(balance_date) filter(where balance_date<=today and balance_date<after_month) as first_date,
      count(balance_cents) filter(where balance_date<=today and balance_date<after_month) as known_count,count(*) as total
    from private.accounts a where a.household_id=actor.household_id and a.type in('BANK','CASH')
  ), category_activity as (
    select item.category_id,item.cents as known,null::numeric as estimate,false as unknown
    from obligations o join components item on item.obligation_id=o.id where o.period=p_period
    union all
    select r.category_id,r.expected,case when r.expected is null then r.estimate end,coalesce(r.expected,r.estimate) is null
    from recurring r where r.period=p_period
    union all
    select t.category_id,
      case when not t.needs_review and t.status='POSTED' then t.cents::numeric end,
      case when not t.needs_review and t.status='PENDING' then t.cents::numeric end,
      t.needs_review or t.cents is null
    from public.review_transactions_read t where t.household_id=actor.household_id and t.period=p_period
      and t.direction='OUT' and t.economic_type in('EXPENSE','FEE') and t.import_undone_at is null and not t.has_obligation
      -- A bank allocation settles existing consumption. Any unallocated remainder is still cash, not new consumption.
      and not exists(select from private.payments p join private.bank_reconciliation_versions v
        on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
        where p.household_id=t.household_id and p.transaction_id=t.id and p.status='CONFIRMED')
    union all
    select item.category_id,(entry.value->>'cents')::numeric,null::numeric,false
    from private.card_bill_adjustments a
    join private.card_bill_refund_parts r on r.household_id=a.household_id and r.adjustment_id=a.id
    cross join lateral jsonb_array_elements(r.components) entry
    join private.obligation_components item on item.household_id=r.household_id and item.obligation_id=r.obligation_id
      and item.id=(entry.value->>'componentId')::uuid
    where a.household_id=actor.household_id and a.kind='REFUND'
      and a.posting_date>=p_period and a.posting_date<after_month
  ), category_spending as (
    select a.category_id,coalesce(sum(a.known),0) as known,coalesce(sum(a.estimate),0) as estimated,
      count(*) filter(where a.unknown) as unknown
    from category_activity a left join private.categories c on c.household_id=actor.household_id and c.id=a.category_id
    where c.kind is null or c.kind in('CONSUMPTION','UNDECOMPOSED')
    group by a.category_id
  ), plan_limits as (
    select l.category_id,l.limit_cents,l.version
    from private.monthly_limits l where l.household_id=actor.household_id and l.period=p_period
  ), category_rows as materialized (
    select coalesce(a.category_id,l.category_id) as id,coalesce(c.name,'Sem categoria') as name,l.limit_cents,l.version,
      coalesce(a.known,0) as known,coalesce(a.estimated,0) as estimated,coalesce(a.unknown,0) as unknown
    from category_spending a full join plan_limits l on l.category_id=a.category_id
    left join private.categories c on c.household_id=actor.household_id and c.id=coalesce(a.category_id,l.category_id)
  ), category_page as (
    select * from category_rows order by name,id limit 20 offset (p_page-1)*20
  )
  select jsonb_build_object(
    'period',p_period,'confirmedIncomeCents',confirmed_income::text,'expectedIncomeCents',expected_income::text,
    'cash',jsonb_build_object('knownBalanceCents',b.known::text,'knownAccounts',b.known_count,
      'totalAccounts',b.total,'balanceDate',b.first_date,'knownDueCents',d.known::text,
      'estimatedDueCents',d.estimated::text,'financingDueCents',f.known::text,'financingUnknownCount',f.unknown,'unknownDueCount',d.unknown,
      'netCents',case when p_period=date_trunc('month',today::timestamp)::date
        and b.first_date=today and b.known_count=b.total and d.unknown=0 and not forecast_overdue
        and not exists(select 1 from private.bank_transactions t join private.accounts a
          on a.household_id=t.household_id and a.id=t.account_id and a.type in('BANK','CASH')
          where t.household_id=actor.household_id and t.status='POSTED' and t.import_undone_at is null
            and (t.civil_date=today or (expected_income>0 and t.period=p_period and t.economic_type='INCOME')))
        and not exists(select 1 from private.payments p where p.household_id=actor.household_id and p.status='CONFIRMED' and p.paid_on=today)
        then (b.known+expected_income-d.known-d.estimated)::text end,
      'committedBasisPoints',case when confirmed_income>0 and d.unknown=0
        then round((d.known+d.estimated)*10000/confirmed_income)::text end),
    'categories',jsonb_build_object('total',(select count(*) from category_rows),
      'rows',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'limitCents',r.limit_cents::text,
        'limitVersion',r.version,'knownCents',r.known::text,'estimatedCents',r.estimated::text,'unknownCount',r.unknown)
        order by r.name,r.id) from category_page r),'[]'::jsonb)))
  into data from due d cross join balances b cross join financing f;

  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Planejamento indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;
