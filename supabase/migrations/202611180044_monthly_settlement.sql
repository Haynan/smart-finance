create function private.settlement_credit_at(p_household uuid,p_before date default null)
returns table(members uuid[],credit_a numeric,credit_b numeric)
language sql stable security invoker rows 1 set search_path='' as $$
  with people as (
    select array_agg(m.id order by m.member_order) ids
    from public.household_members m where m.household_id=p_household and m.active
  )
  select people.ids,a.cents,b.cents from people
  cross join lateral (
    select coalesce(sum(s.cents),0) cents from private.settlement_postings s
    where s.household_id=p_household and s.member_id=people.ids[1] and (p_before is null or s.posting_date<p_before)
  ) a
  cross join lateral (
    select coalesce(sum(s.cents),0) cents from private.settlement_postings s
    where s.household_id=p_household and s.member_id=people.ids[2] and (p_before is null or s.posting_date<p_before)
  ) b;
$$;

create function private.monthly_settlement_events(p_household uuid,p_member_a uuid,p_from date,p_until date)
returns table(id uuid,kind text,description text,posting_date date,paid_on date,reference_id uuid,version integer,reverses_id uuid,
  credit_a bigint,credit_b bigint,paid_a numeric,paid_b numeric,contribution_a numeric,contribution_b numeric,
  responsibility_a numeric,responsibility_b numeric)
