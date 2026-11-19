-- Reunir as exceções evita consultar a identidade de cada movimento saudável para compor o relatório.
create function private.period_transaction_review_ids(p_household uuid,p_period date) returns table(id uuid)
language sql stable security invoker set search_path='' as $$
  with complex as (
    select m.canonical_id as id from private.transaction_duplicate_merges m where m.household_id=p_household and m.state='ACTIVE'
    union
    select m.shadow_id from private.transaction_duplicate_merges m where m.household_id=p_household and m.state='ACTIVE'
    union
    select d.first_transaction_id from private.duplicate_candidates d where d.household_id=p_household and d.state<>'DISTINCT'
    union
    select d.second_transaction_id from private.duplicate_candidates d where d.household_id=p_household and d.state<>'DISTINCT'
  ), source_revision as (
    select r.transaction_id as id from private.external_transaction_refs r
      where r.household_id=p_household and (r.source_missing_at is not null or r.pending_revision is not null)
    union all
    select r.transaction_id from private.import_rows r where r.household_id=p_household and r.pending_revision is not null
  )
  select t.id from private.bank_transactions t where t.household_id=p_household and t.period=p_period
    and (t.import_undone_at is not null or t.cents is null or t.cents<=0)
  union
  select t.id from source_revision r join private.bank_transactions t on t.household_id=p_household and t.id=r.id and t.period=p_period
  union
  select t.id from complex c join private.bank_transactions t on t.household_id=p_household and t.id=c.id and t.period=p_period
    where private.classification_origin_pending(t);
$$;
revoke all on function private.period_transaction_review_ids(uuid,date) from public,anon,authenticated,service_role;

create or replace function private.financial_report_expenses(p_household uuid,p_period date,p_category uuid default null,p_filter_category boolean default false)
returns table(id uuid,kind text,description text,expense_date date,category_id uuid,cents numeric,bill_id uuid)
language sql stable security invoker set search_path='' as $$
  with review as materialized (select id from private.period_transaction_review_ids(p_household,p_period))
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
    and not exists(select from private.transaction_duplicate_merges m where m.household_id=p_household and m.shadow_id=t.id and m.state='ACTIVE')
    and t.id not in(select id from review)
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

