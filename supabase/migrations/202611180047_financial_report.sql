create or replace function private.classification_origin_pending(p_movement private.bank_transactions) returns boolean
language plpgsql stable security invoker set search_path='' as $$
begin
  -- A singleton with no unresolved candidate has no counterpart or captured alias basis to compare.
  if not exists(select from private.transaction_duplicate_merges m where m.household_id=p_movement.household_id and m.state='ACTIVE'
      and (m.canonical_id=p_movement.id or m.shadow_id=p_movement.id))
    and not exists(select from private.duplicate_candidates d where d.household_id=p_movement.household_id and d.state<>'DISTINCT'
      and (d.first_transaction_id=p_movement.id or d.second_transaction_id=p_movement.id)) then
    return exists(
      select from private.bank_transactions t where t.household_id=p_movement.household_id and t.id=p_movement.id
      and (t.import_undone_at is not null or t.cents is null or t.cents<=0
        or exists(select from private.external_transaction_refs r where r.household_id=t.household_id and r.transaction_id=t.id
          and (r.pending_revision is not null or r.source_missing_at is not null))
        or exists(select from private.import_rows r where r.household_id=t.household_id and r.transaction_id=t.id and r.pending_revision is not null)));
  end if;
  return (
    with group_ids as materialized(select id from private.identity_group(p_movement.household_id,p_movement.id)),
    related as materialized(select d.* from group_ids g join lateral(
      select candidate.* from private.duplicate_candidates candidate where candidate.household_id=p_movement.household_id
        and (candidate.first_transaction_id=g.id or candidate.second_transaction_id=g.id) offset 0) d on true)
    select private.identity_source_pending(p_movement.household_id,p_movement.id) or exists(
      select from related d join lateral(select source.import_undone_at from private.bank_transactions source
        where source.household_id=d.household_id and source.id=d.first_transaction_id offset 0) a on true
      join lateral(select source.import_undone_at from private.bank_transactions source
        where source.household_id=d.household_id and source.id=d.second_transaction_id offset 0) b on true
      where a.import_undone_at is null and b.import_undone_at is null and private.duplicate_effective_state(d)='OPEN'));
end;$$;

create function private.financial_report_expenses(p_household uuid,p_period date,p_category uuid default null,p_filter_category boolean default false)
returns table(id uuid,kind text,description text,expense_date date,category_id uuid,cents numeric,bill_id uuid)
language sql stable security invoker set search_path='' as $$
  select o.id,'OBLIGATION',c.description,o.period,item.category_id,sum(item.cents::numeric),null::uuid
  from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  join private.obligation_components item on item.household_id=o.household_id and item.obligation_id=o.id
  left join private.categories category on category.household_id=item.household_id and category.id=item.category_id
  left join private.recurrence_occurrences r on r.household_id=o.household_id and r.obligation_id=o.id
  where o.household_id=p_household and o.period=p_period
    and (not p_filter_category or item.category_id is not distinct from p_category)
    and (category.kind is null or category.kind in('CONSUMPTION','UNDECOMPOSED'))
    and (c.kind not in('CASH_LOAN','THIRD_PARTY_CARD') or item.kind='FEE')
    and o.snapshot#>>'{incomeBasis,status}' is distinct from 'projection'
    and (r.id is null or r.due_date<=(now() at time zone 'America/Fortaleza')::date or r.charge_cents is not null
      or exists(select from private.payment_allocations a join private.payments pay
        on pay.household_id=a.household_id and pay.id=a.payment_id and pay.version=a.payment_version and pay.status='CONFIRMED'
        where a.household_id=o.household_id and a.obligation_id=o.id))
  group by o.id,c.description,o.period,item.category_id
  having sum(item.cents::numeric)<>0

  union all

  -- An entered charge establishes the nominal expense even when its responsibility is still projected.
  select r.id,'OCCURRENCE',r.description,r.period,r.category_id,r.charge_cents::numeric,null::uuid
  from public.recurrence_occurrences_read r
  left join private.categories category on category.household_id=r.household_id and category.id=r.category_id
  where r.household_id=p_household and r.period=p_period and r.obligation_id is null and r.charge_cents is not null
    and (not p_filter_category or r.category_id is not distinct from p_category)
    and (category.kind is null or category.kind in('CONSUMPTION','UNDECOMPOSED'))

  union all

  select t.id,'TRANSACTION',t.original_description,t.civil_date,t.category_id,t.cents::numeric,null::uuid
  from private.bank_transactions t
  left join private.categories category on category.household_id=t.household_id and category.id=t.category_id
  where t.household_id=p_household and t.period=p_period and t.direction='OUT' and t.economic_type in('EXPENSE','FEE')
    and (not p_filter_category or t.category_id is not distinct from p_category)
    and t.import_undone_at is null and t.status='POSTED' and t.cents is not null
    and private.effective_transaction_id(t.household_id,t.id)=t.id and not private.classification_origin_pending(t)
    and not exists(select from private.active_transaction_obligation_links l where l.household_id=t.household_id and l.transaction_id=t.id)
    and (category.kind is null or category.kind in('CONSUMPTION','UNDECOMPOSED'))
    and not exists(select from private.payments p join private.bank_reconciliation_versions v
      on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
      where p.household_id=t.household_id and p.transaction_id=t.id and p.status='CONFIRMED')

  union all

  select a.id,'CARD_REFUND','Estorno de compra de cartão',a.posting_date,item.category_id,sum((entry.value->>'cents')::numeric),a.bill_id
  from private.card_bill_adjustments a
  join private.card_bill_refund_parts r on r.household_id=a.household_id and r.adjustment_id=a.id
  cross join lateral jsonb_array_elements(r.components) entry
  join private.obligation_components item on item.household_id=r.household_id and item.obligation_id=r.obligation_id
    and item.id=(entry.value->>'componentId')::uuid
  left join private.categories category on category.household_id=item.household_id and category.id=item.category_id
  where a.household_id=p_household and a.kind='REFUND' and a.posting_date>=p_period and a.posting_date<(p_period+interval '1 month')::date
    and (not p_filter_category or item.category_id is not distinct from p_category)
    and (category.kind is null or category.kind in('CONSUMPTION','UNDECOMPOSED'))
  group by a.id,a.posting_date,item.category_id,a.bill_id;
