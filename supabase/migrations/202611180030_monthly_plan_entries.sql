create table private.monthly_limits (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  period date not null check(extract(day from period)=1 and period between date '0001-01-01' and date '9999-12-01'),
  category_id uuid not null,
  limit_cents bigint not null check(limit_cents between 0 and 999999999999999),
  version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(household_id,period,category_id),
  foreign key(household_id,category_id) references private.categories(household_id,id)
);
create table private.expected_incomes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  description text not null check(length(btrim(description)) between 3 and 200),
  expected_on date not null check(expected_on between date '0001-01-01' and date '9999-12-31'),
  period date generated always as (make_date(extract(year from expected_on)::integer,extract(month from expected_on)::integer,1)) stored,
  cents bigint not null check(cents between 1 and 999999999999999),
  version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index expected_incomes_by_period on private.expected_incomes(household_id,period,expected_on,id);
alter table private.monthly_limits enable row level security;
alter table private.expected_incomes enable row level security;
create policy monthly_limit_read on private.monthly_limits for select to authenticated using(private.financial_member(household_id));
create policy expected_income_read on private.expected_incomes for select to authenticated using(private.financial_member(household_id));
revoke all on private.monthly_limits,private.expected_incomes from public,anon,authenticated,service_role;
grant select on private.monthly_limits,private.expected_incomes to authenticated;
create view public.monthly_limits_read with(security_invoker=true) as
  select id,household_id,period,category_id,limit_cents::text as limit_cents,version from private.monthly_limits;
create view public.expected_incomes_read with(security_invoker=true) as
  select id,household_id,description,expected_on,cents::text as cents,version,period from private.expected_incomes;
revoke all on public.monthly_limits_read,public.expected_incomes_read from public,anon,authenticated,service_role;
grant select on public.monthly_limits_read,public.expected_incomes_read to authenticated;

create function public.save_monthly_plan_entry(p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  prior_limit private.monthly_limits;
  prior_income private.expected_incomes;
  selected_id uuid;
  category uuid;
  target_period date;
  planned_on date;
  planned_description text;
  mode text;
  amount_cents bigint;
  previous_period date;
  previous_version integer;
  fingerprint text;
  correlation uuid:=gen_random_uuid();
  receipt jsonb;
  before_data jsonb;
  after_data jsonb;
  action_name text;
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or jsonb_typeof(p_payload) is distinct from 'object' or coalesce(p_payload->>'kind','') not in ('LIMIT','INCOME')
    or jsonb_typeof(p_payload->'period') is distinct from 'string' or p_payload->>'period' !~ '^[0-9]{4}-[0-9]{2}-01$'
    or jsonb_typeof(p_payload->'cents') is distinct from 'string' or p_payload->>'cents' !~ '^(0|[1-9][0-9]{0,14})$'
  then raise exception 'Dados do planejamento inválidos' using errcode='22023';end if;

  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys
    where household_id=actor.household_id and actor_id=actor.id and operation='save_monthly_plan_entry' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  mode:=p_payload->>'kind';
  target_period:=(p_payload->>'period')::date;
  amount_cents:=(p_payload->>'cents')::bigint;
  if mode='LIMIT' then
    if jsonb_typeof(p_payload->'categoryId') is distinct from 'string'
      or p_payload-array['kind','period','categoryId','cents']<>'{}'::jsonb
    then raise exception 'Informe a categoria do limite' using errcode='22023';end if;
    category:=(p_payload->>'categoryId')::uuid;
    if not exists(select from private.categories c where c.household_id=actor.household_id and c.id=category
      and not c.archived and c.kind in('CONSUMPTION','UNDECOMPOSED'))
    then raise exception 'Categoria indisponível' using errcode='42501';end if;
    select * into prior_limit from private.monthly_limits r
      where r.household_id=actor.household_id and r.period=target_period and r.category_id=category;
    previous_version:=prior_limit.version;
    action_name:='monthly_plan.limit';
    if found then
      before_data:=jsonb_build_object('kind',mode,'period',prior_limit.period,'categoryId',category,
        'cents',prior_limit.limit_cents::text,'version',prior_limit.version);
    end if;
  else
    if coalesce(jsonb_typeof(p_payload->'id'),'') not in ('string','null')
      or jsonb_typeof(p_payload->'description') is distinct from 'string' or length(btrim(p_payload->>'description')) not between 3 and 200
      or jsonb_typeof(p_payload->'expectedOn') is distinct from 'string' or p_payload->>'expectedOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or amount_cents=0 or p_payload-array['kind','id','period','description','expectedOn','cents']<>'{}'::jsonb
    then raise exception 'Informe data, valor e descrição da receita prevista' using errcode='22023';end if;
    selected_id:=(p_payload->>'id')::uuid;
    planned_on:=(p_payload->>'expectedOn')::date;
    planned_description:=btrim(p_payload->>'description');
    if date_trunc('month',planned_on::timestamp)::date<>target_period then
      raise exception 'Data esperada fora da competência' using errcode='22023';end if;
    action_name:='monthly_plan.expected_income';
    if selected_id is not null then
      select * into prior_income from private.expected_incomes r where r.household_id=actor.household_id and r.id=selected_id;
      if not found then raise exception 'Receita prevista indisponível' using errcode='42501';end if;
      previous_version:=prior_income.version;
      previous_period:=prior_income.period;
      before_data:=jsonb_build_object('kind',mode,'id',selected_id,'period',prior_income.period,
        'description',prior_income.description,'expectedOn',prior_income.expected_on,'cents',prior_income.cents::text,
        'version',prior_income.version);
    end if;
  end if;
  if coalesce(previous_version,0)<>p_version then
    return private.sync_error('VERSION_CONFLICT','O planejamento mudou. Recarregue os dados.');
  end if;
  if exists(select from public.period_closures c where c.household_id=actor.household_id and c.reopened_at is null
      and c.period in(target_period,previous_period))
  then return private.sync_error('PERIOD_CLOSED','A competência do planejamento está fechada.');end if;

  if mode='LIMIT' then
    insert into private.monthly_limits(household_id,period,category_id,limit_cents,version)
      values(actor.household_id,target_period,category,amount_cents,p_version+1)
      on conflict(household_id,period,category_id) do update set limit_cents=excluded.limit_cents,version=excluded.version,updated_at=now()
      returning id into selected_id;
    after_data:=jsonb_build_object('kind',mode,'period',target_period,'categoryId',category,'cents',amount_cents::text,'version',p_version+1);
  else
    if selected_id is null then
      insert into private.expected_incomes(household_id,description,expected_on,cents)
        values(actor.household_id,planned_description,planned_on,amount_cents) returning id into selected_id;
    else
      update private.expected_incomes r set description=planned_description,expected_on=planned_on,
        cents=amount_cents,version=p_version+1,updated_at=now()
        where r.household_id=actor.household_id and r.id=selected_id;
    end if;
    after_data:=jsonb_build_object('kind',mode,'id',selected_id,'period',target_period,'description',planned_description,
      'expectedOn',planned_on,'cents',amount_cents::text,'version',p_version+1);
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,action_name,selected_id,jsonb_build_object('before',before_data,'after',after_data),btrim(p_reason),correlation);
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',selected_id),'version',p_version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'save_monthly_plan_entry',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Categoria ou receita indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when data_exception or check_violation or not_null_violation then
    return private.sync_error('VALIDATION_ERROR','Revise competência, categoria, data e valor do planejamento.');
end;$$;
revoke all on function public.save_monthly_plan_entry(jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.save_monthly_plan_entry(jsonb,integer,uuid,text) to authenticated;