language sql stable security invoker set search_path='' as $$
  with events as materialized (
    select s.*,case when s.kind='REVERSE' then -1 else 1 end as direction,
      coalesce(original.payment_version,s.payment_version) as source_version
    from private.settlement_postings s
    left join private.settlement_postings original on original.household_id=s.household_id and original.id=s.reverses
    where s.household_id=p_household and s.member_id=p_member_a and s.posting_date>=p_from and s.posting_date<p_until
  )
  select e.id,case when e.opening_id is not null then 'OPENING_'||e.kind else 'PAYMENT_'||e.kind end,
    case when e.opening_id is not null then 'Saldo inicial'
      when p.card_bill_id is not null then coalesce('Fatura · '||a.name,'Pagamento de fatura')
      else coalesce(nullif(btrim(t.original_description),''),'Pagamento registrado') end,
    e.posting_date,coalesce((bank.snapshot->>'paidOn')::date,p.paid_on),coalesce(e.opening_id,e.payment_id),
    coalesce(e.opening_version,e.payment_version),e.reverses,e.cents,coalesce(other.cents,0),
    e.direction*coalesce(ca.cents-ca.pending_cents,0),e.direction*coalesce(cb.cents-cb.pending_cents,0),
    e.direction*(coalesce(ca.cents-ca.pending_cents,0)-coalesce((f.basis#>>'{contributions,0}')::bigint,0)),
    e.direction*(coalesce(cb.cents-cb.pending_cents,0)-coalesce((f.basis#>>'{contributions,1}')::bigint,0)),
    e.direction*(allocation.a-coalesce((f.basis#>>'{responsibility,0}')::bigint,0)),
    e.direction*(allocation.b-coalesce((f.basis#>>'{responsibility,1}')::bigint,0))
  from events e
  left join private.payments p on p.household_id=e.household_id and p.id=e.payment_id
  left join private.opening_balances opening on opening.household_id=e.household_id and opening.id=e.opening_id
  left join lateral (
    select s.cents from private.settlement_postings s where s.household_id=e.household_id and s.member_id=coalesce(p.member_b,opening.member_b)
      and s.payment_id=e.payment_id and s.payment_version=e.payment_version
    union all
    select s.cents from private.settlement_postings s where s.household_id=e.household_id and s.member_id=opening.member_b
      and s.opening_id=e.opening_id and s.opening_version=e.opening_version
  ) other on true
  left join private.bank_transactions t on t.household_id=p.household_id and t.id=p.transaction_id
  left join private.card_bills bill on bill.household_id=p.household_id and bill.id=p.card_bill_id
  left join private.accounts a on a.household_id=bill.household_id and a.id=bill.account_id
  left join private.bank_reconciliation_versions bank on bank.household_id=p.household_id and bank.payment_id=p.id
    and bank.payment_version=e.source_version
  left join private.payment_funding f on f.household_id=p.household_id and f.payment_id=p.id and f.payment_version=e.source_version
  left join private.payment_contributions ca on ca.household_id=p.household_id and ca.payment_id=p.id and ca.payment_version=e.source_version and ca.member_id=p.member_a
  left join private.payment_contributions cb on cb.household_id=p.household_id and cb.payment_id=p.id and cb.payment_version=e.source_version and cb.member_id=p.member_b
  cross join lateral (
    select coalesce(sum(x.financed_a_cents),0) a,coalesce(sum(x.financed_b_cents),0) b
    from private.payment_allocations x where x.household_id=p.household_id and x.payment_id=p.id and x.payment_version=e.source_version
  ) allocation;
$$;

create function private.monthly_settlement_confirmed_lines(p_household uuid,p_member_a uuid,p_from date,p_until date)
returns table(id uuid,posting_date date,detail jsonb)
language sql stable security invoker set search_path='' as $$
  select e.id,e.posting_date,jsonb_build_object(
    'id',e.id,'kind',e.kind,'description',e.description,'postingDate',e.posting_date,'paidOn',e.paid_on,
    'referenceId',e.reference_id,'version',e.version,'reversesId',e.reverses_id,
    'credits',jsonb_build_array(e.credit_a::text,e.credit_b::text),'paid',jsonb_build_array(e.paid_a::text,e.paid_b::text),
    'contributions',jsonb_build_array(e.contribution_a::text,e.contribution_b::text),
    'responsibility',jsonb_build_array(e.responsibility_a::text,e.responsibility_b::text))
  from private.monthly_settlement_events(p_household,p_member_a,p_from,p_until) e;
$$;

create function private.monthly_settlement_forecast(p_household uuid,p_period date)
returns table(id uuid,commitment_id uuid,kind text,description text,period date,due_date date,status text,due_cents numeric,share_a numeric,share_b numeric,occurrence_id uuid)
language sql stable security invoker set search_path='' as $$
  select o.id,c.id,c.kind,c.description,o.period,o.due_date,
    case when o.snapshot#>>'{incomeBasis,status}'='projection' then 'PROJECTED' else 'APPROVED' end,
    own.a+own.b,own.a,own.b,null::uuid
  from private.active_obligations o
  join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  cross join lateral private.card_bill_adjustment_balance(o.household_id,o.id) due
  cross join lateral private.purchase_funding_totals(o.household_id,o.id) funded
  cross join lateral private.purchase_funding_consumed(o.household_id,o.id) consumed
  cross join lateral (
    select greatest(0,due.due_a-due.paid_a-greatest(funded.share_a-consumed.a,0)) a,
      greatest(0,due.due_b-due.paid_b-greatest(funded.share_b-consumed.b,0)) b
  ) own
  where o.household_id=p_household and o.period=p_period
    and c.kind in('ONE_OFF','RECURRENCE','CARD_PURCHASE','CASH_LOAN','THIRD_PARTY_CARD') and own.a+own.b>0

  union all

  select o.id,o.recurrence_id,'RECURRENCE',o.description,o.period,o.due_date,
    case when c.a is not null and c.b is not null then 'PROJECTED' else 'UNKNOWN' end,
    coalesce(c.a+c.b,o.adjusted_due_cents::numeric),c.a,c.b,o.id
  from public.recurrence_occurrences_read o
  cross join lateral (
    select case when o.responsibility_status='PROJECTED' then (o.approval#>>'{shares,0}')::numeric end a,
      case when o.responsibility_status='PROJECTED' then (o.approval#>>'{shares,1}')::numeric end b
  ) c
  where o.household_id=p_household and o.period=p_period and o.obligation_id is null;
$$;

create function private.monthly_settlement_provisional(p_household uuid,p_from date,p_until date)
returns table(id uuid,version integer,description text,posting_date date,paid_on date,pending_contributions jsonb,credit_a bigint,credit_b bigint)
language sql stable security invoker set search_path='' as $$
  -- A projeção da família usa todas as reservas antes do recorte pela competência.
  with projection as materialized (select * from private.provisional_payment_credits() c where c.household_id=p_household)
  select p.id,p.version,
    case when p.card_bill_id is not null then coalesce('Fatura · '||a.name,'Pagamento de fatura')
      else coalesce(nullif(btrim(t.original_description),''),'Pagamento informado') end,
    p.posting_date,p.paid_on,coalesce(projected.pending_contributions,jsonb_build_array(ca.cents::text,cb.cents::text)),
    coalesce(projected.credit_a,0),coalesce(projected.credit_b,0)
  from private.payments p
  left join projection projected on projected.payment_id=p.id and projected.payment_version=p.version
  left join private.bank_transactions t on t.household_id=p.household_id and t.id=p.transaction_id
  left join private.card_bills bill on bill.household_id=p.household_id and bill.id=p.card_bill_id
  left join private.accounts a on a.household_id=bill.household_id and a.id=bill.account_id
  join private.payment_contributions ca on ca.household_id=p.household_id and ca.payment_id=p.id and ca.payment_version=p.version and ca.member_id=p.member_a
  join private.payment_contributions cb on cb.household_id=p.household_id and cb.payment_id=p.id and cb.payment_version=p.version and cb.member_id=p.member_b
  where p.household_id=p_household and p.status='PROVISIONAL' and p.posting_date>=p_from and p.posting_date<p_until;
$$;

create function public.read_monthly_settlement(p_period date) returns jsonb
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
    'unclassified',(select count(*) from public.review_transactions_read t
      where t.household_id=actor.household_id and t.period=p_period and t.direction='OUT'
        and t.import_undone_at is null and (t.economic_type='UNCLASSIFIED' or t.needs_review)),
    'funding',coalesce((public.list_purchase_funding_pending(p_period,1)#>>'{data,total}')::bigint,0),
    'differences',(select count(*) from private.active_obligations o cross join lateral (
      select v.status from private.bank_difference_versions v where v.household_id=o.household_id and v.obligation_id=o.id
      order by v.version desc limit 1
    ) latest where o.household_id=actor.household_id and o.period=p_period and latest.status='UNEXPLAINED'),
    'reported',(select count(*) from public.calendar_occurrences_read r
      where r.household_id=actor.household_id and r.period=p_period and r.reported_version is not null and r.reported_payment_id is null),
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
      'reimbursed',jsonb_build_array('0','0'),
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

create function public.list_monthly_settlement_lines(p_period date,p_block text,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; until_date date; members uuid[]; data jsonb;
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01' or extract(day from p_period)<>1
    or p_block is null or p_block not in('CONFIRMED','FORECAST','PROVISIONAL') or p_page is null or p_page not between 1 and 100000 then
    return private.sync_error('VALIDATION_ERROR','Informe a competência, o bloco e a página.');end if;
  until_date:=(p_period+interval '1 month')::date;
  select c.members into members from private.settlement_credit_at(actor.household_id,date '0001-01-01') c;
  if cardinality(members) is distinct from 2 then return private.sync_error('VALIDATION_ERROR','Integrantes indisponíveis.');end if;

  with eligible as materialized (
    select e.id,e.posting_date d,e.detail row
    from private.monthly_settlement_confirmed_lines(actor.household_id,members[1],p_period,until_date) e where p_block='CONFIRMED'

    union all

    select f.id,f.due_date,jsonb_build_object('id',f.id,'commitmentId',f.commitment_id,'kind',f.kind,'description',f.description,
      'period',f.period,'dueDate',f.due_date,'status',f.status,'dueCents',f.due_cents::text,
      'shares',case when f.share_a is not null and f.share_b is not null then jsonb_build_array(f.share_a::text,f.share_b::text) end)||
      case when f.occurrence_id is not null then jsonb_build_object('occurrenceId',f.occurrence_id) else '{}'::jsonb end
    from private.monthly_settlement_forecast(actor.household_id,p_period) f where p_block='FORECAST'

    union all

    select q.id,q.posting_date,jsonb_build_object('id',q.id,'version',q.version,'description',q.description,'postingDate',q.posting_date,
      'paidOn',q.paid_on,'pendingContributions',q.pending_contributions,'credits',jsonb_build_array(q.credit_a::text,q.credit_b::text))
    from private.monthly_settlement_provisional(actor.household_id,p_period,until_date) q where p_block='PROVISIONAL'
  ), page as (
    select * from eligible q order by case when p_block='FORECAST' then q.d end,
      case when p_block<>'FORECAST' then q.d end desc,q.id limit 20 offset (p_page-1)*20
  )
  select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from eligible),
    'rows',coalesce(jsonb_agg(p.row order by case when p_block='FORECAST' then p.d end,
      case when p_block<>'FORECAST' then p.d end desc,p.id),'[]'))
  into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Acerto indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.read_settlement_event(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; members uuid[]; event_date date; line jsonb; event_version integer;
begin
  actor:=private.duplicate_actor();
  select c.members into members from private.settlement_credit_at(actor.household_id,date '0001-01-01') c;
  if cardinality(members) is distinct from 2 then
    return private.sync_error('VALIDATION_ERROR','Integrantes indisponíveis.');end if;
  select s.posting_date into event_date from private.settlement_postings s
  where s.household_id=actor.household_id and s.id=p_id and s.member_id=members[1];
  if not found then raise exception 'Base do acerto indisponível.' using errcode='42501';end if;
  select e.detail into line
  from private.monthly_settlement_confirmed_lines(actor.household_id,members[1],event_date,event_date+1) e where e.id=p_id;
  if not found then raise exception 'Base do acerto indisponível.' using errcode='42501';end if;
  event_version:=(line->>'version')::integer;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('members',to_jsonb(members),'line',line),
    'version',event_version,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Base do acerto indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

revoke all on function private.settlement_credit_at(uuid,date),
  private.monthly_settlement_events(uuid,uuid,date,date),private.monthly_settlement_confirmed_lines(uuid,uuid,date,date),
  private.monthly_settlement_forecast(uuid,date),
  private.monthly_settlement_provisional(uuid,date,date),public.read_monthly_settlement(date),
  public.list_monthly_settlement_lines(date,text,integer),public.read_settlement_event(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_monthly_settlement(date),public.list_monthly_settlement_lines(date,text,integer),public.read_settlement_event(uuid) to authenticated;