$$;

create function private.financial_report_schedule(p_household uuid,p_period date)
returns jsonb language sql stable security invoker set search_path='' as $$
  with bounds as (select (p_period+interval '1 month')::date next_month),
  obligations as materialized (
    select o.id,c.description,o.due_date,greatest(b.due_a-b.paid_a,0)::numeric+greatest(b.due_b-b.paid_b,0) open
    from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    cross join lateral private.card_bill_adjustment_balance(o.household_id,o.id) b
    where o.household_id=p_household and o.due_date>=p_period and o.due_date<(select next_month from bounds)
      and c.kind<>'THIRD_PARTY_ACQUISITION' and (b.paid_a<b.due_a or b.paid_b<b.due_b)
  ), bills as materialized (
    select b.id,b.due_date,'Fatura · '||a.name description,
      least(greatest(b.total_cents::numeric-s.paid_cents::numeric,0),s.open_cents::numeric+s.reserved_cents::numeric) open
    from private.card_bills b join private.accounts a on a.household_id=b.household_id and a.id=b.account_id
    join public.card_bill_payment_states_read s on s.household_id=b.household_id and s.bill_id=b.id
    where b.household_id=p_household and b.due_date is not null and b.total_cents is not null and (
      (b.due_date>=p_period and b.due_date<(select next_month from bounds))
      or exists(select from private.card_bill_items i join private.active_transaction_obligation_links l
        on l.household_id=i.household_id and l.transaction_id=private.effective_transaction_id(i.household_id,i.transaction_id)
        join obligations o on o.id=l.obligation_id where i.household_id=b.household_id and i.bill_id=b.id and i.removed_at is null)
      or exists(select from private.card_bill_adjustments x join obligations o on o.id=x.obligation_id
        where x.household_id=b.household_id and x.bill_id=b.id and x.kind in('FEE','CARRY')))
  ), reserves as (
    select p.card_bill_id,(u->>'itemId')::uuid item_id,sum((u->>'cents')::numeric) cents
    from bills b join private.payments p on p.household_id=p_household and p.card_bill_id=b.id and p.status='PROVISIONAL'
    join private.card_payment_versions v on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    cross join lateral jsonb_array_elements(v.snapshot->'targetUses') u
    group by p.card_bill_id,(u->>'itemId')::uuid
  ), coverage as (
    select t.obligation_id,sum(least(t.capacity::numeric,t.available::numeric+coalesce(r.cents,0))) represented
    from bills b cross join lateral private.card_bill_payment_targets(p_household,b.id) t
    left join reserves r on r.card_bill_id=b.id and r.item_id=t.item_id
    where b.open>0 and t.obligation_id is not null and t.available is not null and t.capacity is not null
    group by t.obligation_id
  ), upcoming as (
    select o.id,'OBLIGATION' kind,o.description,o.due_date d,greatest(o.open-coalesce(c.represented,0),0) open_cents
    from obligations o left join coverage c on c.obligation_id=o.id where o.open>coalesce(c.represented,0)
    union all
    select r.id,'OCCURRENCE',r.description,r.due_date,r.expected_cents::numeric
    from public.recurrence_occurrences_read r where r.household_id=p_household and r.obligation_id is null
      and r.due_date>=p_period and r.due_date<(select next_month from bounds)
    union all
    select b.id,'CARD_BILL',b.description,b.due_date,b.open from bills b
    where b.due_date>=p_period and b.due_date<(select next_month from bounds) and b.open>0
  ), ending as (
    select r.id,'RECURRENCE' kind,r.description,coalesce(last.due_date,r.final_due_date) d,last.remaining_cents::numeric open_cents
    from public.recurrences_read r left join public.recurrence_occurrences_read last
      on last.household_id=r.household_id and last.recurrence_id=r.id and last.period=r.final_period
    where r.household_id=p_household
    union all
    select l.id,'CASH_LOAN',l.description,l.last_due_date,l.open_cents::numeric
    from public.cash_loans_read l where l.household_id=p_household
    union all
    select c.id,'THIRD_PARTY_CARD',c.description,c.repayment_last_due_date,c.open_cents::numeric
    from public.third_party_cards_read c where c.household_id=p_household
    union all
    select c.id,'CARD_PURCHASE',c.description,c.last_due_date,coalesce(b.open_cents,0)
    from public.card_purchase_plans_read c cross join lateral (
      select sum(greatest(v.due_a-v.paid_a,0)::numeric+greatest(v.due_b-v.paid_b,0)) open_cents
      from private.card_purchase_occurrences r
      cross join lateral private.card_bill_adjustment_balance(r.household_id,r.effective_obligation_id) v
      where r.household_id=c.household_id and r.commitment_id=c.id
    ) b where c.household_id=p_household
  ), endings as (
    select * from ending where d>=p_period and d<(select next_month from bounds)
  )
  select jsonb_build_object(
    'upcoming',jsonb_build_object('total',(select count(*) from upcoming),'rows',
      (select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'description',description,'dueDate',d,
        'openCents',open_cents::text) order by d,id),'[]') from (select * from upcoming order by d,id limit 6) q)),
    'ending',jsonb_build_object('total',(select count(*) from endings),'rows',
      (select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'description',description,'lastDueDate',d,
        'openCents',open_cents::text) order by d,id),'[]') from (select * from endings order by d,id limit 6) q)));
