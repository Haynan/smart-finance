alter table private.amount_versions
  add column revision integer not null default 1 check(revision>0),
  add column responsibility jsonb check(jsonb_typeof(responsibility)='object'),
  drop constraint amount_versions_pkey,
  add primary key(household_id,recurrence_id,effective_period,revision);
alter table private.recurrences
  add column last_horizon_checked_on date,
  add column last_historical_sequence integer check(last_historical_sequence>0);

create or replace view public.recurrences_read with(security_invoker=true) as
  select r.id,r.household_id,c.description,r.kind,r.category_id,r.beneficiary,r.account_id,r.operational_payer_id,
    r.first_period,r.first_due_date,r.interval_months,r.occurrence_count,a.cents::text as regular_cents,r.estimated_cents::text as estimated_cents,
    r.adjustment_index,r.review_month,r.reminder_days,coalesce(a.responsibility,r.responsibility) as responsibility,c.version,
    r.end_period,r.adjustment_interval_months,r.adjustment_evidence,r.review_date,r.expense_owner_id,
    (r.first_period+make_interval(months=>termination.month_offset))::date as final_period,
    (r.first_due_date+make_interval(months=>termination.month_offset))::date as final_due_date
  from private.recurrences r join private.commitments c on c.household_id=r.household_id and c.id=r.id and c.kind='RECURRENCE'
  left join lateral (
    select v.cents,v.responsibility from private.amount_versions v where v.household_id=r.household_id and v.recurrence_id=r.id
      and v.effective_period<=greatest(r.first_period,date_trunc('month',now() at time zone 'America/Fortaleza')::date)
    order by v.effective_period desc,v.revision desc limit 1
  ) a on true
  cross join lateral (
    select case when r.occurrence_count is not null then (r.occurrence_count-1)*r.interval_months
      when r.end_period is not null then (
        (extract(year from r.end_period)::integer-extract(year from r.first_period)::integer)*12
        +extract(month from r.end_period)::integer-extract(month from r.first_period)::integer
      )/r.interval_months*r.interval_months end as month_offset
  ) termination;

