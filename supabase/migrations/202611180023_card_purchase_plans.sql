alter table private.commitments
  drop constraint commitments_kind_check,
  add column account_id uuid,
  add column contract_date date,
  add column total_cents bigint,
  add column installment_count integer,
  add column first_period date,
  add column first_due_date date,
  add column approval jsonb,
  add foreign key(household_id,account_id) references private.accounts(household_id,id),
  add check (
    (kind='ONE_OFF' and num_nonnulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0)
    or (kind='CARD_PURCHASE' and num_nulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0
      and installment_count between 1 and 1200 and total_cents between installment_count and 999999999999999
      and contract_date between date '0001-01-01' and date '9999-12-31'
      and extract(day from first_period)=1 and first_period between date '0001-01-01' and date '9999-12-01'
      and first_due_date between date '0001-01-01' and date '9999-12-31' and jsonb_typeof(approval)='object')
  );

create table private.card_purchase_occurrences (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  commitment_id uuid not null,
  sequence integer not null check(sequence between 1 and 1200),
  original_obligation_id uuid not null,
  effective_obligation_id uuid not null,
  version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(household_id,id),
  unique(household_id,commitment_id,sequence),
  unique(household_id,original_obligation_id),
  unique(household_id,effective_obligation_id),
  foreign key(household_id,commitment_id) references private.commitments(household_id,id),
  foreign key(household_id,original_obligation_id) references private.obligations(household_id,id),
  foreign key(household_id,effective_obligation_id) references private.obligations(household_id,id)
);
alter table private.card_purchase_occurrences enable row level security;
create policy card_purchase_occurrence_read on private.card_purchase_occurrences for select to authenticated
  using(private.financial_member(household_id));
revoke all on private.card_purchase_occurrences from public,anon,authenticated,service_role;
grant select on private.card_purchase_occurrences to authenticated;

create view public.card_purchase_plans_read with(security_invoker=true) as
  select id,household_id,account_id,description,contract_date,total_cents::text as total_cents,
    installment_count,first_period,first_due_date,approval,version,
    (first_period+make_interval(months=>installment_count-1))::date as last_period,
    (first_due_date+make_interval(months=>installment_count-1))::date as last_due_date,created_at
    from private.commitments where kind='CARD_PURCHASE';
create view public.card_purchase_occurrences_read with(security_invoker=true) as
  select r.id,r.household_id,r.commitment_id,r.sequence,r.original_obligation_id,r.effective_obligation_id,
    r.version,o.period,o.due_date,o.total_cents::text as total_cents,o.snapshot
    from private.card_purchase_occurrences r join private.obligations o
      on o.household_id=r.household_id and o.id=r.effective_obligation_id;
revoke all on public.card_purchase_plans_read,public.card_purchase_occurrences_read from public,anon,authenticated,service_role;
grant select on public.card_purchase_plans_read,public.card_purchase_occurrences_read to authenticated;