$$;

create function private.financial_report_expense_basis(p_household uuid,p_period date)
returns jsonb language sql stable security invoker set search_path='' as $$
  with grouped as (
    select coalesce(e.category_id::text,'UNCATEGORIZED') key,coalesce(c.name,'Sem categoria') name,sum(e.cents) cents,
      jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'description',e.description,'date',e.expense_date,
        'cents',e.cents::text)||case when e.bill_id is not null then jsonb_build_object('billId',e.bill_id) else '{}'::jsonb end
        order by e.expense_date desc,e.id,e.kind) items
    from private.financial_report_expenses(p_household,p_period) e
    left join private.categories c on c.household_id=p_household and c.id=e.category_id
    group by e.category_id,c.name
  )
  select jsonb_build_object('total',coalesce(sum(g.cents),0)::text,'groups',coalesce(jsonb_object_agg(g.key,
    jsonb_build_object('name',g.name,'cents',g.cents::text,'items',g.items)),'{}')) from grouped g;
$$;

create function private.financial_report_expense_totals(p_household uuid,p_period date)
returns jsonb language sql stable security invoker set search_path='' as $$
  with grouped as (
    select coalesce(e.category_id::text,'UNCATEGORIZED') key,sum(e.cents) cents
    from private.financial_report_expenses(p_household,p_period) e group by e.category_id
  )
  select jsonb_build_object('total',coalesce(sum(g.cents),0)::text,'groups',coalesce(jsonb_object_agg(g.key,
    jsonb_build_object('cents',g.cents::text)),'{}')) from grouped g;
$$;