create table private.recurrence_occurrences (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null,
  recurrence_id uuid not null,
  sequence integer not null check(sequence>0),
  period date not null check(extract(day from period)=1 and period between date '0001-01-01' and date '9999-12-01'),
  original_due_date date not null check(original_due_date between date '0001-01-01' and date '9999-12-31'),
  due_date date not null check(due_date between date '0001-01-01' and date '9999-12-31'),
  original_amount_cents bigint check(original_amount_cents between 1 and 999999999999999),
  regular_cents bigint check(regular_cents between 1 and 999999999999999),
  estimated_cents bigint check(estimated_cents between 1 and 999999999999999),
  charge_cents bigint check(charge_cents between 1 and 999999999999999),
  amount_effective_period date,
  amount_revision integer,
  responsibility jsonb not null check(jsonb_typeof(responsibility)='object'),
  original_approval jsonb check(jsonb_typeof(original_approval)='object'),
  approval jsonb check(jsonb_typeof(approval)='object'),
  obligation_id uuid,
  version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(household_id,id),
  unique(household_id,recurrence_id,sequence),
  unique(household_id,recurrence_id,period),
  unique(household_id,obligation_id),
  foreign key(household_id,recurrence_id) references private.recurrences(household_id,id),
  foreign key(household_id,recurrence_id,amount_effective_period,amount_revision)
    references private.amount_versions(household_id,recurrence_id,effective_period,revision),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id),
  check(num_nonnulls(regular_cents,amount_effective_period,amount_revision) in (0,3)),
  check(amount_effective_period<=period),
  check(obligation_id is null or (approval is not null and approval#>>'{incomeBasis,status}' is distinct from 'projection'))
);
alter table private.recurrence_occurrences enable row level security;
create policy recurrence_occurrence_read on private.recurrence_occurrences for select to authenticated
  using(private.financial_member(household_id));
revoke all on private.recurrence_occurrences from public,anon,authenticated,service_role;
grant select on private.recurrence_occurrences to authenticated;

create function private.freeze_recurrence_original() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if row(new.id,new.household_id,new.recurrence_id,new.sequence,new.period,new.original_due_date,new.original_amount_cents,
      new.original_approval,new.created_at)
    is distinct from row(old.id,old.household_id,old.recurrence_id,old.sequence,old.period,old.original_due_date,old.original_amount_cents,
      old.original_approval,old.created_at)
  then raise exception 'Preserve a previsão original da ocorrência' using errcode='23514'; end if;
  return new;
end;$$;
create trigger freeze_recurrence_original before update on private.recurrence_occurrences
  for each row execute function private.freeze_recurrence_original();
create trigger preserve_recurrence_occurrence before delete on private.recurrence_occurrences
  for each row execute function private.immutable_audit();

create view public.recurrence_occurrences_read with(security_invoker=true) as
  select o.id,o.household_id,o.recurrence_id,o.sequence,o.period,o.original_due_date,o.due_date,
    o.original_amount_cents::text as original_amount_cents,o.regular_cents::text as regular_cents,
    o.estimated_cents::text as estimated_cents,o.charge_cents::text as charge_cents,o.amount_effective_period,o.amount_revision,
    o.responsibility,o.approval,o.obligation_id,o.version,o.created_at,o.updated_at,
    c.description,r.category_id,r.account_id,r.expense_owner_id,r.operational_payer_id,r.kind,
    coalesce(o.charge_cents,o.regular_cents)::text as expected_cents,p.cents::text as paid_cents,
    case when p.cents>=coalesce(o.charge_cents,o.regular_cents) then 'SETTLED' when p.cents>0 then 'PARTIAL'
      when o.due_date>d.today then 'PLANNED' else 'OPEN' end as payment_status,
    o.due_date<d.today and p.cents<coalesce(o.charge_cents,o.regular_cents,1) as overdue,
    case when o.approval#>>'{incomeBasis,status}'='projection' then 'PROJECTED' when o.obligation_id is not null then 'APPROVED'
      when coalesce(o.charge_cents,o.regular_cents) is null then 'AWAITING_CHARGE' else 'UNAVAILABLE' end as responsibility_status
  from private.recurrence_occurrences o
  join private.recurrences r on r.household_id=o.household_id and r.id=o.recurrence_id
  join private.commitments c on c.household_id=r.household_id and c.id=r.id
  cross join lateral (select (now() at time zone 'America/Fortaleza')::date as today) d
  cross join lateral (
    select coalesce(sum(a.cents),0) as cents from private.payment_allocations a
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=o.household_id and a.obligation_id=o.obligation_id and p.status='CONFIRMED'
  ) p;
revoke all on public.recurrence_occurrences_read from public,anon,authenticated,service_role;
grant select on public.recurrence_occurrences_read to authenticated;

create function private.recurrence_approval(p_household uuid,p_recurrence uuid,p_period date,p_due_date date,p_cents bigint,p_policy jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare contract record; approval jsonb;
begin
  if p_cents is null then return null; end if;
  select c.description,r.category_id into strict contract
  from private.recurrences r join private.commitments c on c.household_id=r.household_id and c.id=r.id
  where r.household_id=p_household and r.id=p_recurrence;
  if (select count(*) from public.household_members where household_id=p_household and active)<>2 then return null; end if;
  if p_policy->>'mode'='INCOME_RATIO' and private.income_basis(p_household,p_period,
    p_period>date_trunc('month',now() at time zone 'America/Fortaleza')::date)->>'status'='unavailable' then return null; end if;
  approval:=private.approve_purchase(p_household,jsonb_build_object(
    'description',contract.description,'period',p_period,'dueDate',p_due_date,'total',p_cents::text,
    'components',jsonb_build_array(jsonb_build_object('description',contract.description,'kind','BASE','cents',p_cents::text,'policy',p_policy))
  ));
  return jsonb_set(approval,'{components,0,categoryId}',to_jsonb(contract.category_id));
end;$$;

create function private.recurrence_occurrence_is_editable(p_occurrence private.recurrence_occurrences) returns boolean
language sql stable security invoker set search_path='' as $$
  select not exists(select from public.period_closures c where c.household_id=p_occurrence.household_id and c.reopened_at is null
      and c.period in(p_occurrence.period,date_trunc('month',p_occurrence.due_date::timestamp)::date))
    and not exists(select from private.transaction_obligation_links l
      where l.household_id=p_occurrence.household_id and l.obligation_id=p_occurrence.obligation_id)
    and not exists(select from private.payment_allocations a
      where a.household_id=p_occurrence.household_id and a.obligation_id=p_occurrence.obligation_id);
$$;

create function private.write_recurrence_obligation(p_occurrence private.recurrence_occurrences,p_approval jsonb) returns uuid
language plpgsql security invoker set search_path='' as $$
declare current_row private.recurrence_occurrences; obligation uuid; component uuid; detail jsonb;
begin
  select * into strict current_row from private.recurrence_occurrences
    where household_id=p_occurrence.household_id and id=p_occurrence.id;
  if current_row.obligation_id is distinct from p_occurrence.obligation_id
    or not private.recurrence_occurrence_is_editable(current_row)
    or not private.recurrence_occurrence_is_editable(p_occurrence)
  then raise exception 'Ocorrência mudou, foi vinculada ou está em competência fechada.' using errcode='40001'; end if;
  if p_approval is null or p_approval#>>'{incomeBasis,status}'='projection' then
    if current_row.obligation_id is not null then
      raise exception 'Confirme a renda antes de alterar o rateio da obrigação.' using errcode='40001';
    end if;
    return null;
  end if;

  detail:=p_approval#>'{components,0}';
  if current_row.obligation_id is null then
    insert into private.obligations(household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
      values(current_row.household_id,current_row.recurrence_id,current_row.sequence,current_row.period,p_occurrence.due_date,
        (p_approval->>'total')::bigint,p_approval) returning id into obligation;
  else
    update private.obligations o set due_date=p_occurrence.due_date,total_cents=(p_approval->>'total')::bigint,
      snapshot=p_approval,version=o.version+1,updated_at=now()
      where o.household_id=current_row.household_id and o.id=current_row.obligation_id and o.commitment_id=current_row.recurrence_id
      returning id into strict obligation;
  end if;
  insert into private.obligation_components(household_id,obligation_id,position,description,kind,cents,snapshot,category_id)
    values(current_row.household_id,obligation,1,detail->>'description','BASE',(detail->>'cents')::bigint,detail,(detail->>'categoryId')::uuid)
    on conflict(household_id,obligation_id,position) do update
      set description=excluded.description,cents=excluded.cents,snapshot=excluded.snapshot,category_id=excluded.category_id
    returning id into component;
  delete from private.component_shares where household_id=current_row.household_id and component_id=component;
  insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
    select current_row.household_id,component,(p_approval->'members'->>i)::uuid,
      (detail->'snapshot'->'weights'->>i)::bigint,(detail->'shares'->>i)::bigint,detail->'snapshot'
    from generate_series(0,1) i;
  return obligation;
end;$$;

create function private.generate_recurrence_horizon(p_household uuid,p_recurrence uuid,p_today date) returns integer
language plpgsql security invoker set search_path='' as $$
declare
  r private.recurrences;
  current_month date:=date_trunc('month',p_today::timestamp)::date;
  horizon_start date;
  horizon_end date;
  first_index integer;
  delta_months integer;
  historical_start integer;
  historical_end integer:=-1;
  historical_batch_end integer;
  next_checked_on date;
  candidate record;
  forecast private.recurrence_occurrences;
  proposed_approval jsonb;
  obligation uuid;
  added integer:=0;
begin
  perform 1 from public.households where id=p_household for update;
  select * into r from private.recurrences where household_id=p_household and id=p_recurrence;
  if not found or p_today is null then return 0; end if;
  horizon_start:=greatest(r.first_period,current_month);
  horizon_end:=(horizon_start+interval '11 months')::date;
  delta_months:=(extract(year from horizon_start)::integer-extract(year from r.first_period)::integer)*12
    +extract(month from horizon_start)::integer-extract(month from r.first_period)::integer;
  first_index:=(delta_months+r.interval_months-1)/r.interval_months;
  historical_start:=coalesce(r.last_historical_sequence,0);
  if r.occurrence_count is not null then
    historical_end:=least(first_index-1,r.occurrence_count-1);
  elsif r.end_period is not null then
    historical_end:=least(first_index-1,(
      (extract(year from r.end_period)::integer-extract(year from r.first_period)::integer)*12
      +extract(month from r.end_period)::integer-extract(month from r.first_period)::integer)/r.interval_months);
  end if;
  historical_batch_end:=least(historical_end,historical_start+11);

  for candidate in
    select n.i+1 as sequence,dates.period,dates.due_date,v.cents as regular_cents,v.effective_period,v.revision,
      coalesce(v.responsibility,r.responsibility) as responsibility,q.cents as charge_cents
    from (
      select i from generate_series(historical_start,historical_batch_end) h(i)
      union all
      select i from generate_series(first_index,first_index+11/r.interval_months) f(i)
    ) n
    cross join lateral (
      select (r.first_period+make_interval(months=>n.i*r.interval_months))::date as period,
        (r.first_due_date+make_interval(months=>n.i*r.interval_months))::date as due_date
    ) dates
    left join lateral (
      select a.cents,a.effective_period,a.revision,a.responsibility from private.amount_versions a
      where a.household_id=r.household_id and a.recurrence_id=r.id and a.effective_period<=dates.period
      order by a.effective_period desc,a.revision desc limit 1
    ) v on true
    left join private.recurrence_charges q on q.household_id=r.household_id and q.recurrence_id=r.id and q.period=dates.period
    where dates.period<=least(horizon_end,r.end_period,date '9999-12-01') and dates.due_date<=date '9999-12-31'
      and (r.occurrence_count is null or n.i<r.occurrence_count)
      and not exists(select from private.recurrence_occurrences o
        where o.household_id=r.household_id and o.recurrence_id=r.id and o.sequence=n.i+1)
      and not exists(select from public.period_closures c where c.household_id=r.household_id and c.reopened_at is null
        and c.period in(dates.period,date_trunc('month',dates.due_date::timestamp)::date))
    order by n.i
  loop
    proposed_approval:=private.recurrence_approval(r.household_id,r.id,candidate.period,candidate.due_date,
      coalesce(candidate.charge_cents,candidate.regular_cents),candidate.responsibility);
    insert into private.recurrence_occurrences(household_id,recurrence_id,sequence,period,original_due_date,due_date,
      original_amount_cents,regular_cents,estimated_cents,charge_cents,amount_effective_period,amount_revision,responsibility,original_approval,approval)
      values(r.household_id,r.id,candidate.sequence,candidate.period,candidate.due_date,candidate.due_date,
        coalesce(candidate.regular_cents,r.estimated_cents),candidate.regular_cents,r.estimated_cents,candidate.charge_cents,
        candidate.effective_period,candidate.revision,candidate.responsibility,
        case when r.kind<>'VARIABLE' then proposed_approval end,proposed_approval)
      returning * into forecast;
    obligation:=private.write_recurrence_obligation(forecast,proposed_approval);
    if obligation is not null then
      update private.recurrence_occurrences set obligation_id=obligation where household_id=r.household_id and id=forecast.id;
    end if;
    added:=added+1;
  end loop;
  -- A próxima chamada retoma o histórico finito, inclusive quando o lote contém competências fechadas.
  next_checked_on:=case when historical_batch_end=historical_end then p_today end;
  if historical_batch_end+1>historical_start or r.last_horizon_checked_on is distinct from next_checked_on then
    update private.recurrences set last_historical_sequence=greatest(r.last_historical_sequence,nullif(historical_batch_end+1,0)),
      last_horizon_checked_on=next_checked_on where household_id=r.household_id and id=r.id;
  end if;
  return added;
end;$$;

create function private.refresh_recurrence_charge() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  forecast private.recurrence_occurrences;
  proposed_approval jsonb;
  obligation uuid;
begin
  select * into forecast from private.recurrence_occurrences
    where household_id=new.household_id and recurrence_id=new.recurrence_id and period=new.period;
  if not found or forecast.charge_cents is not distinct from new.cents then return new; end if;
  proposed_approval:=private.recurrence_approval(forecast.household_id,forecast.recurrence_id,forecast.period,forecast.due_date,
    new.cents,forecast.responsibility);
  obligation:=private.write_recurrence_obligation(forecast,proposed_approval);
  update private.recurrence_occurrences o set charge_cents=new.cents,approval=proposed_approval,obligation_id=obligation,
    version=o.version+1,updated_at=now()
    where o.household_id=forecast.household_id and o.id=forecast.id;
  return new;
end;$$;
create trigger refresh_recurrence_charge after insert or update of cents on private.recurrence_charges
  for each row execute function private.refresh_recurrence_charge();

alter function public.create_recurrence(jsonb,uuid) set schema private;
alter function public.set_recurrence_charge(uuid,date,text,integer,uuid,text) set schema private;
revoke all on function private.create_recurrence(jsonb,uuid),private.set_recurrence_charge(uuid,date,text,integer,uuid,text)
  from public,anon,authenticated,service_role;

create function public.create_recurrence(p_payload jsonb,p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare receipt jsonb; r private.recurrences; today date:=(now() at time zone 'America/Fortaleza')::date;
begin
  receipt:=private.create_recurrence(p_payload,p_key);
  if receipt->>'ok'='true' then
    select * into strict r from private.recurrences where id=(receipt#>>'{data,id}')::uuid;
    perform private.generate_recurrence_horizon(r.household_id,r.id,today);
  end if;
  return receipt;
end;$$;

create function public.set_recurrence_charge(p_id uuid,p_period date,p_cents text,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  return private.set_recurrence_charge(p_id,p_period,p_cents,p_version,p_key,p_reason);
exception when serialization_failure then
  return private.sync_error('VERSION_CONFLICT','Revise o vínculo, a competência ou a renda da ocorrência antes de alterar a cobrança.');
end;$$;

-- O gatilho diferido precisa conferir o grafo privado também no commit REST do cron.
alter function private.check_obligation_totals() security definer;

create function public.advance_recurrence_horizons() returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  candidate record;
  today date:=(now() at time zone 'America/Fortaleza')::date;
  generated integer:=0;
  checked integer:=0;
  has_more boolean:=false;
begin
  if (select auth.role()) is distinct from 'service_role' then raise exception 'Ingresso indisponível' using errcode='42501'; end if;
  for candidate in
    select r.household_id,r.id from private.recurrences r
    where r.last_horizon_checked_on is distinct from today
      and exists(select from public.household_members m join public.households h on h.id=m.household_id
        join auth.users u on u.id=m.user_id
        join private.allowed_identities a on a.household_id=h.id and a.email=lower(u.email) and a.enabled
        where m.household_id=r.household_id and m.active and u.email_confirmed_at is not null and m.shared_policy_accepted_at is not null
          and m.accepted_policy_version=h.shared_policy_version)
    order by r.last_horizon_checked_on nulls first,r.last_historical_sequence nulls first,r.household_id,r.id limit 21
  loop
    if checked=20 then has_more:=true;exit;end if;
    checked:=checked+1;
    perform 1 from public.households where id=candidate.household_id for update skip locked;
    if not found then has_more:=true;continue;end if;
    if exists(select from private.recurrences r where r.household_id=candidate.household_id and r.id=candidate.id and r.last_horizon_checked_on=today)
      then continue; end if;
    if not exists(select from public.household_members m join public.households h on h.id=m.household_id
      join auth.users u on u.id=m.user_id join private.allowed_identities a on a.household_id=h.id and a.email=lower(u.email) and a.enabled
      where m.household_id=candidate.household_id and m.active and u.email_confirmed_at is not null and m.shared_policy_accepted_at is not null
        and m.accepted_policy_version=h.shared_policy_version) then continue; end if;
    generated:=generated+private.generate_recurrence_horizon(candidate.household_id,candidate.id,today);
    if exists(select from private.recurrences r where r.household_id=candidate.household_id and r.id=candidate.id
      and r.last_horizon_checked_on is distinct from today) then has_more:=true;end if;
  end loop;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('generated',generated,'hasMore',has_more),'version',1,'correlationId',gen_random_uuid());
end;$$;

revoke all on function private.freeze_recurrence_original(),private.recurrence_approval(uuid,uuid,date,date,bigint,jsonb),
  private.recurrence_occurrence_is_editable(private.recurrence_occurrences),
  private.write_recurrence_obligation(private.recurrence_occurrences,jsonb),private.generate_recurrence_horizon(uuid,uuid,date),
  private.refresh_recurrence_charge(),public.create_recurrence(jsonb,uuid),
  public.set_recurrence_charge(uuid,date,text,integer,uuid,text),public.advance_recurrence_horizons()
  from public,anon,authenticated,service_role;
grant execute on function public.create_recurrence(jsonb,uuid),public.set_recurrence_charge(uuid,date,text,integer,uuid,text) to authenticated;
grant execute on function public.advance_recurrence_horizons() to service_role;

-- A obrigação efetiva da recorrência usa o mesmo fluxo de pagamentos em espécie.
create or replace function private.plan_payment_before_card_purchases(p_household uuid,p_payload jsonb) returns jsonb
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
  if not found or movement.import_undone_at is not null then raise exception 'Movimento indisponível' using errcode='42501';end if;
  if private.effective_transaction_id(p_household,movement.id)<>movement.id then raise exception 'Alias ativo não admite pagamento' using errcode='22023';end if;
  select * into account from private.accounts a where a.household_id=p_household and a.id=movement.account_id;
  if account.type not in('BANK','CASH') or movement.direction<>'OUT' or movement.economic_type not in('EXPENSE','FEE') or movement.source<>'MANUAL' then
    raise exception 'A origem não comprova pagamento elegível' using errcode='22023';end if;
  if confirmed and account.type<>'CASH' then raise exception 'Banco informado permanece provisório até evidência bancária' using errcode='22023';end if;
  select * into payment from private.payments p where p.household_id=p_household and p.transaction_id=movement.id;
  if payment.status='CONFIRMED' then raise exception 'Reverta antes de reaplicar' using errcode='22023';end if;
  select array_agg(m.id order by m.member_order) into people from public.household_members m where m.household_id=p_household and m.active;
  if cardinality(people) is distinct from 2 then raise exception 'Integrantes indisponíveis' using errcode='22023';end if;
  if payment.id is not null and (payment.member_a<>people[1] or payment.member_b<>people[2]) then raise exception 'Integrantes alterados' using errcode='22023';end if;
  paid_a:=(p_payload->'contributions'->>0)::bigint;paid_b:=(p_payload->'contributions'->>1)::bigint;
  if paid_a+paid_b<>movement.cents then raise exception 'Contribuições precisam fechar o movimento' using errcode='22023';end if;
  for link in select l.obligation_id,l.cents,o.total_cents,o.snapshot,c.kind,c.description from private.active_transaction_obligation_links l
    join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    where l.household_id=p_household and l.transaction_id=movement.id order by l.obligation_id loop
    number:=number+1;
    -- shortcut: até 100 alocações por movimento; ampliar somente com um fluxo de conciliação em lote.
    if number>100 or link.kind not in('ONE_OFF','RECURRENCE') or link.snapshot->'members' is distinct from to_jsonb(people)
      or (link.kind='RECURRENCE' and not exists(select from private.recurrence_occurrences r
        where r.household_id=p_household and r.obligation_id=link.obligation_id))
      then raise exception 'Base de responsabilidade indisponível' using errcode='22023';end if;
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