create or replace function private.financial_report_cash(p_household uuid,p_period date) returns jsonb
language sql stable security invoker set search_path='' as $$
  with movements as (
    select t.direction,t.cents::numeric,t.economic_type in('OWN_TRANSFER','COUPLE_SETTLEMENT') internal
    from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
    where t.household_id=p_household and t.period=p_period and a.type in('BANK','CASH')
      and t.status='POSTED' and t.import_undone_at is null and t.cents is not null and t.currency='BRL'
      and not exists(select from private.transaction_duplicate_merges m where m.household_id=p_household and m.shadow_id=t.id and m.state='ACTIVE')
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
    select o.id,o.period,o.due_date,(o.total_cents-d.total)::numeric as total,commitment.kind
    from private.active_obligations o join private.commitments commitment
      on commitment.household_id=o.household_id and commitment.id=o.commitment_id
    cross join lateral private.debt_agreement_offset(o.household_id,o.id) d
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
    select item.obligation_id,item.category_id,item.cents::numeric as cents,case when o.kind in('CASH_LOAN','THIRD_PARTY_CARD') then 'FINANCING' else c.kind end as kind,
      item.kind='FEE' as is_charge
    from obligations o join private.obligation_components item on item.household_id=actor.household_id and item.obligation_id=o.id
    left join private.categories c on c.household_id=item.household_id and c.id=item.category_id
  ), obligation_due as (
    select o.id,o.due_date,o.total,
      greatest(o.total-coalesce(p.cents,0)-coalesce(refunds.cents,0),0) as outstanding,
      coalesce(c.owned,0) as owned,coalesce(c.in_month,0) as owned_in_month,coalesce(c.uncertain,false) as uncertain,
      case when o.kind in('CASH_LOAN','THIRD_PARTY_CARD') then o.total else f.cents end as financing
    from obligations o left join applied p on p.obligation_id=o.id left join coverage c on c.obligation_id=o.id
    cross join lateral (select sum(r.cents) as cents from private.card_bill_refund_parts r
      where r.household_id=actor.household_id and r.obligation_id=o.id) refunds
    cross join lateral (select coalesce(sum(item.cents) filter(where item.kind='FINANCING'),0) as cents
      from components item where item.obligation_id=o.id) f
    where o.kind<>'THIRD_PARTY_ACQUISITION'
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
      and (o.kind not in('CASH_LOAN','THIRD_PARTY_CARD') or item.is_charge)
    union all
    select r.category_id,r.expected,case when r.expected is null then r.estimate end,coalesce(r.expected,r.estimate) is null
    from recurring r where r.period=p_period
    union all
    select t.category_id,
      case when review.id is null and t.status='POSTED' then t.cents::numeric end,
      case when review.id is null and t.status='PENDING' then t.cents::numeric end,
      review.id is not null or t.cents is null
    from private.bank_transactions t
    left join private.period_transaction_review_ids(actor.household_id,p_period) review on review.id=t.id
    where t.household_id=actor.household_id and t.period=p_period and t.direction='OUT'
      and t.economic_type in('EXPENSE','FEE') and t.import_undone_at is null
      and not exists(select from private.transaction_duplicate_merges m where m.household_id=actor.household_id and m.shadow_id=t.id and m.state='ACTIVE')
      and not exists(select from private.active_transaction_obligation_links l where l.household_id=t.household_id and l.transaction_id=t.id)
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

create or replace function private.live_monthly_settlement(p_period date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  until_date date;
  previous record;
  confirmed record;
  forecast record;
  provisional record;
  external_open numeric;
  pending jsonb;
  data jsonb;
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01' or extract(day from p_period)<>1 then
    return private.sync_error('VALIDATION_ERROR','Informe o primeiro dia da competência.');end if;
  until_date:=(p_period+interval '1 month')::date;
  select * into strict previous from private.settlement_credit_at(actor.household_id,p_period);
  if cardinality(previous.members) is distinct from 2 then
    return private.sync_error('VALIDATION_ERROR','Integrantes indisponíveis.');end if;

  select coalesce(sum(e.paid_a),0) paid_a,coalesce(sum(e.paid_b),0) paid_b,
    coalesce(sum(e.contribution_a),0) contribution_a,coalesce(sum(e.contribution_b),0) contribution_b,
    coalesce(sum(e.responsibility_a),0) responsibility_a,coalesce(sum(e.responsibility_b),0) responsibility_b,
    coalesce(sum(e.credit_a) filter(where e.kind in('PAYMENT_APPLY','PAYMENT_REVERSE')),0) advance_a,
    coalesce(sum(e.credit_b) filter(where e.kind in('PAYMENT_APPLY','PAYMENT_REVERSE')),0) advance_b,
    coalesce(sum(e.credit_a) filter(where e.kind in('OPENING_APPLY','OPENING_REVERSE')),0) opening_a,
    coalesce(sum(e.credit_b) filter(where e.kind in('OPENING_APPLY','OPENING_REVERSE')),0) opening_b,
    coalesce(sum(e.credit_a) filter(where e.kind in('REIMBURSEMENT_APPLY','REIMBURSEMENT_REVERSE')),0) reimbursed_a,
    coalesce(sum(e.credit_b) filter(where e.kind in('REIMBURSEMENT_APPLY','REIMBURSEMENT_REVERSE')),0) reimbursed_b,
    coalesce(sum(e.credit_a),0) credit_a,coalesce(sum(e.credit_b),0) credit_b
  into confirmed from private.monthly_settlement_events(actor.household_id,previous.members[1],p_period,until_date) e;

  select coalesce(sum(f.share_a) filter(where f.status='APPROVED'),0) approved_a,
    coalesce(sum(f.share_b) filter(where f.status='APPROVED'),0) approved_b,
    coalesce(sum(f.share_a) filter(where f.status='PROJECTED'),0) projected_a,
    coalesce(sum(f.share_b) filter(where f.status='PROJECTED'),0) projected_b,
    count(*) filter(where f.status='UNKNOWN') as unknown_count
  into forecast from private.monthly_settlement_forecast(actor.household_id,p_period) f;

  select coalesce(sum(p.credit_a),0) credit_a,coalesce(sum(p.credit_b),0) credit_b,count(*) total
  into provisional from private.monthly_settlement_provisional(actor.household_id,p_period,until_date) p;

  select coalesce(sum(d.cents),0) into external_open from (
    select l.open_cents::numeric as cents from public.cash_loans_read l where l.household_id=actor.household_id
    union all
    select c.open_cents::numeric from public.third_party_cards_read c where c.household_id=actor.household_id
  ) d;
  select jsonb_build_object(
    'unclassified',(select count(*) from private.bank_transactions t
      where t.household_id=actor.household_id and t.period=p_period and t.direction='OUT' and t.import_undone_at is null
        and not exists(select from private.transaction_duplicate_merges m
          where m.household_id=actor.household_id and m.shadow_id=t.id and m.state='ACTIVE')
        and (t.economic_type='UNCLASSIFIED' or t.id in(select id from private.period_transaction_review_ids(actor.household_id,p_period)))),
    'funding',coalesce((public.list_purchase_funding_pending(p_period,1)#>>'{data,total}')::bigint,0),
    'differences',(select count(*) from private.active_obligations o cross join lateral (
      select v.status from private.bank_difference_versions v where v.household_id=o.household_id and v.obligation_id=o.id
      order by v.version desc limit 1
    ) latest where o.household_id=actor.household_id and o.period=p_period and latest.status='UNEXPLAINED'),
    'reported',(select count(*) from public.calendar_occurrences_read r
      where r.household_id=actor.household_id and r.period=p_period and r.reported_version is not null and r.reported_payment_id is null),
    'reimbursements',(select count(*) from private.transfer_links l
      where l.household_id=actor.household_id and l.kind='COUPLE_SETTLEMENT' and l.state<>'REVERSED'
        and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)>=p_period
        and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)<until_date
        and not exists(select from private.couple_reimbursement_versions v where v.household_id=l.household_id and v.transfer_id=l.id)),
    'reimbursementCents',(select coalesce(sum(v.excess_cents),0)::text from private.couple_reimbursement_versions v
      where v.household_id=actor.household_id and v.version=1 and v.posting_date>=p_period and v.posting_date<until_date
        and private.couple_reimbursement_active(v.household_id,v.transfer_id)),
    'bankCents',(select coalesce(sum(c.pending_cents),0)::text
      from private.payments p join private.bank_reconciliation_versions v
        on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
      join private.payment_contributions c
        on c.household_id=p.household_id and c.payment_id=p.id and c.payment_version=p.version
      where p.household_id=actor.household_id and p.status='CONFIRMED' and p.card_bill_id is null
        and p.posting_date>=p_period and p.posting_date<until_date and v.snapshot->>'accountType' is distinct from 'CASH'),
    'cardCents',(select coalesce(sum(s.pending_cents::numeric),0)::text
      from public.card_bill_payment_states_read s join private.card_bills b on b.household_id=s.household_id and b.id=s.bill_id
      where s.household_id=actor.household_id and b.due_date>=p_period and b.due_date<until_date)
  ) into pending;

  data:=jsonb_build_object('period',p_period,'members',to_jsonb(previous.members),
    'previousCredit',jsonb_build_array(previous.credit_a::text,previous.credit_b::text),
    'confirmed',jsonb_build_object(
      'paid',jsonb_build_array(confirmed.paid_a::text,confirmed.paid_b::text),
      'contributions',jsonb_build_array(confirmed.contribution_a::text,confirmed.contribution_b::text),
      'responsibility',jsonb_build_array(confirmed.responsibility_a::text,confirmed.responsibility_b::text),
      'advance',jsonb_build_array(confirmed.advance_a::text,confirmed.advance_b::text),
      'opening',jsonb_build_array(confirmed.opening_a::text,confirmed.opening_b::text),
      'reimbursed',jsonb_build_array(confirmed.reimbursed_a::text,confirmed.reimbursed_b::text),
      'periodCredit',jsonb_build_array(confirmed.credit_a::text,confirmed.credit_b::text),
      'endingCredit',jsonb_build_array((previous.credit_a+confirmed.credit_a)::text,(previous.credit_b+confirmed.credit_b)::text)),
    'forecast',jsonb_build_object(
      'approvedDue',jsonb_build_array(forecast.approved_a::text,forecast.approved_b::text),
      'projectedDue',jsonb_build_array(forecast.projected_a::text,forecast.projected_b::text),
      'externalOpenCents',external_open::text,'unknownCount',forecast.unknown_count),
    'provisional',jsonb_build_object('credits',jsonb_build_array(provisional.credit_a::text,provisional.credit_b::text),'count',provisional.total),
    'pending',pending);
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Acerto indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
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
    select t.id,t.account_id,t.civil_date,t.source,t.cents,t.economic_type,a.type as account_type,a.name as account_name
    from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
      and (a.type='BANK' or (p_mode='EXPANDED' and target?'targetKind' and a.type='CASH' and t.source='MANUAL'))
    where t.household_id=actor.household_id and t.direction='OUT' and t.currency='BRL' and t.cents>0 and t.import_undone_at is null
      and (t.economic_type in('UNCLASSIFIED','EXPENSE','FEE') or (target?'targetKind' and t.economic_type='LOAN_REPAYMENT'))
      and (p_mode='EXPANDED' or t.status='POSTED' or t.source='MANUAL')
      and (first_day is null or (t.period>=date_trunc('month',first_day::timestamp)::date and t.civil_date>=first_day))
      and (last_day is null or (t.period<=date_trunc('month',last_day::timestamp)::date and t.civil_date<=last_day))
      and (p_account_id is null or t.account_id=p_account_id)
      and (search_term is null or position(search_term in private.normalized_rule_description(t.original_description))>0)
  ), related as (
    select m.canonical_id id from private.transaction_duplicate_merges m where m.household_id=actor.household_id and m.state='ACTIVE'
    union all
    select m.shadow_id from private.transaction_duplicate_merges m where m.household_id=actor.household_id and m.state='ACTIVE'
    union all
    select d.first_transaction_id from private.duplicate_candidates d where d.household_id=actor.household_id and d.state='OPEN'
    union all
    select d.second_transaction_id from private.duplicate_candidates d where d.household_id=actor.household_id and d.state='OPEN'
    union all
    select p.transaction_id from private.payments p where p.household_id=actor.household_id
  ), complex as materialized (
    select s.* from scope s
    where s.account_type<>'BANK' or s.economic_type='LOAN_REPAYMENT' or s.id in(select r.id from related r)
  ), available as materialized (
    -- Origens unitárias sem histórico de pagamentos permitem validar vínculos em conjunto.
    select s.id,s.account_id,s.civil_date,s.account_name,s.cents
    from scope s
    where not exists(select from complex c where c.id=s.id)
      and not exists(select from private.external_transaction_refs r where r.household_id=actor.household_id
        and r.transaction_id=s.id and (r.source_missing_at is not null or r.pending_revision is not null))
      and not exists(select from private.import_rows r where r.household_id=actor.household_id
        and r.transaction_id=s.id and r.pending_revision is not null)
      and ((s.source='PLUGGY' and exists(select from private.external_transaction_refs r join private.external_account_refs a
          on a.household_id=r.household_id and a.id=r.account_ref_id and a.account_id=s.account_id
        where r.household_id=actor.household_id and r.transaction_id=s.id
          and r.source_missing_at is null and r.pending_revision is null))
        or (s.source in('CSV','OFX') and exists(select from private.import_rows r join private.import_batches b
          on b.household_id=r.household_id and b.id=r.batch_id and b.account_id=s.account_id and b.state='COMPLETE'
        where r.household_id=actor.household_id and r.transaction_id=s.id and r.pending_revision is null)))
      and not exists(select from private.transfer_links l where l.household_id=actor.household_id and l.state<>'REVERSED'
        and (l.outgoing_transaction_id=s.id or l.incoming_transaction_id=s.id))
      and not exists(select from private.transaction_obligation_links l join private.active_obligations o
        on o.household_id=l.household_id and o.id=l.obligation_id
        where l.household_id=actor.household_id and l.transaction_id=s.id and l.obligation_id<>p_obligation_id)

    union all

    select c.id,c.account_id,c.civil_date,c.account_name,q.cents
    from complex c join private.bank_transactions t on t.household_id=actor.household_id and t.id=c.id
    cross join lateral (select private.payment_match_available(t,p_obligation_id) as cents offset 0) q
    where q.cents is not null
  ), possible_initial as materialized (
    select a.* from available a where p_mode='INITIAL'
      -- Mesmo se toda evidência aprovada coincidir, candidatos abaixo deste limite não são exibidos.
      and (private.payment_candidate_score(due,(target->>'openCents')::bigint,a.civil_date,a.cents,
        terms?'REFERENCE',terms?'BENEFICIARY',terms?'ALIAS',a.account_id=(target->>'expectedAccountId')::uuid)->>'score')::integer>=30
  ), initial_scored as materialized (
    select a.id,private.payment_match_candidate(t,a.account_name,a.cents,target,terms) as candidate
    from possible_initial a join private.bank_transactions t on t.household_id=actor.household_id and t.id=a.id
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
    select private.payment_match_candidate(t,e.account_name,e.cents,target,terms),
      row_number() over(order by e.civil_date desc,e.id)
    from expanded_page e join private.bank_transactions t on t.household_id=actor.household_id and t.id=e.id
  )
  select jsonb_build_object('obligation',target,'mode',p_mode,'page',p_page,'pageSize',case when p_mode='INITIAL' then 5 else 20 end,
    'total',case when p_mode='INITIAL' then count(*) else (select count(*) from available) end,
    'rows',coalesce(jsonb_agg(p.candidate order by p.position),'[]')) into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Obrigação ou conta indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create or replace function private.backup_schema_version() returns text
language sql immutable set search_path='' as $$
  select '202611190053'::text;
$$;

-- As duas chaves pesquisáveis permitem ler uma identidade sem varrer todo o histórico da família.
create or replace view public.review_transactions_history_read with(security_invoker=true) as
 select t.id,t.household_id,t.account_id,t.source,t.source_date_raw,t.date_semantic,t.civil_date,t.period,t.original_description as description,
 t.cents::text as cents,t.direction,t.currency,t.economic_type,t.status,t.category_id,t.payer_id,t.operational_member_id,t.reported_by,t.confirmed_by,t.confirmed_at,
 t.version,t.created_at,t.updated_at,t.import_undone_at,t.original_cents::text as original_cents,t.original_currency,
 to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as source_instant,
 t.review_state,t.reviewed_by,t.reviewed_at,a.name as account_name,a.type as account_type,a.ownership,a.owner_id,
 private.classification_origin_pending(t.movement) as needs_review,links.total>0 as has_obligation,case when links.total=1 then links.id end as obligation_id,
 case when links.total=1 then links.version end as obligation_version,coalesce(responsibility.value,'UNASSIGNED') as responsibility,
 private.effective_counterparty(t.household_id,t.id) is not null as has_counterparty,
 t.canonical_id,t.merge_id,t.merge_version
 from (
   select src.*,src as movement,src.id as canonical_id,null::uuid as merge_id,null::integer as merge_version
   from private.bank_transactions src
   where not exists(select from private.transaction_duplicate_merges m
     where m.household_id=src.household_id and m.shadow_id=src.id and m.state='ACTIVE' offset 0)
   union all
   select src.*,src,m.canonical_id,m.id,m.version
   from private.transaction_duplicate_merges m
   join private.bank_transactions src on src.household_id=m.household_id and src.id=m.shadow_id
   where m.state='ACTIVE'
 ) t join private.accounts a on a.id=t.account_id
 left join lateral(select count(*) as total,min(l.obligation_id::text)::uuid as id,min(o.version) as version from private.active_transaction_obligation_links l
   join private.obligations o on o.id=l.obligation_id and o.household_id=t.household_id where l.household_id=t.household_id and l.transaction_id=t.id) links on true
 left join lateral(select case when count(distinct mode)>1 then 'MIXED' else min(mode) end as value from(
  select case when c.snapshot->'snapshot'->'weights'->>1='0' then 'PERSONAL_A' when c.snapshot->'snapshot'->'weights'->>0='0' then 'PERSONAL_B' else 'SHARED' end as mode
  from private.active_transaction_obligation_links l join private.obligation_components c on c.household_id=t.household_id and c.obligation_id=l.obligation_id
  where l.household_id=t.household_id and l.transaction_id=t.id and c.kind<>'DISCOUNT') policies) responsibility on true;


create or replace view public.review_transactions_read with(security_invoker=true) as
  select * from public.review_transactions_history_read where merge_id is null;

-- A página de fatura só consulta o histórico de itens com movimento vinculado.
create or replace view public.card_bill_items_read with(security_invoker=true) as
select i.id,i.household_id,i.bill_id,i.kind,i.transaction_id,
  case when i.transaction_id is not null then private.effective_transaction_id(i.household_id,i.transaction_id) end as canonical_id,
  i.description,i.cents::text as cents,i.original_cents::text as original_cents,i.original_currency,i.imported_charge_id,
  i.approved_basis,current.basis as current_basis,
  current.basis is distinct from i.approved_basis or coalesce((current.basis->>'needsReview')::boolean,false) or coalesce(review.needs_review,false) as needs_review,
  coalesce(r.responsibility,
    case when o.snapshot#>>'{shares,0}'='0' then 'PERSONAL_B' when o.snapshot#>>'{shares,1}'='0' then 'PERSONAL_A'
      when o.id is not null then 'SHARED' else 'UNASSIGNED' end) as responsibility,
  coalesce(o.id,r.obligation_id) as obligation_id,coalesce(o.version,r.obligation_version) as obligation_version,i.created_at,i.removed_at
from private.card_bill_items i join private.card_bills b on b.household_id=i.household_id and b.id=i.bill_id
left join lateral(
  select h.responsibility,h.obligation_id,h.obligation_version
  from public.review_transactions_history_read h
  where i.transaction_id is not null and h.household_id=i.household_id and h.id=i.transaction_id offset 0
) r on true
left join lateral(
  select a.id,a.household_id,a.obligation_id from private.card_bill_adjustments a
  where a.household_id=i.household_id and a.item_id=i.id offset 0
) a on true
left join private.active_obligations o on o.household_id=a.household_id and o.id=a.obligation_id
left join lateral(
  select r.needs_review from public.card_bill_adjustments_read r
  where a.id is not null and r.household_id=a.household_id and r.id=a.id offset 0
) review on true
cross join lateral(select case when i.kind='TRANSACTION' then private.card_bill_transaction_basis(i.household_id,i.transaction_id)
  when i.imported_charge_id is not null then private.card_bill_charge_basis(i.household_id,b.imported_bill_id,i.imported_charge_id)
  else i.approved_basis end as basis offset 0) current;
