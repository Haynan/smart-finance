create table private.recurrence_payment_reports (
  household_id uuid not null,
  occurrence_id uuid not null,
  paid_on date not null check(paid_on between date '0001-01-01' and date '9999-12-31'),
  cents bigint not null check(cents between 1 and 999999999999999),
  actor_id uuid not null,
  version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(household_id,occurrence_id),
  foreign key(household_id,occurrence_id) references private.recurrence_occurrences(household_id,id),
  foreign key(household_id,actor_id) references public.household_members(household_id,id)
);
alter table private.recurrence_payment_reports enable row level security;
create policy recurrence_payment_report_read on private.recurrence_payment_reports for select to authenticated
  using(private.financial_member(household_id));
revoke all on private.recurrence_payment_reports from public,anon,authenticated,service_role;
grant select on private.recurrence_payment_reports to authenticated;

create view public.calendar_occurrences_read with(security_invoker=true) as
  select o.*,r.paid_on as reported_paid_on,r.cents::text as reported_cents,r.version as reported_version,
    case
      when o.payment_status in('SETTLED','PARTIAL') then o.payment_status
      when r.occurrence_id is not null or exists(select from private.payment_allocations a join private.payments p
        on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
        where a.household_id=o.household_id and a.obligation_id=o.obligation_id and p.status='PROVISIONAL') then 'REPORTED'
      when o.overdue then 'MISSING_PAYMENT'
      else o.payment_status
    end as calendar_payment_status
  from public.recurrence_occurrences_read o left join private.recurrence_payment_reports r
    on r.household_id=o.household_id and r.occurrence_id=o.id and o.payment_status<>'SETTLED';

create view public.calendar_notices_read with(security_invoker=true) as
  with local_day as (
    select (now() at time zone 'America/Fortaleza')::date as today
  ), occurrence_notices as (
    select o.id,o.household_id,o.due_date,case when o.overdue then 'MISSING_PAYMENT' else 'DUE' end as kind,
      case when o.overdue and o.calendar_payment_status='PARTIAL' then 'Saldo em aberto · '||o.description else o.description end as label
    from public.calendar_occurrences_read o join private.recurrences r on r.household_id=o.household_id and r.id=o.recurrence_id
    cross join local_day d
    where o.calendar_payment_status='MISSING_PAYMENT' or (o.calendar_payment_status='PARTIAL' and o.overdue)
      or (o.calendar_payment_status in('OPEN','PLANNED','PARTIAL') and o.due_date between d.today and d.today+r.reminder_days)
  ), review_contracts as (
    select r.id,r.household_id,r.description,r.final_due_date,d.today,coalesce(r.reminder_days,0) as lead_days,
      r.review_date is null as month_only,
      coalesce(r.review_date,make_date(extract(year from d.today)::integer,r.review_month,1)) as anchor,
      case when r.review_date is null then 12 else r.adjustment_interval_months end as cadence
    from public.recurrences_read r cross join local_day d
    where r.kind='ADJUSTABLE' and (r.review_date is not null or r.review_month is not null)
      and (r.final_due_date is null or r.final_due_date>=d.today)
  ), review_cycles as (
    select r.*,greatest(0,coalesce(
      ((extract(year from r.today)::integer-extract(year from r.anchor)::integer)*12
        +extract(month from r.today)::integer-extract(month from r.anchor)::integer)/r.cadence,0)) as month_cycle
    from review_contracts r
  ), review_current as (
    select r.*,case when r.month_cycle>0 and (r.anchor+make_interval(months=>r.month_cycle*r.cadence))::date>r.today
      then r.month_cycle-1 else r.month_cycle end as current_cycle
    from review_cycles r
  )
  select o.kind||':'||o.id::text as id,o.household_id,o.kind,o.id as entity_id,o.label,o.due_date as event_on
  from occurrence_notices o
  union all
  select 'REVIEW:'||r.id::text||':'||to_char(notice.event_on,'YYYY-MM-DD'),r.household_id,'REVIEW',r.id,
    case when r.month_only then r.description||' · mês de revisão' else r.description end,notice.event_on
  from review_current r
  cross join lateral (
    select dates.event_on
    from generate_series(r.current_cycle,r.current_cycle+case when r.cadence is null then 0 else 1 end) cycle(i)
    cross join lateral (
      select (r.anchor+make_interval(months=>cycle.i*coalesce(r.cadence,0)))::date as event_on,
        (r.anchor+make_interval(months=>(cycle.i+1)*r.cadence))::date as next_on
    ) dates
    where dates.event_on<=least(r.today+r.lead_days,r.final_due_date)
      and (not r.month_only or date_trunc('month',dates.event_on::timestamp)=date_trunc('month',r.today::timestamp))
      and not exists(select from private.amount_versions a where a.household_id=r.household_id and a.recurrence_id=r.id and a.revision>1
        and a.effective_period>=date_trunc('month',dates.event_on::timestamp)::date
        and (dates.next_on is null or a.effective_period<date_trunc('month',dates.next_on::timestamp)::date)
        and (a.created_at at time zone 'America/Fortaleza')::date between
          least(dates.event_on-r.lead_days,date_trunc('month',dates.event_on::timestamp)::date) and r.today)
    order by dates.event_on limit 1
  ) notice
  union all
  select 'CONSENT:'||c.id::text,c.household_id,'CONSENT',c.id,coalesce(c.connector_name,'Conexão '||c.slot),
    (coalesce(c.consent_expires_at,c.last_attempt_at) at time zone 'America/Fortaleza')::date
  from private.bank_connections c cross join local_day d
  where c.status<>'ARCHIVED' and (c.last_error_code='CONSENT_EXPIRED'
    or (c.status='ACTIVE' and (c.consent_expires_at at time zone 'America/Fortaleza')::date<=d.today+7));
