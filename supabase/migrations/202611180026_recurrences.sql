alter table private.commitments
  drop constraint commitments_check,
  add constraint commitments_check check (
    (kind in ('ONE_OFF','RECURRENCE') and num_nonnulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0)
    or (kind='CARD_PURCHASE' and num_nulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0
      and installment_count between 1 and 1200 and total_cents between installment_count and 999999999999999
      and contract_date between date '0001-01-01' and date '9999-12-31'
      and extract(day from first_period)=1 and first_period between date '0001-01-01' and date '9999-12-01'
      and first_due_date between date '0001-01-01' and date '9999-12-31' and jsonb_typeof(approval)='object')
  );

create table private.recurrences (
  id uuid primary key,
  household_id uuid not null,
  kind text not null check(kind in ('FIXED','ADJUSTABLE','VARIABLE')),
  category_id uuid not null,
  beneficiary text check(length(btrim(beneficiary)) between 1 and 200),
  account_id uuid,
  operational_payer_id uuid not null,
  first_period date not null check(extract(day from first_period)=1 and first_period between date '0001-01-01' and date '9999-12-01'),
  first_due_date date not null check(first_due_date between date '0001-01-01' and date '9999-12-31'),
  interval_months integer not null check(interval_months between 1 and 12),
  occurrence_count integer check(occurrence_count between 1 and 1200),
  estimated_cents bigint check(estimated_cents between 1 and 999999999999999),
  adjustment_index text check(length(btrim(adjustment_index)) between 1 and 120),
  review_month integer check(review_month between 1 and 12),
  reminder_days integer check(reminder_days between 0 and 30),
  responsibility jsonb not null check(jsonb_typeof(responsibility)='object' and responsibility ? 'mode'
    and responsibility->>'mode' in ('PERSONAL_A','PERSONAL_B','HALF','INCOME_RATIO','CUSTOM_PERCENT','CUSTOM_AMOUNT')),
  end_period date check(extract(day from end_period)=1 and end_period between date '0001-01-01' and date '9999-12-01'),
  adjustment_interval_months integer check(adjustment_interval_months between 1 and 120),
  adjustment_evidence text check(length(btrim(adjustment_evidence)) between 1 and 500),
  review_date date check(review_date between date '0001-01-01' and date '9999-12-31'),
  expense_owner_id uuid,
  unique(household_id,id),
  foreign key(household_id,id) references private.commitments(household_id,id),
  foreign key(household_id,category_id) references private.categories(household_id,id),
  foreign key(household_id,account_id) references private.accounts(household_id,id),
  foreign key(household_id,operational_payer_id) references public.household_members(household_id,id),
  foreign key(household_id,expense_owner_id) references public.household_members(household_id,id),
  check(estimated_cents is null or kind='VARIABLE'),
  constraint recurrences_adjustment_check check(kind='ADJUSTABLE' or num_nonnulls(adjustment_index,adjustment_interval_months,adjustment_evidence,review_date)=0),
  constraint recurrences_end_check check(num_nonnulls(end_period,occurrence_count)<=1 and (end_period is null or end_period>=first_period)),
  check(kind<>'VARIABLE' or responsibility->>'mode'<>'CUSTOM_AMOUNT')
);
create table private.amount_versions (
  recurrence_id uuid not null,
  household_id uuid not null,
  effective_period date not null check(extract(day from effective_period)=1 and effective_period between date '0001-01-01' and date '9999-12-01'),
  cents bigint not null check(cents between 1 and 999999999999999),
  adjustment_index text check(length(btrim(adjustment_index)) between 1 and 120),
  actor_id uuid not null,
  reason text not null check(length(btrim(reason)) between 3 and 500),
  created_at timestamptz not null default now(),
  primary key(household_id,recurrence_id,effective_period),
  foreign key(household_id,recurrence_id) references private.recurrences(household_id,id),
  foreign key(household_id,actor_id) references public.household_members(household_id,id)
);
create trigger immutable_amount_version before update or delete on private.amount_versions
  for each row execute function private.immutable_audit();
create table private.recurrence_charges (
  recurrence_id uuid not null,
  household_id uuid not null,
  period date not null check(extract(day from period)=1 and period between date '0001-01-01' and date '9999-12-01'),
  cents bigint not null check(cents between 1 and 999999999999999),
  actor_id uuid not null,
  updated_at timestamptz not null default now(),
  primary key(household_id,recurrence_id,period),
  foreign key(household_id,recurrence_id) references private.recurrences(household_id,id),
  foreign key(household_id,actor_id) references public.household_members(household_id,id)
);