create function private.plan_card_purchase(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  allowed text[]:=array['accountId','categoryId','description','contractDate','totalCents','installmentCount','firstPeriod','firstDueDate','responsibility','adoptOccurrences'];
  card private.accounts; category private.categories;
  count_parts integer; amount bigint; contract_date date; contract_period date; first_period date; first_due date;
  approved jsonb; comp jsonb; parts jsonb; weight_a bigint; weight_b bigint;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or (p_payload-allowed)<>'{}'::jsonb or not (p_payload ?& allowed)
    or p_payload->'adoptOccurrences' is distinct from '[]'::jsonb
    or jsonb_typeof(p_payload->'installmentCount') is distinct from 'number'
    or jsonb_typeof(p_payload->'totalCents') is distinct from 'string' or p_payload->>'totalCents' !~ '^[1-9][0-9]{0,14}$'
    or coalesce(p_payload->>'contractDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(p_payload->>'firstPeriod','') !~ '^[0-9]{4}-[0-9]{2}-01$'
    or coalesce(p_payload->>'firstDueDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then raise exception 'Dados do parcelamento inválidos' using errcode='22023'; end if;
  if (p_payload->>'installmentCount')::numeric not between 1 and 1200
    or (p_payload->>'installmentCount')::numeric<>trunc((p_payload->>'installmentCount')::numeric)
    then raise exception 'Quantidade de parcelas inválida' using errcode='22023'; end if;
  count_parts:=(p_payload->>'installmentCount')::numeric::integer;
  amount:=(p_payload->>'totalCents')::bigint;
  contract_date:=(p_payload->>'contractDate')::date;
  contract_period:=date_trunc('month',contract_date)::date;
  first_period:=(p_payload->>'firstPeriod')::date;
  first_due:=(p_payload->>'firstDueDate')::date;
  if amount<count_parts or first_period+make_interval(months=>count_parts-1)>date '9999-12-01'
    or first_due+make_interval(months=>count_parts-1)>date '9999-12-31'
    then raise exception 'Parcelamento fora dos limites' using errcode='22023'; end if;
  select * into card from private.accounts where household_id=p_household and id=(p_payload->>'accountId')::uuid;
  if not found then raise exception 'Conta indisponível' using errcode='42501'; end if;
  select * into category from private.categories where household_id=p_household and id=(p_payload->>'categoryId')::uuid;
  if not found then raise exception 'Categoria indisponível' using errcode='42501'; end if;
  if card.type<>'CREDIT_CARD' or card.currency<>'BRL' or category.archived or category.kind<>'CONSUMPTION'
    then raise exception 'Revise cartão e categoria da compra' using errcode='22023'; end if;
  if exists(select 1 from public.period_closures c where c.household_id=p_household and c.reopened_at is null
      and c.period between first_period and (first_period+make_interval(months=>count_parts-1))::date)
    then raise exception 'Competência fechada' using errcode='P0002'; end if;
  approved:=private.approve_purchase(p_household,jsonb_build_object('description',p_payload->'description','period',contract_period,
    'dueDate',first_due,'total',p_payload->'totalCents','components',jsonb_build_array(jsonb_build_object(
      'description',p_payload->'description','kind','BASE','cents',p_payload->'totalCents','policy',p_payload->'responsibility'))));
  if approved#>>'{components,0,policy,mode}'='INCOME_RATIO' and approved#>>'{incomeBasis,status}' is distinct from 'confirmed'
    then raise exception 'Confirme as rendas do mês da contratação' using errcode='22023'; end if;
  comp:=(approved#>'{components,0}')||jsonb_build_object('categoryId',category.id);
  approved:=jsonb_set(approved,'{components,0}',comp);
  weight_a:=(comp#>>'{snapshot,weights,0}')::bigint;
  weight_b:=(comp#>>'{snapshot,weights,1}')::bigint;
  -- A diferença dos prefixos conserva o rateio contratado e não arredonda cada parcela isoladamente.
  with prefixes as (
    select seq,seq*(amount/count_parts)+greatest(0::bigint,seq-count_parts+amount%count_parts) as cumulative
      from generate_series(1,count_parts) seq
  ), allocations as (
    select seq,cumulative,private.allocate_pair(cumulative,weight_a,weight_b) as weights from prefixes
  ), deltas as (
    select seq,(cumulative-lag(cumulative,1,0::bigint) over w)::text as cents,weights,
      lag(weights,1,array[0,0]::bigint[]) over w as previous from allocations window w as (order by seq)
  ), portions as (
    select seq,cents,jsonb_build_array((weights[1]-previous[1])::text,(weights[2]-previous[2])::text) as shares from deltas
  )
  select jsonb_agg(jsonb_build_object('sequence',seq,'approval',approved||jsonb_build_object(
    'period',(first_period+make_interval(months=>seq-1))::date,'dueDate',(first_due+make_interval(months=>seq-1))::date,
    'contract',jsonb_build_object('kind','CARD_PURCHASE','contractDate',contract_date),'total',cents,'shares',shares,
    'components',jsonb_build_array(comp||jsonb_build_object('cents',cents,'signedCents',cents,'shares',shares,'policy',
      case when comp#>>'{policy,mode}'='CUSTOM_AMOUNT' then jsonb_set(comp->'policy','{amounts}',shares) else comp->'policy' end))))
    order by seq) into parts from portions;
  return (p_payload-'adoptOccurrences')||jsonb_build_object('description',approved->'description','responsibility',comp->'policy',
    'contractPeriod',contract_period,'approval',approved,'occurrences',parts);
end;$$;

create function private.guard_card_purchase_occurrence() returns trigger
language plpgsql security definer set search_path='' as $$
declare installments integer;
begin
  if tg_op='DELETE' then raise exception 'Histórico de parcelas é preservado' using errcode='23514'; end if;
  if tg_op='UPDATE' and (old.id,old.household_id,old.commitment_id,old.sequence,old.original_obligation_id)
    is distinct from (new.id,new.household_id,new.commitment_id,new.sequence,new.original_obligation_id)
    then raise exception 'Identidade original da parcela é imutável' using errcode='23514'; end if;
  select installment_count into installments from private.commitments
    where household_id=new.household_id and id=new.commitment_id and kind='CARD_PURCHASE';
  if installments is null or new.sequence>installments
    then raise exception 'Parcela não pertence ao contrato finito' using errcode='23514'; end if;
  return new;
end;$$;
create trigger guard_card_purchase_occurrence before insert or update or delete on private.card_purchase_occurrences
  for each row execute function private.guard_card_purchase_occurrence();

create function private.check_card_purchase_totals() returns trigger
language plpgsql security definer set search_path='' as $$
declare plan_id uuid; contract private.commitments; actual record;
begin
  if tg_table_name='commitments' then plan_id:=new.id;
  elsif tg_table_name='obligations' then
    select r.commitment_id into plan_id from private.card_purchase_occurrences r
      where r.household_id=new.household_id and r.effective_obligation_id=new.id;
  else plan_id:=new.commitment_id;
  end if;
  select * into contract from private.commitments where id=plan_id and kind='CARD_PURCHASE';
  if not found then return null; end if;
  select count(*) as parts,sum(o.total_cents) as amount,
    sum((o.snapshot#>>'{shares,0}')::bigint) as a,sum((o.snapshot#>>'{shares,1}')::bigint) as b,
    bool_and(o.period=(contract.first_period+make_interval(months=>r.sequence-1))::date
      and o.snapshot->'members'=contract.approval->'members') as periods_and_people
    into actual from private.card_purchase_occurrences r join private.obligations o
      on o.household_id=r.household_id and o.id=r.effective_obligation_id
    where r.household_id=contract.household_id and r.commitment_id=contract.id;
  if actual.parts<>contract.installment_count or actual.amount is distinct from contract.total_cents::numeric
    or actual.a is distinct from (contract.approval#>>'{shares,0}')::numeric
    or actual.b is distinct from (contract.approval#>>'{shares,1}')::numeric or actual.periods_and_people is distinct from true
    then raise exception 'Parcelas não conservam o contrato aprovado' using errcode='23514'; end if;
  return null;
end;$$;
-- O cabeçalho verifica a criação inteira uma vez. Sequências finitas e únicas já limitam inserções posteriores.
create constraint trigger card_purchase_totals after insert or update on private.commitments
  deferrable initially deferred for each row when (new.kind='CARD_PURCHASE') execute function private.check_card_purchase_totals();
create constraint trigger card_purchase_effective_totals after update of effective_obligation_id on private.card_purchase_occurrences
  deferrable initially deferred for each row execute function private.check_card_purchase_totals();
create constraint trigger card_purchase_obligation_totals after update of total_cents,snapshot,period on private.obligations
  deferrable initially deferred for each row execute function private.check_card_purchase_totals();

create function public.preview_card_purchase_plan(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.duplicate_actor();
  return jsonb_build_object('ok',true,'data',private.plan_card_purchase(actor.household_id,p_payload),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Parcelamento indisponível para esta sessão.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Uma competência do parcelamento está fechada.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados e a renda da contratação.');
end;$$;

create function public.create_card_purchase_plan(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members; saved private.operation_keys; fingerprint text; plan jsonb; plan_id uuid;
  part jsonb; purchase jsonb; component jsonb; obligation_id uuid; component_id uuid;
  result jsonb; correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    then raise exception 'Comando inválido' using errcode='22023'; end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501'; end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys
    where household_id=actor.household_id and actor_id=actor.id and operation='create_card_purchase_plan' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    raise exception 'Chave reutilizada' using errcode='P0004';
  end if;
  if p_version<>0 then raise exception 'Versão inicial inválida' using errcode='40001'; end if;
  plan:=private.plan_card_purchase(actor.household_id,p_payload);
  if plan is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001'; end if;

  insert into private.commitments(household_id,kind,description,account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)
    values(actor.household_id,'CARD_PURCHASE',plan->>'description',(plan->>'accountId')::uuid,(plan->>'contractDate')::date,
      (plan->>'totalCents')::bigint,(plan->>'installmentCount')::numeric::integer,(plan->>'firstPeriod')::date,
      (plan->>'firstDueDate')::date,plan->'approval') returning id into plan_id;
  for part in select value from jsonb_array_elements(plan->'occurrences') loop
    purchase:=part->'approval';
    component:=purchase#>'{components,0}';
    insert into private.obligations(household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
      values(actor.household_id,plan_id,(part->>'sequence')::integer,(purchase->>'period')::date,
        (purchase->>'dueDate')::date,(purchase->>'total')::bigint,purchase) returning id into obligation_id;
    insert into private.obligation_components(household_id,obligation_id,position,description,kind,cents,snapshot,category_id)
      values(actor.household_id,obligation_id,1,component->>'description','BASE',(component->>'cents')::bigint,
        component,(component->>'categoryId')::uuid) returning id into component_id;
    insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
      select actor.household_id,component_id,(purchase->'members'->>i)::uuid,(component->'snapshot'->'weights'->>i)::bigint,
        (component->'shares'->>i)::bigint,component->'snapshot' from generate_series(0,1) i;
    insert into private.card_purchase_occurrences(household_id,commitment_id,sequence,original_obligation_id,effective_obligation_id)
      values(actor.household_id,plan_id,(part->>'sequence')::integer,obligation_id,obligation_id);
  end loop;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'card_purchase.create',plan_id,jsonb_build_object('before',null,'after',plan),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',plan_id),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'create_card_purchase_plan',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Parcelamento indisponível para esta sessão.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A contratação mudou. Revise a prévia.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Uma competência do parcelamento está fechada.');
  when assert_failure then return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já representa outra confirmação.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados e a renda da contratação.');
end;$$;
revoke all on function private.plan_card_purchase(uuid,jsonb),private.guard_card_purchase_occurrence(),private.check_card_purchase_totals()
  from public,anon,authenticated,service_role;
revoke all on function public.preview_card_purchase_plan(jsonb),public.create_card_purchase_plan(jsonb,jsonb,integer,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.preview_card_purchase_plan(jsonb),public.create_card_purchase_plan(jsonb,jsonb,integer,uuid,text)
  to authenticated;