revoke all on public.calendar_occurrences_read,public.calendar_notices_read from public,anon,authenticated,service_role;
grant select on public.calendar_occurrences_read,public.calendar_notices_read to authenticated;

create function public.calendar_month_day_counts(p_month date,p_household uuid,p_status text default null)
returns table(due_date date,total integer) language sql stable security invoker set search_path='' as $$
  select o.due_date,count(*)::integer as total
  from public.calendar_occurrences_read o
  where p_month between date '0001-01-01' and date '9999-12-01' and extract(day from p_month)=1
    and o.household_id=p_household
    and o.due_date>=p_month and o.due_date<(p_month+interval '1 month')::date
    and (p_status is null or o.calendar_payment_status=p_status)
  group by o.due_date order by o.due_date;
$$;
revoke all on function public.calendar_month_day_counts(date,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.calendar_month_day_counts(date,uuid,text) to authenticated;

create function public.report_occurrence_payment(p_id uuid,p_paid_on date,p_cents text,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  occurrence private.recurrence_occurrences;
  previous private.recurrence_payment_reports;
  saved private.operation_keys;
  today date:=(now() at time zone 'America/Fortaleza')::date;
  fingerprint text;
  receipt jsonb;
  correlation uuid:=gen_random_uuid();
  next_version integer;
begin
  actor:=private.duplicate_actor();
  if p_id is null or p_paid_on is null or p_paid_on not between date '0001-01-01' and today
    or p_cents is null or p_cents !~ '^[1-9][0-9]{0,14}$'
    or p_version is null or p_version<1 or p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500
  then raise exception 'Data, valor ou motivo inválidos' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_paid_on,p_cents,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys
    where household_id=actor.household_id and actor_id=actor.id and operation='report_occurrence_payment' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  select * into occurrence from private.recurrence_occurrences where household_id=actor.household_id and id=p_id;
  if not found then raise exception 'Ocorrência indisponível' using errcode='42501';end if;
  if occurrence.version<>p_version then return private.sync_error('VERSION_CONFLICT','A ocorrência mudou. Recarregue os dados.');end if;
  select * into previous from private.recurrence_payment_reports where household_id=occurrence.household_id and occurrence_id=occurrence.id;
  if exists(select from public.period_closures c where c.household_id=occurrence.household_id and c.reopened_at is null
    and c.period in(occurrence.period,date_trunc('month',p_paid_on::timestamp)::date,date_trunc('month',previous.paid_on::timestamp)::date))
  then return private.sync_error('PERIOD_CLOSED','A competência da ocorrência ou do pagamento está fechada.');end if;
  if exists(select from public.recurrence_occurrences_read o where o.household_id=occurrence.household_id
    and o.id=occurrence.id and o.payment_status='SETTLED')
  then return private.sync_error('VERSION_CONFLICT','O pagamento da ocorrência já foi confirmado.');end if;

  insert into private.recurrence_payment_reports as report(household_id,occurrence_id,paid_on,cents,actor_id)
    values(occurrence.household_id,occurrence.id,p_paid_on,p_cents::bigint,actor.id)
    on conflict(household_id,occurrence_id) do update set paid_on=excluded.paid_on,cents=excluded.cents,actor_id=excluded.actor_id,
      version=report.version+1,updated_at=now();
  update private.recurrence_occurrences o set version=o.version+1,updated_at=now()
    where o.household_id=occurrence.household_id and o.id=occurrence.id returning o.version into next_version;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(occurrence.household_id,actor.id,'recurrence.payment_report',occurrence.id,jsonb_build_object(
      'before',case when previous.occurrence_id is not null then jsonb_build_object('paidOn',previous.paid_on,'cents',previous.cents::text) end,
      'after',jsonb_build_object('paidOn',p_paid_on,'cents',p_cents)),btrim(p_reason),correlation);
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',occurrence.id),'version',next_version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(occurrence.household_id,actor.id,'report_occurrence_payment',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Ocorrência indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when data_exception or check_violation or not_null_violation then
    return private.sync_error('VALIDATION_ERROR','Informe a data, o valor positivo e o motivo do relato.');
end;$$;
revoke all on function public.report_occurrence_payment(uuid,date,text,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.report_occurrence_payment(uuid,date,text,integer,uuid,text) to authenticated;