alter table private.recurrences enable row level security;
alter table private.amount_versions enable row level security;
alter table private.recurrence_charges enable row level security;
create policy recurrence_read on private.recurrences for select to authenticated using(private.financial_member(household_id));
create policy amount_version_read on private.amount_versions for select to authenticated using(private.financial_member(household_id));
create policy recurrence_charge_read on private.recurrence_charges for select to authenticated using(private.financial_member(household_id));
revoke all on private.recurrences,private.amount_versions,private.recurrence_charges from public,anon,authenticated,service_role;
grant select on private.recurrences,private.amount_versions,private.recurrence_charges to authenticated;

create view public.recurrences_read with(security_invoker=true) as
  select r.id,r.household_id,c.description,r.kind,r.category_id,r.beneficiary,r.account_id,r.operational_payer_id,
    r.first_period,r.first_due_date,r.interval_months,r.occurrence_count,a.cents::text as regular_cents,r.estimated_cents::text as estimated_cents,
    r.adjustment_index,r.review_month,r.reminder_days,r.responsibility,c.version,
    r.end_period,r.adjustment_interval_months,r.adjustment_evidence,r.review_date,r.expense_owner_id
  from private.recurrences r join private.commitments c on c.household_id=r.household_id and c.id=r.id and c.kind='RECURRENCE'
  left join lateral (
    select v.cents from private.amount_versions v where v.household_id=r.household_id and v.recurrence_id=r.id
      and v.effective_period<=greatest(r.first_period,date_trunc('month',now() at time zone 'America/Fortaleza')::date)
    order by v.effective_period desc limit 1
  ) a on true;
create view public.recurrence_charges_read with(security_invoker=true) as
  select recurrence_id,household_id,period,cents::text as cents from private.recurrence_charges;
revoke all on public.recurrences_read,public.recurrence_charges_read from public,anon,authenticated,service_role;
grant select on public.recurrences_read,public.recurrence_charges_read to authenticated;