create function private.financial_report_category_rows(p_plan jsonb,p_expenses jsonb) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(x.row||jsonb_build_object('expenseCents',coalesce(
    p_expenses#>array['groups',coalesce(x.row->>'id','UNCATEGORIZED'),'cents'],'"0"')) order by x.n),'[]')
  from jsonb_array_elements(p_plan#>'{categories,rows}') with ordinality x(row,n);
$$;

create function private.financial_report_payload(p_household uuid,p_period date,p_closure jsonb,p_plan jsonb,p_expenses jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  income jsonb:=p_closure->'incomeBasis'; settlement jsonb:=p_closure->'settlement';
  status text; considered numeric; confirmed numeric; metrics jsonb; checks jsonb;
begin
  status:=case income->>'status' when 'confirmed' then 'CONFIRMED' when 'projection' then 'PROJECTED'
    else case when income->>'reason'='ZERO' and income->>'sourcePeriod'=p_period::text then 'ZERO' else 'MISSING' end end;
  considered:=case when status='ZERO' then 0 when status in('CONFIRMED','PROJECTED')
    then (income#>>'{weights,0}')::numeric+(income#>>'{weights,1}')::numeric end;
  confirmed:=case when status in('CONFIRMED','ZERO') then considered end;
  metrics:=private.financial_report_obligation_metrics(p_household,p_period);
  select coalesce(jsonb_agg(x order by (x->>'required')::boolean desc,
    array_position(array['DIFFERENCES','REPORTED','FUNDING','BANK_EXCESS','CARD_EXCESS','REIMBURSEMENT_EXCESS',
      'PROVISIONAL','REIMBURSEMENTS','UNCLASSIFIED','INCOME','OPEN_OBLIGATIONS'],x->>'kind')),'[]')
  into checks from jsonb_array_elements(p_closure->'checks') x where x->>'kind'<>'INTEGRITY';
  return jsonb_build_object('competence',(metrics->'competence')||jsonb_build_object('expensesCents',p_expenses->'total'),
    'cash',private.financial_report_cash(p_household,p_period),
    'income',jsonb_build_object('status',status,'consideredCents',considered::text,'confirmedCents',confirmed::text,
      'sourcePeriod',case when status<>'MISSING' then income->'sourcePeriod' end,
      'committedBasisPoints',case when confirmed>0 then p_plan#>'{cash,committedBasisPoints}' end),
    'projection',(p_plan->'cash')||jsonb_build_object('expectedIncomeCents',p_plan->'expectedIncomeCents'),
    'punctuality',metrics->'punctuality',
    'settlement',case when jsonb_typeof(settlement)='object' then jsonb_build_object(
      'members',settlement->'members','endingCredit',settlement#>'{confirmed,endingCredit}',
      'externalOpenCents',settlement#>'{forecast,externalOpenCents}') end,
    'pending',checks)||private.financial_report_schedule(p_household,p_period);
end;$$;

create function private.financial_report_obligation_metrics(p_household uuid,p_period date)
returns jsonb language sql stable security invoker set search_path='' as $$
  with targets as materialized (
    select o.id,o.due_date,greatest(coalesce(d.regular_cents,r.charge_cents,r.regular_cents,o.total_cents)::numeric-offsets.total,0) expected,
      b.due_a::numeric+b.due_b due,b.paid_a::numeric+b.paid_b paid,offsets.total displaced,
      coalesce(d.avoidable_cents,0) avoidable,
      charge.discount,
      coalesce(d.regular_cents-d.original_cents,case when r.amount_effective_period=o.period and r.amount_revision>1
        and r.regular_cents is distinct from r.original_amount_cents then r.regular_cents-r.original_amount_cents end,0) adjustment,
      (d.status='UNEXPLAINED' or (d.settlement_requested and b.paid_a::numeric+b.paid_b<>b.due_a::numeric+b.due_b)
        or (b.paid_a::numeric+b.paid_b<b.due_a::numeric+b.due_b and reversal.revised>coalesce(d.created_at,'-infinity'::timestamptz))) explain
    from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    cross join lateral private.card_bill_adjustment_balance(o.household_id,o.id) b
    cross join lateral private.debt_agreement_offset(o.household_id,o.id) offsets
    left join private.recurrence_occurrences r on r.household_id=o.household_id and r.obligation_id=o.id
    left join lateral (select d.* from private.bank_difference_versions d where d.household_id=o.household_id and d.obligation_id=o.id
      order by d.version desc limit 1) d on true
    cross join lateral (select max(v.created_at) revised from private.bank_reconciliation_reversal_parts v
      where v.household_id=o.household_id and v.obligation_id=o.id) reversal
    cross join lateral (select coalesce(-sum(component.cents::numeric),0) discount from private.obligation_components component
      where component.household_id=o.household_id and component.obligation_id=o.id and component.kind='DISCOUNT'
        and component.snapshot->>'debtComponent' is distinct from 'FORGIVENESS') charge
    where o.household_id=p_household and o.period=p_period and c.kind<>'THIRD_PARTY_ACQUISITION'
  ), pending as (
    -- A bank movement may cover several targets, but its unapplied balance is a single amount.
    select source.obligation_id,sum((v.snapshot->>'pendingCents')::numeric) cents
    from private.payments p join private.bank_reconciliation_versions v on v.household_id=p.household_id
      and v.payment_id=p.id and v.payment_version=p.version
    cross join lateral (
      select a.obligation_id from private.payment_allocations a join private.obligations o
        on o.household_id=a.household_id and o.id=a.obligation_id
      where a.household_id=p.household_id and a.payment_id=p.id and a.payment_version=p.version
      order by o.period,o.id limit 1
    ) source
    where p.household_id=p_household and p.status='CONFIRMED' and (v.snapshot->>'pendingCents')::numeric>0
    group by source.obligation_id
  ), known as (
    select t.expected,t.due,t.paid,t.avoidable,t.discount,t.adjustment,
      case when t.explain or p.cents>0 then greatest(abs(t.paid-t.due),coalesce(p.cents,0)) end unexplained,
      case when t.displaced=0 and t.due>0 and t.paid>=t.due and physical.last_paid is not null
        then physical.last_paid<=t.due_date end punctual
    from targets t left join pending p on p.obligation_id=t.id
    cross join lateral (
      select max(coalesce((v.snapshot->>'paidOn')::date,pay.paid_on)) last_paid
      from private.payment_allocations a join private.payments pay on pay.household_id=a.household_id and pay.id=a.payment_id
        and pay.version=a.payment_version and pay.status='CONFIRMED'
      left join private.bank_reconciliation_versions v on v.household_id=a.household_id and v.payment_id=a.payment_id
        and v.payment_version=a.payment_version
      where a.household_id=p_household and a.obligation_id=t.id
    ) physical

    union all

    select r.expected_cents::numeric,r.adjusted_due_cents::numeric,0,0,0,0,null,null
    from public.recurrence_occurrences_read r where r.household_id=p_household and r.period=p_period and r.obligation_id is null
  )
  select jsonb_build_object('competence',jsonb_build_object(
    'expectedCents',coalesce(sum(k.expected),0)::text,'paidCents',coalesce(sum(k.paid),0)::text,
    'unpaidCents',coalesce(sum(greatest(k.due-k.paid,0)),0)::text,
    'notLocatedCents',coalesce(sum(greatest(k.due,0)) filter(where k.paid=0),0)::text,
    'unknownCount',count(*) filter(where k.expected is null),
    'avoidableCents',coalesce(sum(k.avoidable),0)::text,'discountCents',coalesce(sum(k.discount),0)::text,
    'adjustmentCents',coalesce(sum(k.adjustment),0)::text,'unexplainedCount',count(k.unexplained),
    'unexplainedCents',coalesce(sum(k.unexplained),0)::text),
    'punctuality',jsonb_build_object('onTime',count(*) filter(where k.punctual),'eligible',count(k.punctual)))
  from known k;
$$;

create function private.financial_report_cash(p_household uuid,p_period date) returns jsonb
language sql stable security invoker set search_path='' as $$
  with movements as (
    select t.direction,t.cents::numeric,t.economic_type in('OWN_TRANSFER','COUPLE_SETTLEMENT') internal
    from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
    where t.household_id=p_household and t.period=p_period and a.type in('BANK','CASH')
      and t.status='POSTED' and t.import_undone_at is null and t.cents is not null and t.currency='BRL'
      and private.effective_transaction_id(t.household_id,t.id)=t.id
  ), totals as (
    select coalesce(sum(cents) filter(where direction='IN' and not internal),0) i,
      coalesce(sum(cents) filter(where direction='OUT' and not internal),0) o,
      count(*) filter(where direction='IN' and not internal) i_count,count(*) filter(where direction='OUT' and not internal) o_count,
      coalesce(sum(cents) filter(where direction='IN' and internal),0) ii,coalesce(sum(cents) filter(where direction='OUT' and internal),0) io
    from movements
  )
  select jsonb_build_object('inCents',i::text,'outCents',o::text,'netCents',(i-o)::text,'inCount',i_count,'outCount',o_count,
    'internalInCents',ii::text,'internalOutCents',io::text) from totals;
$$;

-- The live dashboard needs checklist counts, while closing also needs the frozen rows and versioned references.
create function private.period_closure_core(p_household uuid,p_period date,p_include_details boolean) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  until_date date:=(p_period+interval '1 month')::date;
  settlement jsonb:=private.live_monthly_settlement(p_period)->'data';
  income jsonb:=private.income_basis(p_household,p_period,true);
  review_items jsonb; items jsonb; members uuid[];
  open_count bigint; open_cents numeric; errors bigint; bases jsonb;
begin
  select array_agg(m.id order by m.member_order) into members from public.household_members m
  where m.household_id=p_household and m.active;
  errors:=case when p_include_details then private.closure_integrity_errors(p_household,p_period,until_date,members,settlement) else 0 end;
  with obligations as materialized (
    select o.id,o.version,o.due_date,c.kind,
      greatest(due.due_a-due.paid_a,0)::numeric+greatest(due.due_b-due.paid_b,0)::numeric as open_cents,
      due.paid_a::numeric+due.paid_b::numeric paid_cents,'OBLIGATION'::text target
    from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    cross join lateral private.card_bill_adjustment_balance(o.household_id,o.id) due
    where o.household_id=p_household and o.period=p_period and c.kind<>'THIRD_PARTY_ACQUISITION'
  ), bills as materialized (
    select b.id,b.version,b.due_date,s.paid_cents::numeric paid_cents,
      least(greatest(b.total_cents::numeric-s.paid_cents::numeric,0),s.open_cents::numeric+s.reserved_cents::numeric) remaining
    from private.card_bills b join public.card_bill_payment_states_read s on s.household_id=b.household_id and s.bill_id=b.id
    where b.household_id=p_household and b.due_date>=p_period and b.due_date<until_date and b.total_cents is not null
  ), bill_coverage as (
    select b.id,o.id obligation_id,o.open_cents,sum(least(t.capacity::numeric,t.available::numeric+reserve.cents)) represented
    from bills b cross join lateral private.card_bill_payment_targets(p_household,b.id) t
    join obligations o on o.id=t.obligation_id and o.open_cents>0
    cross join lateral (
      select coalesce(sum((u->>'cents')::numeric),0) cents from private.payments p
      join private.card_payment_versions v on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
      cross join lateral jsonb_array_elements(v.snapshot->'targetUses') u
      where p.household_id=p_household and p.card_bill_id=b.id and p.status='PROVISIONAL' and u->>'itemId'=t.item_id::text
    ) reserve
    where t.capacity is not null and t.available is not null
    group by b.id,o.id,o.open_cents
  ), reviewed as (
    select * from obligations

    union all
    select r.id,r.version,r.due_date,'RECURRENCE',r.adjusted_due_cents::numeric,0::numeric,'OCCURRENCE'
    from public.calendar_occurrences_read r where r.household_id=p_household and r.period=p_period and r.obligation_id is null

    union all
    -- The bill contributes only the open cash not already represented by this month's obligations.
    select b.id,b.version,b.due_date,'CARD_BILL',greatest(b.remaining-coverage.cents,0),b.paid_cents,'CARD_BILL'
    from bills b cross join lateral (
      select coalesce(sum(least(o.open_cents,o.represented)),0) cents from bill_coverage o where o.id=b.id
    ) coverage
  )
  select coalesce(jsonb_agg(jsonb_build_array(r.id,r.version,r.kind,r.due_date,r.open_cents::text,r.paid_cents::text,r.target) order by r.id) filter(where p_include_details),'[]'),
    count(*) filter(where r.open_cents>0 or r.open_cents is null),sum(r.open_cents) filter(where r.open_cents>0)
  into items,open_count,open_cents from reviewed r;

  with funding_available as materialized (select private.purchase_funding_unassigned_since(p_household) since_date),
  linked as materialized (
    select 'UNCLASSIFIED' k,t.id,t.version,null::numeric cents
    from private.bank_transactions t where t.household_id=p_household and t.period=p_period
      and (p_include_details or settlement is null or t.direction='IN')
      and t.import_undone_at is null and private.effective_transaction_id(t.household_id,t.id)=t.id
      and (t.economic_type='UNCLASSIFIED' or private.classification_origin_pending(t))

    union all

    select 'FUNDING',o.id,o.version,null::numeric
    from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    cross join funding_available f
    left join lateral (select r.action from private.purchase_funding_reviews r where r.household_id=o.household_id and r.obligation_id=o.id
      order by r.version desc limit 1) last_review on true
    where o.household_id=p_household and o.period=p_period and c.kind in('ONE_OFF','RECURRENCE','CARD_PURCHASE')
      and last_review.action is distinct from 'OWN_FUNDS'
      and not exists(select from private.active_funding_links f where f.household_id=o.household_id and f.obligation_id=o.id)
      and exists(select from private.active_obligations active where active.household_id=o.household_id and active.id=o.id)
      and f.since_date<=private.purchase_funding_basis_date(o,c)

    union all

    select 'DIFFERENCES',o.id,v.version,null::numeric
    from private.active_obligations o cross join lateral (
      select v.status,v.version from private.bank_difference_versions v where v.household_id=o.household_id and v.obligation_id=o.id
      order by v.version desc limit 1) v
    where o.household_id=p_household and o.period=p_period and v.status='UNEXPLAINED'

    union all

    select 'REPORTED',r.id,r.reported_version,null::numeric
    from public.calendar_occurrences_read r where r.household_id=p_household and r.period=p_period
      and r.reported_version is not null and r.reported_payment_id is null

    union all

    select 'PROVISIONAL',p.id,p.version,null::numeric from private.payments p
    where p.household_id=p_household and p.posting_date>=p_period and p.posting_date<until_date and p.status='PROVISIONAL'

    union all

    select 'REIMBURSEMENTS',l.id,l.version,null::numeric from private.transfer_links l
    where l.household_id=p_household and l.kind='COUPLE_SETTLEMENT' and l.state<>'REVERSED'
      and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)>=p_period
      and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)<until_date
      and not exists(select from private.couple_reimbursement_versions v where v.household_id=l.household_id and v.transfer_id=l.id)

    union all

    select 'REIMBURSEMENT_EXCESS',v.transfer_id,v.version,v.excess_cents::numeric from private.couple_reimbursement_versions v
    where v.household_id=p_household and v.version=1 and v.excess_cents>0 and v.posting_date>=p_period and v.posting_date<until_date
      and private.couple_reimbursement_active(v.household_id,v.transfer_id)

    union all

    select 'BANK_EXCESS',p.id,p.version,sum(c.pending_cents)
    from private.payments p join private.bank_reconciliation_versions v
      on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    join private.payment_contributions c on c.household_id=p.household_id and c.payment_id=p.id and c.payment_version=p.version
    where p.household_id=p_household and p.status='CONFIRMED' and p.card_bill_id is null and p.posting_date>=p_period and p.posting_date<until_date
      and v.snapshot->>'accountType' is distinct from 'CASH'
    group by p.id,p.version having sum(c.pending_cents)>0

    union all

    select 'CARD_EXCESS',s.bill_id,b.version,s.pending_cents::numeric
    from public.card_bill_payment_states_read s join private.card_bills b on b.household_id=s.household_id and b.id=s.bill_id
    where s.household_id=p_household and b.due_date>=p_period and b.due_date<until_date and s.pending_cents::numeric>0
  ), counts as (
    select k,count(*) n,sum(cents) total,jsonb_agg(jsonb_build_array(id,version,cents::text)
      ||case when k='UNCLASSIFIED' then jsonb_build_array(private.closure_source_stamp(p_household,id)) else '[]'::jsonb end
      order by id,version) filter(where p_include_details) refs
    from linked group by k
  ), checks as (
    select k,coalesce(c.n,0)+case when k='UNCLASSIFIED' and not p_include_details
      then coalesce((settlement#>>'{pending,unclassified}')::bigint,0) else 0 end as n,c.total,c.refs
    from (values('UNCLASSIFIED'),('FUNDING'),('DIFFERENCES'),('REPORTED'),('PROVISIONAL'),
      ('REIMBURSEMENTS'),('REIMBURSEMENT_EXCESS'),('BANK_EXCESS'),('CARD_EXCESS')) required(k)
    left join counts c using(k)
    union all select 'INCOME',case when income->>'status'='confirmed' then 0 else 1 end,null,null
    union all select 'OPEN_OBLIGATIONS',open_count,open_cents,null
    union all select 'INTEGRITY',errors,null,null
  )
  select jsonb_agg(jsonb_build_object('kind',k,'count',coalesce(n,0),'cents',total::text,
    'required',coalesce(n,0)>0 and k<>'INTEGRITY') order by k),
    jsonb_build_object('obligations',items,'exceptions',coalesce(jsonb_object_agg(k,refs) filter(where refs is not null),'{}'))
  into review_items,items from checks;

  if p_include_details then
    select jsonb_object_agg(b.kind,coalesce(rows.items,'[]')) into bases
    from (values('CONFIRMED'),('FORECAST'),('PROVISIONAL')) b(kind)
    cross join lateral (
      select jsonb_agg(r.detail order by case when b.kind='FORECAST' then r.sort_day end,
        case when b.kind<>'FORECAST' then r.sort_day end desc,r.id) items
      from private.period_settlement_rows(p_household,p_period,members[1],b.kind) r
    ) rows;
  end if;
  return jsonb_build_object('settlement',settlement,'incomeBasis',income,'checks',review_items,'links',items,'bases',bases);
end;$$;

create or replace function private.period_closure_inputs(p_household uuid,p_period date) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  closure jsonb:=private.period_closure_core(p_household,p_period,true);
  expenses jsonb:=private.financial_report_expense_basis(p_household,p_period);
  plan jsonb:=public.read_monthly_plan(p_period,1)->'data';
  categories jsonb; total_pages integer;
begin
  categories:=private.financial_report_category_rows(plan,expenses);
  total_pages:=ceil(coalesce((plan#>>'{categories,total}')::numeric,0)/20)::integer;
  for n in 2..total_pages loop
    categories:=categories||private.financial_report_category_rows(public.read_monthly_plan(p_period,n)->'data',expenses);
  end loop;
  return closure||jsonb_build_object('financialReport',jsonb_build_object(
    'report',private.financial_report_payload(p_household,p_period,closure,plan,expenses),
    'categories',categories,'expenses',expenses));
end;$$;

create function private.financial_report_page(p_items jsonb,p_page integer) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('page',p_page,'pageSize',20,'total',coalesce(jsonb_array_length(p_items),0),
    'rows',coalesce(jsonb_agg(p_items->g.n order by g.n),'[]'))
  from generate_series((p_page-1)*20,least(p_page*20,coalesce(jsonb_array_length(p_items),0))-1) g(n);
$$;

create function public.read_financial_report(p_period date,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; frozen jsonb; body jsonb; categories jsonb; plan jsonb; expenses jsonb; basis text:='LIVE';
begin
  actor:=private.duplicate_actor();
  if not private.valid_closure_month(p_period) or p_page is null or p_page not between 1 and 100000 then
    return private.sync_error('VALIDATION_ERROR','Informe a competência e a página do relatório.');end if;

  if exists(select from public.period_closures c where c.household_id=actor.household_id and c.period=p_period and c.reopened_at is null) then
    frozen:=private.closed_period_basis(actor.household_id,p_period)->'financialReport';
    basis:=case when frozen is null then 'LEGACY' else 'CLOSED' end;
    body:=frozen->'report';
    categories:=private.financial_report_page(frozen->'categories',p_page);
  else
    plan:=public.read_monthly_plan(p_period,p_page)->'data';
    expenses:=private.financial_report_expense_totals(actor.household_id,p_period);
    body:=private.financial_report_payload(actor.household_id,p_period,private.period_closure_core(actor.household_id,p_period,false),plan,expenses);
    categories:=jsonb_build_object('page',p_page,'pageSize',20,'total',plan#>'{categories,total}',
      'rows',private.financial_report_category_rows(plan,expenses));
  end if;

  return jsonb_build_object('ok',true,'data',jsonb_build_object('period',p_period,'basis',basis,'report',body,'categories',categories),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Relatório indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.list_financial_report_category(p_period date,p_category text,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members; frozen jsonb; category_id uuid; category_name text; category_key text;
  page_data jsonb; basis text:='LIVE';
begin
  actor:=private.duplicate_actor();
  if not private.valid_closure_month(p_period) or p_page is null or p_page not between 1 and 100000 or p_category is null
    or (p_category<>'UNCATEGORIZED' and p_category!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    return private.sync_error('VALIDATION_ERROR','Informe uma competência, categoria e página válidas.');end if;
  category_id:=case when p_category<>'UNCATEGORIZED' then p_category::uuid end;
  category_key:=coalesce(category_id::text,'UNCATEGORIZED');
  if exists(select from public.period_closures c where c.household_id=actor.household_id and c.period=p_period and c.reopened_at is null) then
    frozen:=private.closed_period_basis(actor.household_id,p_period)->'financialReport';
    basis:=case when frozen is null then 'LEGACY' else 'CLOSED' end;
    page_data:=private.financial_report_page(frozen#>array['expenses','groups',category_key,'items'],p_page);
    if category_id is not null and basis='CLOSED' then
      select r->>'name' into category_name from jsonb_array_elements(frozen->'categories') r where r->>'id'=category_key;
    end if;
  else
    with eligible as materialized (
      select e.* from private.financial_report_expenses(actor.household_id,p_period,category_id,true) e
    ), page as (
      select e.* from eligible e order by e.expense_date desc,e.id,e.kind limit 20 offset (p_page-1)*20
    )
    select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from eligible),
      'rows',coalesce(jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'description',e.description,'date',e.expense_date,
        'cents',e.cents::text)||case when e.bill_id is not null then jsonb_build_object('billId',e.bill_id) else '{}'::jsonb end
        order by e.expense_date desc,e.id,e.kind),'[]')) into page_data from page e;
  end if;
  if category_id is null then
    category_name:='Sem categoria';
  elsif basis<>'CLOSED' then
    select c.name into category_name from private.categories c where c.household_id=actor.household_id and c.id=category_id;
  end if;
  if category_name is null then raise exception 'Categoria indisponível.' using errcode='42501';end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('period',p_period,'basis',basis,'id',category_id,'name',category_name)
    ||page_data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Categoria indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

revoke all on function private.financial_report_expenses(uuid,date,uuid,boolean),private.financial_report_obligation_metrics(uuid,date),
  private.financial_report_cash(uuid,date),private.financial_report_schedule(uuid,date),private.financial_report_expense_basis(uuid,date),
  private.financial_report_expense_totals(uuid,date),private.financial_report_category_rows(jsonb,jsonb),
  private.financial_report_payload(uuid,date,jsonb,jsonb,jsonb),
  private.financial_report_page(jsonb,integer),private.period_closure_core(uuid,date,boolean),private.period_closure_inputs(uuid,date),
  public.read_financial_report(date,integer),public.list_financial_report_category(date,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.read_financial_report(date,integer),
  public.list_financial_report_category(date,text,integer) to authenticated;