create function public.create_recurrence(p_payload jsonb,p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  r private.recurrences;
  fingerprint text;
  result jsonb;
  correlation uuid:=gen_random_uuid();
  description text;
  regular_cents text;
  estimate text;
  mode text;
  split_field text;
  split_values jsonb;
  split_total bigint;
begin
  actor:=private.duplicate_actor();
  if p_key is null then raise exception 'Chave obrigatória' using errcode='22023'; end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501'; end if;
  fingerprint:=encode(extensions.digest(p_payload::text,'sha256'),'hex');
  select * into saved from private.operation_keys
    where household_id=actor.household_id and actor_id=actor.id and operation='create_recurrence' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  if jsonb_typeof(p_payload) is distinct from 'object'
    or jsonb_typeof(p_payload->'description') is distinct from 'string'
    or length(btrim(p_payload->>'description')) not between 3 and 200
    or coalesce(p_payload->>'kind','') not in ('FIXED','ADJUSTABLE','VARIABLE')
    or jsonb_typeof(p_payload->'firstPeriod') is distinct from 'string' or p_payload->>'firstPeriod' !~ '^[0-9]{4}-[0-9]{2}-01$'
    or jsonb_typeof(p_payload->'firstDueDate') is distinct from 'string' or p_payload->>'firstDueDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(jsonb_typeof(p_payload->'endPeriod'),'null') not in ('string','null') or p_payload->>'endPeriod' !~ '^[0-9]{4}-[0-9]{2}-01$'
    or coalesce(jsonb_typeof(p_payload->'reviewDate'),'null') not in ('string','null') or p_payload->>'reviewDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'categoryId') is distinct from 'string'
    or jsonb_typeof(p_payload->'operationalPayerId') is distinct from 'string'
    or coalesce(jsonb_typeof(p_payload->'expenseOwnerId'),'null') not in ('string','null')
    or coalesce(jsonb_typeof(p_payload->'accountId'),'null') not in ('string','null')
    or coalesce(jsonb_typeof(p_payload->'beneficiary'),'null') not in ('string','null')
    or coalesce(jsonb_typeof(p_payload->'adjustmentIndex'),'null') not in ('string','null')
    or coalesce(jsonb_typeof(p_payload->'adjustmentEvidence'),'null') not in ('string','null')
    or coalesce(jsonb_typeof(p_payload->'adjustmentIntervalMonths'),'null') not in ('number','null') or p_payload->>'adjustmentIntervalMonths' !~ '^[0-9]{1,3}$'
    or jsonb_typeof(p_payload->'intervalMonths') is distinct from 'number' or p_payload->>'intervalMonths' !~ '^[0-9]{1,2}$'
    or coalesce(jsonb_typeof(p_payload->'occurrenceCount'),'null') not in ('number','null') or p_payload->>'occurrenceCount' !~ '^[0-9]{1,4}$'
    or coalesce(jsonb_typeof(p_payload->'reviewMonth'),'null') not in ('number','null') or p_payload->>'reviewMonth' !~ '^[0-9]{1,2}$'
    or coalesce(jsonb_typeof(p_payload->'reminderDays'),'null') not in ('number','null') or p_payload->>'reminderDays' !~ '^[0-9]{1,2}$'
    or coalesce(jsonb_typeof(p_payload->'regularCents'),'null') not in ('string','null')
    or coalesce(jsonb_typeof(p_payload->'estimatedCents'),'null') not in ('string','null')
    or jsonb_typeof(p_payload->'responsibility') is distinct from 'object'
  then raise exception 'Dados de recorrência inválidos' using errcode='22023'; end if;

  r.kind:=p_payload->>'kind';
  regular_cents:=p_payload->>'regularCents';
  estimate:=p_payload->>'estimatedCents';
  if (r.kind='VARIABLE') is distinct from (regular_cents is null)
    or regular_cents !~ '^[1-9][0-9]{0,14}$' or estimate !~ '^[1-9][0-9]{0,14}$'
    or (r.kind<>'VARIABLE' and estimate is not null)
  then raise exception 'Valor de recorrência inválido' using errcode='22023'; end if;

  mode:=p_payload#>>'{responsibility,mode}';
  if coalesce(mode,'') not in ('PERSONAL_A','PERSONAL_B','HALF','INCOME_RATIO','CUSTOM_PERCENT','CUSTOM_AMOUNT')
    or (mode='CUSTOM_AMOUNT' and r.kind='VARIABLE')
    then raise exception 'Regra de rateio inválida' using errcode='22023'; end if;
  r.responsibility:=jsonb_build_object('mode',mode);
  if mode in ('CUSTOM_PERCENT','CUSTOM_AMOUNT') then
    split_field:=case when mode='CUSTOM_PERCENT' then 'points' else 'amounts' end;
    split_total:=case when mode='CUSTOM_PERCENT' then 10000 else regular_cents::bigint end;
    split_values:=p_payload->'responsibility'->split_field;
    if jsonb_typeof(split_values) is distinct from 'array' then raise exception 'Rateio inválido' using errcode='22023'; end if;
    if jsonb_array_length(split_values)<>2 or jsonb_typeof(split_values->0) is distinct from 'string' or jsonb_typeof(split_values->1) is distinct from 'string'
      or split_values->>0 !~ '^(0|[1-9][0-9]{0,14})$' or split_values->>1 !~ '^(0|[1-9][0-9]{0,14})$'
      then raise exception 'Rateio inválido' using errcode='22023'; end if;
    if (split_values->>0)::bigint+(split_values->>1)::bigint<>split_total
      then raise exception 'Rateio deve fechar o total' using errcode='22023'; end if;
    r.responsibility:=r.responsibility||jsonb_build_object(split_field,split_values);
  end if;

  r.household_id:=actor.household_id;
  r.category_id:=(p_payload->>'categoryId')::uuid;
  r.beneficiary:=btrim(p_payload->>'beneficiary');
  r.account_id:=(p_payload->>'accountId')::uuid;
  r.operational_payer_id:=(p_payload->>'operationalPayerId')::uuid;
  r.expense_owner_id:=(p_payload->>'expenseOwnerId')::uuid;
  r.first_period:=(p_payload->>'firstPeriod')::date;
  r.first_due_date:=(p_payload->>'firstDueDate')::date;
  r.interval_months:=(p_payload->>'intervalMonths')::integer;
  r.occurrence_count:=(p_payload->>'occurrenceCount')::integer;
  r.estimated_cents:=estimate::bigint;
  r.adjustment_index:=btrim(p_payload->>'adjustmentIndex');
  r.review_month:=(p_payload->>'reviewMonth')::integer;
  r.reminder_days:=(p_payload->>'reminderDays')::integer;
  r.end_period:=(p_payload->>'endPeriod')::date;
  r.adjustment_interval_months:=(p_payload->>'adjustmentIntervalMonths')::integer;
  r.adjustment_evidence:=btrim(p_payload->>'adjustmentEvidence');
  r.review_date:=(p_payload->>'reviewDate')::date;
  description:=btrim(p_payload->>'description');
  if not exists(select from private.categories where household_id=r.household_id and id=r.category_id and not archived and kind<>'INCOME')
    or not exists(select from public.household_members where household_id=r.household_id and id=r.operational_payer_id and active)
    or (r.expense_owner_id is not null and not exists(
      select from public.household_members where household_id=r.household_id and id=r.expense_owner_id and active))
    or (r.account_id is not null and not exists(select from private.accounts a where a.household_id=r.household_id and a.id=r.account_id
      and (a.owner_id is null or exists(select from public.household_members m where m.household_id=a.household_id and m.id=a.owner_id and m.active))))
  then raise exception 'Categoria, conta ou integrante indisponível' using errcode='42501'; end if;

  insert into private.commitments(household_id,kind,description) values(r.household_id,'RECURRENCE',description) returning id into r.id;
  insert into private.recurrences select r.*;
  if regular_cents is not null then
    insert into private.amount_versions(household_id,recurrence_id,effective_period,cents,adjustment_index,actor_id,reason)
      values(r.household_id,r.id,r.first_period,regular_cents::bigint,r.adjustment_index,actor.id,'Valor inicial da recorrência');
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(r.household_id,actor.id,'recurrence.create',r.id,
      jsonb_build_object('before',null,'after',jsonb_build_object(
        'description',description,'kind',r.kind,'categoryId',r.category_id,'beneficiary',r.beneficiary,'accountId',r.account_id,
        'operationalPayerId',r.operational_payer_id,'expenseOwnerId',r.expense_owner_id,'firstPeriod',r.first_period,'firstDueDate',r.first_due_date,
        'intervalMonths',r.interval_months,'occurrenceCount',r.occurrence_count,'regularCents',regular_cents,'estimatedCents',estimate,
        'adjustmentIndex',r.adjustment_index,'reviewMonth',r.review_month,'reminderDays',r.reminder_days,'responsibility',r.responsibility,
        'endPeriod',r.end_period,'adjustmentIntervalMonths',r.adjustment_interval_months,'adjustmentEvidence',r.adjustment_evidence,'reviewDate',r.review_date)),
      'Cadastro de recorrência',correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',r.id),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(r.household_id,actor.id,'create_recurrence',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Categoria, conta ou integrante indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise datas, valores e dados da recorrência.');
end;$$;

create function public.set_recurrence_charge(p_id uuid,p_period date,p_cents text,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  r private.recurrences;
  fingerprint text;
  result jsonb;
  correlation uuid:=gen_random_uuid();
  version integer;
  months integer;
  previous bigint;
begin
  actor:=private.duplicate_actor();
  if p_id is null or p_key is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or p_cents is null or p_cents !~ '^[1-9][0-9]{0,14}$' or p_period is null or extract(day from p_period)<>1
    or p_period not between date '0001-01-01' and date '9999-12-01'
  then raise exception 'Cobrança inválida' using errcode='22023'; end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501'; end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_period,p_cents,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys
    where household_id=actor.household_id and actor_id=actor.id and operation='set_recurrence_charge' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  select * into r from private.recurrences where household_id=actor.household_id and id=p_id;
  if not found then raise exception 'Recorrência indisponível' using errcode='42501'; end if;
  select c.version into version from private.commitments c where c.household_id=r.household_id and c.id=r.id and c.kind='RECURRENCE';
  if not found then raise exception 'Recorrência indisponível' using errcode='42501'; end if;
  if version<>p_version then return private.sync_error('VERSION_CONFLICT','A recorrência mudou. Recarregue os dados.'); end if;
  months:=(extract(year from p_period)::integer-extract(year from r.first_period)::integer)*12
    +extract(month from p_period)::integer-extract(month from r.first_period)::integer;
  if r.kind<>'VARIABLE' or months<0 or months%r.interval_months<>0 or months/r.interval_months>=r.occurrence_count or p_period>r.end_period
    then raise exception 'Competência fora da recorrência variável' using errcode='22023'; end if;
  if exists(select from public.period_closures where household_id=r.household_id and period=p_period and reopened_at is null)
    then return private.sync_error('PERIOD_CLOSED','A competência está fechada.'); end if;

  select cents into previous from private.recurrence_charges where household_id=r.household_id and recurrence_id=r.id and period=p_period;
  insert into private.recurrence_charges(household_id,recurrence_id,period,cents,actor_id)
    values(r.household_id,r.id,p_period,p_cents::bigint,actor.id)
    on conflict(household_id,recurrence_id,period) do update set cents=excluded.cents,actor_id=excluded.actor_id,updated_at=now();
  update private.commitments c set version=c.version+1,updated_at=now() where c.household_id=r.household_id and c.id=r.id
    returning c.version into version;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(r.household_id,actor.id,'recurrence.charge',r.id,jsonb_build_object(
      'before',jsonb_build_object('period',p_period,'cents',previous::text),
      'after',jsonb_build_object('period',p_period,'cents',p_cents)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',r.id),'version',version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(r.household_id,actor.id,'set_recurrence_charge',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Recorrência indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Informe um valor e uma competência válidos para cobrança variável.');
end;$$;
revoke all on function public.create_recurrence(jsonb,uuid),public.set_recurrence_charge(uuid,date,text,integer,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.create_recurrence(jsonb,uuid),public.set_recurrence_charge(uuid,date,text,integer,uuid,text) to authenticated;
