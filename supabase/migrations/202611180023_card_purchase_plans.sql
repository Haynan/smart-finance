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

alter table private.card_purchase_occurrences add column forecast_version integer not null default 1 check(forecast_version>0);
create table private.card_purchase_matches (
  id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id),
  occurrence_id uuid not null,transaction_id uuid not null,obligation_id uuid not null,
  state text not null default 'ACTIVE' check(state in('ACTIVE','RELEASED')),
  approved_basis jsonb not null,created_at timestamptz not null default now(),created_by uuid not null,
  released_at timestamptz,released_by uuid,release_reason text,
  check((state='ACTIVE' and num_nonnulls(released_at,released_by,release_reason)=0)
    or (state='RELEASED' and num_nulls(released_at,released_by,release_reason)=0 and length(btrim(release_reason)) between 3 and 500)),
  foreign key(household_id,occurrence_id) references private.card_purchase_occurrences(household_id,id),
  foreign key(household_id,transaction_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id),
  foreign key(household_id,created_by) references public.household_members(household_id,id),
  foreign key(household_id,released_by) references public.household_members(household_id,id)
);
create unique index card_purchase_active_occurrence on private.card_purchase_matches(household_id,occurrence_id) where state='ACTIVE';
create unique index card_purchase_active_transaction on private.card_purchase_matches(household_id,transaction_id) where state='ACTIVE';
create table private.card_purchase_retirements (
  household_id uuid not null references public.households(id),occurrence_id uuid primary key,obligation_id uuid not null,
  adopted_obligation_id uuid not null, approved_preview jsonb not null,created_by uuid not null,created_at timestamptz not null default now(),
  reason text not null check(length(btrim(reason)) between 3 and 500),unique(household_id,obligation_id),
  foreign key(household_id,occurrence_id) references private.card_purchase_occurrences(household_id,id),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id),
  foreign key(household_id,adopted_obligation_id) references private.obligations(household_id,id),
  foreign key(household_id,created_by) references public.household_members(household_id,id)
);
alter table private.card_purchase_matches enable row level security;
alter table private.card_purchase_retirements enable row level security;
create policy card_purchase_match_read on private.card_purchase_matches for select to authenticated using(private.financial_member(household_id));
create policy card_purchase_retirement_read on private.card_purchase_retirements for select to authenticated using(private.financial_member(household_id));
revoke all on private.card_purchase_matches,private.card_purchase_retirements from public,anon,authenticated,service_role;
grant select on private.card_purchase_matches,private.card_purchase_retirements to authenticated;
create trigger immutable_card_purchase_retirement before update or delete on private.card_purchase_retirements
  for each row execute function private.immutable_audit();
create view private.active_obligations with(security_invoker=true) as select o.* from private.obligations o
  where not exists(select from private.card_purchase_retirements a where a.household_id=o.household_id and a.obligation_id=o.id)
    and not exists(select from private.classification_rule_applications a where a.household_id=o.household_id and a.generated_obligation_id=o.id and a.state='UNDONE');
create or replace view public.obligations_read with(security_invoker=true) as
  select o.id,o.household_id,o.commitment_id,c.description,o.period,o.due_date,o.total_cents::text as total,o.version,o.snapshot,o.created_at,
    card.account_id as card_purchase_account_id
  from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  left join private.card_purchase_occurrences r on r.household_id=o.household_id and r.effective_obligation_id=o.id
  left join private.commitments card on card.household_id=r.household_id and card.id=r.commitment_id;
create or replace view public.obligations_history_read with(security_invoker=true) as
  select o.id,o.household_id,o.commitment_id,c.description,o.period,o.due_date,o.total_cents::text as total,o.version,o.snapshot,o.created_at,
    exists(select from private.classification_rule_applications a where a.household_id=o.household_id and a.generated_obligation_id=o.id and a.state='UNDONE') as cancelled,
    r.occurrence_id as retired_by_occurrence_id,occ.effective_obligation_id as replacement_obligation_id,r.created_by as retired_by,r.created_at as retired_at,r.reason as retirement_reason
  from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  left join private.card_purchase_retirements r on r.household_id=o.household_id and r.obligation_id=o.id
  left join private.card_purchase_occurrences occ on occ.household_id=r.household_id and occ.id=r.occurrence_id;
create view public.card_purchase_matches_read with(security_invoker=true) as select * from private.card_purchase_matches;
create view public.card_purchase_candidates_read with(security_invoker=true) as select c.*,m.occurrence_id as active_occurrence_id
  from public.card_bill_transaction_candidates_read c left join private.card_purchase_matches m
  on m.household_id=c.household_id and m.transaction_id=c.transaction_id and m.state='ACTIVE';
revoke all on private.active_obligations,public.card_purchase_matches_read,public.card_purchase_candidates_read from public,anon,authenticated,service_role;
grant select on private.active_obligations,public.card_purchase_matches_read,public.card_purchase_candidates_read to authenticated;

create function private.card_purchase_source(p_household uuid,p_account uuid,p_id uuid,p_version integer) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare movement private.bank_transactions; basis jsonb;
begin
  select * into movement from private.bank_transactions where household_id=p_household and id=p_id;
  if not found or movement.account_id<>p_account then raise exception 'Origem não pertence ao cartão do plano.' using errcode='42501'; end if;
  if movement.version is distinct from p_version then raise exception 'A versão da compra mudou.' using errcode='40001'; end if;
  if private.effective_transaction_id(p_household,p_id)<>p_id or private.classification_origin_pending(movement)
    or movement.import_undone_at is not null or movement.cents is null or movement.cents<=0 or movement.direction<>'OUT'
    or movement.economic_type not in('UNCLASSIFIED','EXPENSE','FEE') then
    raise exception 'Resolva a identidade ou confirme o valor em BRL da compra.' using errcode='22023'; end if;
  if exists(select from public.period_closures where household_id=p_household and period=movement.period and reopened_at is null)
    then raise exception 'Competência da origem fechada.' using errcode='P0002'; end if;
  basis:=private.card_bill_transaction_basis(p_household,p_id);
  if basis is null or jsonb_array_length(basis->'obligations')>1 then raise exception 'O movimento precisa identificar uma única compra.' using errcode='22023'; end if;
  return basis;
end;$$;

create function private.card_purchase_free(r private.card_purchase_occurrences,o private.obligations) returns boolean
language sql stable security invoker set search_path='' as $$
  select o.commitment_id=r.commitment_id and r.original_obligation_id=o.id and r.effective_obligation_id=o.id and o.version=r.forecast_version
    and not exists(select from private.transaction_obligation_links l where l.household_id=r.household_id and l.obligation_id=o.id)
    and not exists(select from private.payment_allocations a where a.household_id=r.household_id and a.obligation_id=o.id)
    and not exists(select from private.classification_rule_applications a where a.household_id=r.household_id and a.generated_obligation_id=o.id)
    and not exists(select from private.card_purchase_matches m where m.household_id=r.household_id and m.occurrence_id=r.id and m.state='ACTIVE')
    and not exists(select from public.period_closures c where c.household_id=r.household_id and c.period=o.period and c.reopened_at is null);$$;

create function private.card_purchase_obligation(o private.obligations) returns jsonb language sql immutable strict security invoker set search_path='' as $$
  select jsonb_build_object('id',o.id,'version',o.version,'approval',o.snapshot);$$;

create function private.card_purchase_compatible(p_household uuid,p_occurrence uuid,p_reference jsonb,p_source jsonb) returns private.obligations
language plpgsql stable security invoker set search_path='' as $$
declare o private.obligations;
begin
  if p_source->>'cents' is distinct from p_reference->>'total' then raise exception 'Valor previsto % e valor importado % em centavos.',p_reference->>'total',p_source->>'cents' using errcode='22023'; end if;
  if jsonb_array_length(p_source->'obligations')=0 then return null; end if;
  select * into o from private.active_obligations where household_id=p_household and id=(p_source#>>'{obligations,0,id}')::uuid;
  if not found or o.period::text<>p_reference->>'period' or o.total_cents::text<>p_reference->>'total'
    or o.snapshot->'members' is distinct from p_reference->'members' or p_source#>>'{obligations,0,cents}' is distinct from p_source->>'cents'
    then raise exception 'O valor, a competência, os integrantes ou o vínculo da obrigação divergem da parcela.' using errcode='22023'; end if;
  if exists(select from private.card_purchase_occurrences r where r.household_id=p_household and r.effective_obligation_id=o.id and r.id is distinct from p_occurrence)
    then raise exception 'A obrigação já pertence a outra ocorrência. A associação isolada não pode movê-la.' using errcode='22023'; end if;
  return o;
end;$$;

create function private.plan_card_purchase(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  allowed text[]:=array['accountId','categoryId','description','contractDate','totalCents','installmentCount','firstPeriod','firstDueDate','responsibility','adoptOccurrences'];
  card private.accounts; category private.categories;
  count_parts integer; amount bigint; contract_date date; contract_period date; first_period date; first_due date;
  adopted jsonb:='[]'; adoption jsonb; source jsonb; actual private.obligations; item_number integer; used integer[]:='{}';
  approved jsonb; comp jsonb; parts jsonb; weight_a bigint; weight_b bigint;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or (p_payload-allowed)<>'{}'::jsonb or not (p_payload ?& allowed)
    or jsonb_typeof(p_payload->'adoptOccurrences') is distinct from 'array'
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
  if jsonb_array_length(p_payload->'adoptOccurrences')>count_parts then raise exception 'Adoções excedem o número de parcelas.' using errcode='22023'; end if;
  for adoption in select value from jsonb_array_elements(p_payload->'adoptOccurrences') loop
    if jsonb_typeof(adoption) is distinct from 'object' or (adoption-array['number','transactionId','transactionVersion','obligationId','obligationVersion'])<>'{}'::jsonb
      or not (adoption ?& array['number','transactionId','transactionVersion','obligationId','obligationVersion'])
      or jsonb_typeof(adoption->'number') is distinct from 'number' or (adoption->>'number') !~ '^[1-9][0-9]*$'
      or jsonb_typeof(adoption->'transactionVersion') is distinct from 'number' or (adoption->>'transactionVersion') !~ '^[1-9][0-9]*$'
      or jsonb_typeof(adoption->'obligationVersion') is distinct from 'number' or (adoption->>'obligationVersion') !~ '^[1-9][0-9]*$'
      then raise exception 'Adoção inválida.' using errcode='22023'; end if;
    item_number:=(adoption->>'number')::integer;
    if item_number>count_parts or item_number=any(used) then raise exception 'Numeração repetida ou fora do plano.' using errcode='22023'; end if;
    used:=array_append(used,item_number);
    source:=private.card_purchase_source(p_household,card.id,(adoption->>'transactionId')::uuid,(adoption->>'transactionVersion')::integer);
    actual:=private.card_purchase_compatible(p_household,null,parts->(item_number-1)->'approval',source);
    if actual.id is null or actual.id is distinct from (adoption->>'obligationId')::uuid or actual.version is distinct from (adoption->>'obligationVersion')::integer
      then raise exception 'A classificação escolhida mudou.' using errcode='40001'; end if;
    if actual.snapshot->'shares' is distinct from parts->(item_number-1)->'approval'->'shares'
      then raise exception 'Os shares da classificação divergem da parcela na contratação.' using errcode='22023'; end if;
    if exists(select from jsonb_array_elements(adopted) a where a->>'obligationId'=actual.id::text or a->>'transactionId'=source->>'transactionId')
      then raise exception 'Uma compra só pode ser adotada uma vez.' using errcode='22023'; end if;
    adopted:=adopted||jsonb_build_array(adoption||jsonb_build_object('approval',actual.snapshot,'transaction',source));
  end loop;
  return case when adopted='[]' then '{}'::jsonb else jsonb_build_object('adoptOccurrences',adopted) end||(p_payload-'adoptOccurrences')||jsonb_build_object('description',approved->'description','responsibility',comp->'policy',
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
      and o.snapshot->'members' is not distinct from contract.approval->'members'
      and o.total_cents=contract.total_cents/contract.installment_count+
        case when r.sequence>contract.installment_count-contract.total_cents%contract.installment_count then 1 else 0 end
      and (o.commitment_id<>contract.id or (
        o.due_date=(contract.first_due_date+make_interval(months=>r.sequence-1))::date
        and o.snapshot->'contract' is not distinct from jsonb_build_object('kind','CARD_PURCHASE','contractDate',contract.contract_date)
        and o.snapshot->'incomeBasis' is not distinct from contract.approval->'incomeBasis'
        and o.snapshot#>'{components,0,categoryId}' is not distinct from contract.approval#>'{components,0,categoryId}'))) as periods_and_people
    into actual from private.card_purchase_occurrences r join private.obligations o
      on o.household_id=r.household_id and o.id=r.effective_obligation_id
    where r.household_id=contract.household_id and r.commitment_id=contract.id;
  if actual.parts<>contract.installment_count or actual.amount is distinct from contract.total_cents::numeric
    or actual.a is distinct from (contract.approval#>>'{shares,0}')::numeric
    or actual.b is distinct from (contract.approval#>>'{shares,1}')::numeric or actual.periods_and_people is distinct from true
    then raise exception 'Parcelas não conservam o contrato aprovado' using errcode='23514'; end if;
  return null;
end;$$;

create function private.freeze_card_purchase_contract() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if (old.id,old.household_id,old.kind,old.description,old.account_id,old.contract_date,old.total_cents,old.installment_count,old.first_period,old.first_due_date,old.approval)
    is distinct from (new.id,new.household_id,new.kind,new.description,new.account_id,new.contract_date,new.total_cents,new.installment_count,new.first_period,new.first_due_date,new.approval)
    then raise exception 'A contratação confirmada deve permanecer imutável.' using errcode='23514'; end if;
  return new;
end;$$;
create trigger freeze_card_purchase_contract before update on private.commitments for each row when(old.kind='CARD_PURCHASE' or new.kind='CARD_PURCHASE')
  execute function private.freeze_card_purchase_contract();
revoke all on function private.freeze_card_purchase_contract() from public,anon,authenticated,service_role;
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
  adopted jsonb; occurrence_id uuid; part jsonb; purchase jsonb; component jsonb; obligation_id uuid; component_id uuid;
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
    select a into adopted from jsonb_array_elements(plan->'adoptOccurrences') a where a->'number'=part->'sequence';
    if adopted is not null then
      obligation_id:=(adopted->>'obligationId')::uuid;
      insert into private.card_purchase_occurrences(household_id,commitment_id,sequence,original_obligation_id,effective_obligation_id)
        values(actor.household_id,plan_id,(part->>'sequence')::integer,obligation_id,obligation_id) returning id into occurrence_id;
      insert into private.card_purchase_matches(household_id,occurrence_id,transaction_id,obligation_id,approved_basis,created_by)
        values(actor.household_id,occurrence_id,(adopted->>'transactionId')::uuid,obligation_id,adopted,actor.id);
      continue;
    end if;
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

create function private.plan_card_purchase_match(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  keys text[]:=array['occurrenceId','transactionId','transactionVersion','decision'];
  r private.card_purchase_occurrences; plan private.commitments; f private.obligations; actual private.obligations;
  source jsonb; active_id uuid; changes jsonb:='[]'; diff_a bigint:=0; diff_b bigint:=0; candidates jsonb; item jsonb;
  remaining_a bigint;remaining_b bigint; cumulative bigint:=0; previous bigint[]:=array[0,0]::bigint[]; next_shares bigint[]; shares jsonb;
  revised jsonb;component jsonb;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or p_payload-keys<>'{}'::jsonb or not(p_payload ?& keys)
    or coalesce(p_payload->>'decision','') not in('CONFIRM_MATCH','ADOPT_EXISTING_AND_REPLAN_OPEN')
    or jsonb_typeof(p_payload->'transactionVersion') is distinct from 'number' or (p_payload->>'transactionVersion') !~ '^[1-9][0-9]*$'
    then raise exception 'Selecione a ocorrência e o movimento com suas versões.' using errcode='22023'; end if;
  select * into r from private.card_purchase_occurrences where household_id=p_household and id=(p_payload->>'occurrenceId')::uuid;
  if not found then raise exception 'Parcela indisponível.' using errcode='42501'; end if;
  select * into plan from private.commitments where household_id=p_household and id=r.commitment_id;
  select * into strict f from private.active_obligations where household_id=p_household and id=r.effective_obligation_id;
  if exists(select from public.period_closures where household_id=p_household and period=f.period and reopened_at is null)
    then raise exception 'Competência da obrigação fechada.' using errcode='P0002'; end if;
  source:=private.card_purchase_source(p_household,plan.account_id,(p_payload->>'transactionId')::uuid,(p_payload->>'transactionVersion')::integer);
  if exists(select from private.card_purchase_matches m where m.household_id=p_household and m.transaction_id=(p_payload->>'transactionId')::uuid
      and m.state='ACTIVE' and m.occurrence_id<>r.id) then raise exception 'A evidência pertence a outra ocorrência.' using errcode='22023'; end if;
  select m.id into active_id from private.card_purchase_matches m where m.household_id=p_household and m.occurrence_id=r.id and m.state='ACTIVE';
  actual:=private.card_purchase_compatible(p_household,r.id,f.snapshot,source);
  if actual.id is null then
    if source->>'economicType'<>'UNCLASSIFIED' or exists(select from private.active_transaction_obligation_links l where l.household_id=p_household
        and l.obligation_id=f.id and l.transaction_id<>(p_payload->>'transactionId')::uuid)
      then raise exception 'A obrigação já possui outro movimento financeiro. Confira as identidades.' using errcode='22023'; end if;
    if date_trunc('month',(source->>'date')::date)::date<>f.period then raise exception 'A competência da origem não corresponde à parcela.' using errcode='22023'; end if;
  elsif actual.id<>f.id then
    if f.commitment_id=plan.id and not private.card_purchase_free(r,f) then raise exception 'A previsão já foi vinculada, financiada ou alterada.' using errcode='22023'; end if;
    diff_a:=(actual.snapshot#>>'{shares,0}')::bigint-(f.snapshot#>>'{shares,0}')::bigint;
    diff_b:=(actual.snapshot#>>'{shares,1}')::bigint-(f.snapshot#>>'{shares,1}')::bigint;
    if diff_a<>0 or diff_b<>0 then
      if p_payload->>'decision'<>'ADOPT_EXISTING_AND_REPLAN_OPEN' then raise exception 'Diferença A % e B % centavos. Confira a recomposição das parcelas futuras.',diff_a,diff_b using errcode='22023'; end if;
      select coalesce(jsonb_agg(jsonb_build_object('occurrenceId',q.id,'occurrenceVersion',q.version,'sequence',q.sequence,
        'obligationId',o.id,'obligationVersion',o.version,'before',o.snapshot) order by q.sequence),'[]'),
        coalesce(sum((o.snapshot#>>'{shares,0}')::bigint),0)-diff_a,coalesce(sum((o.snapshot#>>'{shares,1}')::bigint),0)-diff_b
        into candidates,remaining_a,remaining_b
        from private.card_purchase_occurrences q join private.obligations o on o.household_id=q.household_id and o.id=q.effective_obligation_id
        where q.household_id=r.household_id and q.commitment_id=r.commitment_id and q.sequence>r.sequence and private.card_purchase_free(q,o);
      if candidates='[]' or remaining_a<0 or remaining_b<0 then raise exception 'Diferença A % e B % centavos. Sem saldo futuro livre para recompor.',diff_a,diff_b using errcode='22023'; end if;
      for item in select value from jsonb_array_elements(candidates) loop
        revised:=item->'before'; cumulative:=cumulative+(revised->>'total')::bigint;
        next_shares:=private.allocate_pair(cumulative,remaining_a,remaining_b);
        shares:=jsonb_build_array((next_shares[1]-previous[1])::text,(next_shares[2]-previous[2])::text); previous:=next_shares;
        if shares is distinct from revised->'shares' then
          component:=(revised#>'{components,0}')||jsonb_build_object('shares',shares,'policy',jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',shares),
            'snapshot',jsonb_build_object('mode','CUSTOM_AMOUNT','weights',jsonb_build_array(remaining_a::text,remaining_b::text)));
          revised:=revised||jsonb_build_object('components',jsonb_build_array(component),'shares',shares);
        end if;
        changes:=changes||jsonb_build_array(item||jsonb_build_object('after',revised));
      end loop;
    end if;
  end if;
  return p_payload||jsonb_build_object('occurrenceVersion',r.version,'planId',plan.id,'planVersion',plan.version,'transaction',source,
    'forecast',private.card_purchase_obligation(f),'existing',case when actual.id is not null then private.card_purchase_obligation(actual) end,
    'difference',jsonb_build_array(diff_a::text,diff_b::text),'replacements',changes,'activeMatchId',active_id);
end;$$;

create function private.plan_release_card_purchase_match(p_household uuid,p_match_id uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare m private.card_purchase_matches; r private.card_purchase_occurrences; o private.obligations; source jsonb;
begin
  select * into m from private.card_purchase_matches where household_id=p_household and id=p_match_id;
  if not found then raise exception 'Evidência indisponível.' using errcode='42501'; end if;
  if m.state<>'ACTIVE' then raise exception 'A evidência já foi liberada.' using errcode='40001'; end if;
  select * into strict r from private.card_purchase_occurrences where household_id=p_household and id=m.occurrence_id;
  select * into strict o from private.obligations where household_id=p_household and id=r.effective_obligation_id;
  source:=private.card_bill_transaction_basis(p_household,m.transaction_id);
  if exists(select from public.period_closures where household_id=p_household and reopened_at is null
    and period in(o.period,date_trunc('month',(source->>'date')::date)::date)) then raise exception 'Competência da evidência fechada.' using errcode='P0002'; end if;
  return jsonb_build_object('matchId',m.id,'occurrenceId',r.id,'occurrenceVersion',r.version,'transactionId',m.transaction_id,
    'obligationId',o.id,'transaction',source,'forecast',private.card_purchase_obligation(o));
end;$$;

create function private.persist_card_purchase_match(p_actor public.household_members,p_plan jsonb,p_reason text,p_correlation uuid) returns uuid
language plpgsql security invoker set search_path='' as $$
declare r private.card_purchase_occurrences; target uuid; entry jsonb; revised jsonb; component jsonb; comp_id uuid; classification jsonb; id_match uuid;
begin
  select * into strict r from private.card_purchase_occurrences where household_id=p_actor.household_id and id=(p_plan->>'occurrenceId')::uuid;
  target:=coalesce((p_plan#>>'{existing,id}')::uuid,r.effective_obligation_id);
  if p_plan->>'activeMatchId' is not null then
    update private.card_purchase_matches set state='RELEASED',released_by=p_actor.id,released_at=clock_timestamp(),release_reason=btrim(p_reason)
      where household_id=p_actor.household_id and id=(p_plan->>'activeMatchId')::uuid and state='ACTIVE';
  end if;
  if p_plan->>'existing' is null then
    classification:=jsonb_build_object('economicType','EXPENSE','categoryId',p_plan#>'{forecast,approval,components,0,categoryId}','operatorId',null,
      'records',jsonb_build_array(jsonb_build_object('id',p_plan->'transactionId','version',p_plan->'transactionVersion',
        'obligationId',target,'obligationVersion',p_plan#>'{forecast,version}','purchase',null)));
    perform private.persist_transaction_classification(p_actor,private.plan_transaction_classification(p_actor.household_id,classification),p_reason,p_correlation);
  elsif r.effective_obligation_id<>target and exists(select from private.obligations where household_id=r.household_id and id=r.effective_obligation_id and commitment_id=r.commitment_id) then
    insert into private.card_purchase_retirements(household_id,occurrence_id,obligation_id,adopted_obligation_id,approved_preview,created_by,reason)
      values(r.household_id,r.id,r.effective_obligation_id,target,p_plan,p_actor.id,btrim(p_reason));
  end if;
  for entry in select value from jsonb_array_elements(p_plan->'replacements') where value->'after' is distinct from value->'before' loop
    revised:=entry->'after'; component:=revised#>'{components,0}';
    update private.obligations set snapshot=revised,version=version+1,updated_at=clock_timestamp()
      where household_id=r.household_id and id=(entry->>'obligationId')::uuid;
    update private.obligation_components set snapshot=component where household_id=r.household_id and obligation_id=(entry->>'obligationId')::uuid
      and position=1 returning id into strict comp_id;
    update private.component_shares s set cents=(component->'shares'->>i)::bigint,weight=(component->'snapshot'->'weights'->>i)::bigint,snapshot=component->'snapshot'
      from generate_series(0,1) i where s.household_id=r.household_id and s.component_id=comp_id and s.member_id=(revised->'members'->>i)::uuid;
    update private.card_purchase_occurrences set version=version+1,forecast_version=(entry->>'obligationVersion')::integer+1,updated_at=clock_timestamp()
      where household_id=r.household_id and id=(entry->>'occurrenceId')::uuid;
  end loop;
  update private.card_purchase_occurrences set effective_obligation_id=target,version=version+1,updated_at=clock_timestamp() where household_id=r.household_id and id=r.id;
  insert into private.card_purchase_matches(household_id,occurrence_id,transaction_id,obligation_id,approved_basis,created_by)
    values(r.household_id,r.id,(p_plan->>'transactionId')::uuid,target,p_plan,p_actor.id) returning id into id_match;
  return id_match;
end;$$;

create function private.card_purchase_match_command(p_operation text,p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text,p_save boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare actor public.household_members; prior private.operation_keys; fingerprint text; preview jsonb; match_id uuid; occurrence_id uuid;
  correlation uuid:=gen_random_uuid(); result jsonb;
begin
  actor:=private.duplicate_actor();
  if p_save then
    if p_key is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
      then raise exception 'Informe a versão e um motivo para a confirmação.' using errcode='22023'; end if;
    perform 1 from public.households where id=actor.household_id for update;
    if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501'; end if;
    fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
    select * into prior from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id and k.operation=p_operation and k.key=p_key;
    if found then
      if prior.payload_hash=fingerprint then return prior.result; end if;
      raise exception 'Chave reutilizada.' using errcode='P0004';
    end if;
  end if;
  if p_operation='card_purchase.match' then preview:=private.plan_card_purchase_match(actor.household_id,p_payload);
  else preview:=private.plan_release_card_purchase_match(actor.household_id,(p_payload->>'matchId')::uuid);
  end if;
  if not p_save then return jsonb_build_object('ok',true,'data',preview,'version',(preview->>'occurrenceVersion')::integer,'correlationId',correlation); end if;
  if preview is distinct from p_preview or p_version is distinct from (preview->>'occurrenceVersion')::integer then
    raise exception 'Prévia ou versão alterada.' using errcode='40001'; end if;
  occurrence_id:=(preview->>'occurrenceId')::uuid;
  if p_operation='card_purchase.match' then match_id:=private.persist_card_purchase_match(actor,preview,p_reason,correlation);
  else
    match_id:=(preview->>'matchId')::uuid;
    update private.card_purchase_matches set state='RELEASED',released_by=actor.id,released_at=clock_timestamp(),release_reason=btrim(p_reason)
      where household_id=actor.household_id and id=match_id and state='ACTIVE';
    update private.card_purchase_occurrences set version=version+1,updated_at=clock_timestamp() where household_id=actor.household_id and id=occurrence_id;
  end if;
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',match_id,'occurrenceId',occurrence_id),'version',p_version+1,'correlationId',correlation);
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,p_operation,occurrence_id,jsonb_build_object('before',preview,'after',result->'data'),btrim(p_reason),correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,p_operation,p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Parcela ou origem indisponível para esta sessão.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A parcela ou a evidência mudou. Revise a prévia.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Uma competência afetada está fechada.');
  when assert_failure then return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já representa outra confirmação.');
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da parcela e a evidência.');
end;$$;
create function public.preview_card_purchase_match(p_payload jsonb) returns jsonb language sql security definer set search_path='' as $$
  select private.card_purchase_match_command('card_purchase.match',p_payload,null,null,null,null,false);$$;
create function public.save_card_purchase_match(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language sql security definer set search_path='' as $$select private.card_purchase_match_command('card_purchase.match',p_payload,p_preview,p_version,p_key,p_reason,true);$$;
create function public.preview_release_card_purchase_match(p_match_id uuid) returns jsonb language sql security definer set search_path='' as $$
  select private.card_purchase_match_command('card_purchase.release',jsonb_build_object('matchId',p_match_id),null,null,null,null,false);$$;
create function public.release_card_purchase_match(p_match_id uuid,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language sql security definer set search_path='' as $$
  select private.card_purchase_match_command('card_purchase.release',jsonb_build_object('matchId',p_match_id),p_preview,p_version,p_key,p_reason,true);$$;
revoke all on function private.card_purchase_source(uuid,uuid,uuid,integer),private.card_purchase_compatible(uuid,uuid,jsonb,jsonb),
  private.card_purchase_free(private.card_purchase_occurrences,private.obligations),private.card_purchase_obligation(private.obligations),
  private.plan_card_purchase_match(uuid,jsonb),private.plan_release_card_purchase_match(uuid,uuid),
  private.persist_card_purchase_match(public.household_members,jsonb,text,uuid),
  private.card_purchase_match_command(text,jsonb,jsonb,integer,uuid,text,boolean) from public,anon,authenticated,service_role;
revoke all on function public.preview_card_purchase_match(jsonb),public.save_card_purchase_match(jsonb,jsonb,integer,uuid,text),
  public.preview_release_card_purchase_match(uuid),public.release_card_purchase_match(uuid,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.preview_card_purchase_match(jsonb),public.save_card_purchase_match(jsonb,jsonb,integer,uuid,text),
  public.preview_release_card_purchase_match(uuid),public.release_card_purchase_match(uuid,jsonb,integer,uuid,text) to authenticated;

create function private.card_purchase_account(p_household uuid,p_obligation uuid) returns uuid
language sql stable security invoker set search_path='' as $$
  select c.account_id from private.card_purchase_occurrences r
  join private.commitments c on c.household_id=r.household_id and c.id=r.commitment_id
  where r.household_id=p_household and r.effective_obligation_id=p_obligation;
$$;
revoke all on function private.card_purchase_account(uuid,uuid) from public,anon,authenticated,service_role;

create function private.guard_retired_card_obligation() returns trigger language plpgsql security definer set search_path='' as $$
declare ids uuid[];
begin
  if tg_table_name='obligations' then ids:=array[old.id];
  elsif tg_table_name='component_shares' then
    select array_agg(c.obligation_id) into ids from private.obligation_components c
      where c.id in(case when tg_op<>'INSERT' then old.component_id end,case when tg_op<>'DELETE' then new.component_id end);
  else ids:=array[case when tg_op<>'INSERT' then old.obligation_id end,case when tg_op<>'DELETE' then new.obligation_id end];
  end if;
  if exists(select from private.card_purchase_retirements a where a.obligation_id=any(ids)) then
    raise exception 'Previsão aposentada: consulte a obrigação efetiva do plano.' using errcode='23514'; end if;
  if tg_table_name='transaction_obligation_links' and tg_op<>'DELETE' then
    if private.card_purchase_account(new.household_id,new.obligation_id) <>
      (select t.account_id from private.bank_transactions t where t.household_id=new.household_id and t.id=new.transaction_id)
      then raise exception 'A parcela pertence a outro cartão.' using errcode='23514'; end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;$$;
create trigger guard_retired_obligation before update or delete on private.obligations for each row execute function private.guard_retired_card_obligation();
create trigger guard_retired_component before insert or update or delete on private.obligation_components for each row execute function private.guard_retired_card_obligation();
create trigger guard_retired_shares before insert or update or delete on private.component_shares for each row execute function private.guard_retired_card_obligation();
create trigger guard_retired_link before insert or update or delete on private.transaction_obligation_links for each row execute function private.guard_retired_card_obligation();
create trigger guard_retired_allocation before insert or update or delete on private.payment_allocations for each row execute function private.guard_retired_card_obligation();

create function private.check_card_purchase_retirement() returns trigger language plpgsql security definer set search_path='' as $$
declare r private.card_purchase_occurrences; o private.obligations;
begin
  select * into strict r from private.card_purchase_occurrences where household_id=new.household_id and id=new.occurrence_id;
  select * into strict o from private.obligations where household_id=new.household_id and id=new.obligation_id;
  if tg_when='BEFORE' then
    if not private.card_purchase_free(r,o) or new.adopted_obligation_id=o.id then raise exception 'A previsão não está livre.' using errcode='23514'; end if;
  elsif r.effective_obligation_id=o.id then raise exception 'Aposentadoria sem substituição efetiva.' using errcode='23514'; end if;
  return new;
end;$$;
create trigger guard_card_purchase_retirement before insert on private.card_purchase_retirements for each row execute function private.check_card_purchase_retirement();
create constraint trigger effective_card_purchase_retirement after insert on private.card_purchase_retirements
  deferrable initially deferred for each row execute function private.check_card_purchase_retirement();
create function private.guard_card_purchase_match_history() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='DELETE' or old.state<>'ACTIVE' or new.state<>'RELEASED'
    or (old.id,old.household_id,old.occurrence_id,old.transaction_id,old.obligation_id,old.approved_basis,old.created_by,old.created_at)
    is distinct from (new.id,new.household_id,new.occurrence_id,new.transaction_id,new.obligation_id,new.approved_basis,new.created_by,new.created_at)
    then raise exception 'A evidência permite somente liberação auditada.' using errcode='23514'; end if;
  return new;
end;$$;
create trigger guard_card_purchase_match_history before update or delete on private.card_purchase_matches for each row execute function private.guard_card_purchase_match_history();

alter function private.plan_transaction_classification(uuid,jsonb) rename to plan_transaction_classification_before_card_purchases;
create function private.plan_transaction_classification(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare approved jsonb;
begin
  approved:=private.plan_transaction_classification_before_card_purchases(p_household,p_payload);
  if exists(select from jsonb_array_elements(approved->'records') item join private.card_purchase_retirements r
    on r.household_id=p_household and r.obligation_id=(item->>'obligationId')::uuid) then
    raise exception 'A previsão foi aposentada. Selecione a obrigação efetiva da parcela.' using errcode='22023'; end if;
  if exists(select from jsonb_array_elements(approved->'records') item
    join private.bank_transactions t on t.household_id=p_household and t.id=(item->>'id')::uuid
    where private.card_purchase_account(p_household,(item->>'obligationId')::uuid)<>t.account_id)
    then raise exception 'A parcela pertence a outro cartão.' using errcode='22023'; end if;
  return approved;
end;$$;
alter function private.approve_manual_entry(uuid,jsonb) rename to approve_manual_entry_before_card_purchases;
create function private.approve_manual_entry(p_household uuid,p_payload jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare approved jsonb;
begin
  approved:=private.approve_manual_entry_before_card_purchases(p_household,p_payload);
  if exists(select from private.card_purchase_retirements where household_id=p_household and obligation_id=(approved->>'obligationId')::uuid) then
    raise exception 'A previsão foi aposentada. Selecione a obrigação efetiva da parcela.' using errcode='22023'; end if;
  if private.card_purchase_account(p_household,(approved->>'obligationId')::uuid)<>(approved->>'accountId')::uuid
    then raise exception 'A parcela pertence a outro cartão.' using errcode='22023'; end if;
  return approved;
end;$$;
alter function private.plan_payment(uuid,jsonb) rename to plan_payment_before_card_purchases;
create function private.plan_payment(p_household uuid,p_payload jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
begin
  if exists(select from private.transaction_obligation_links l join private.card_purchase_retirements r on r.household_id=l.household_id and r.obligation_id=l.obligation_id
    where l.household_id=p_household and l.transaction_id=(p_payload->>'transactionId')::uuid) then raise exception 'Previsão aposentada não recebe financiamento.' using errcode='22023'; end if;
  return private.plan_payment_before_card_purchases(p_household,p_payload);
end;$$;
alter function private.duplicate_block(uuid,uuid,uuid,boolean) rename to duplicate_block_before_card_purchases;
create function private.duplicate_block(p_household uuid,p_canonical uuid,p_shadow uuid,p_reversal boolean default false) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if exists(select from private.card_purchase_matches m where m.household_id=p_household and m.state='ACTIVE'
    and m.transaction_id in(select id from private.identity_group(p_household,p_canonical) union select id from private.identity_group(p_household,p_shadow))) then
    return jsonb_build_object('code','VALIDATION_ERROR','reason','Libere a evidência da parcela antes de alterar a identidade da compra.'); end if;
  return private.duplicate_block_before_card_purchases(p_household,p_canonical,p_shadow,p_reversal);
end;$$;
alter function private.file_undo_preview(uuid,uuid) rename to file_undo_preview_before_card_purchases;
create function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare preview jsonb;
begin
  preview:=private.file_undo_preview_before_card_purchases(p_household,p_batch);
  if preview#>>'{blocked,code}' is distinct from 'PERIOD_CLOSED' and exists(select from private.bank_transactions t
    join private.card_purchase_matches m on m.household_id=t.household_id and m.transaction_id=t.id and m.state='ACTIVE'
    where t.household_id=p_household and t.import_batch_id=p_batch and t.import_undone_at is null) then
    return jsonb_set(preview,'{blocked}',jsonb_build_object('code','VALIDATION_ERROR','reason','A parcela tem evidência ativa e vínculo financeiro. Liberar evidência preserva a classificação.')); end if;
  return preview;
end;$$;
alter function private.rule_undo_preview(uuid,uuid) rename to rule_undo_preview_before_card_purchases;
create function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  if exists(select from private.classification_rule_applications a join private.card_purchase_occurrences r on r.household_id=a.household_id and r.effective_obligation_id=a.generated_obligation_id
    where a.household_id=p_household and a.id=p_id and a.state='APPLIED') then raise exception 'A obrigação efetiva ainda pertence ao plano parcelado.' using errcode='22023'; end if;
  return private.rule_undo_preview_before_card_purchases(p_household,p_id);
end;$$;
revoke all on function private.guard_retired_card_obligation(),private.guard_card_purchase_match_history(),private.check_card_purchase_retirement(),
  private.plan_transaction_classification(uuid,jsonb),private.approve_manual_entry(uuid,jsonb),private.plan_payment(uuid,jsonb),
  private.duplicate_block(uuid,uuid,uuid,boolean),private.file_undo_preview(uuid,uuid),private.rule_undo_preview(uuid,uuid)
  from public,anon,authenticated,service_role;

create or replace function private.evaluate_classification_rules(p_household uuid,p_ids uuid[]) returns void
language plpgsql security invoker set search_path='' as $$
declare movement private.bank_transactions;rule private.classification_rules;actor public.household_members;movement_id uuid;candidates jsonb;payload jsonb;approved jsonb;persisted jsonb;item jsonb;reason text;correlation uuid;
begin
  for movement_id in select distinct unnest(p_ids) loop
    select t.* into movement from private.bank_transactions t where t.household_id=p_household and t.id=movement_id and t.rules_evaluated_at is null for update;
    if not found then continue;end if;
    update private.bank_transactions t set rules_evaluated_at=clock_timestamp() where t.id=movement.id;
    if private.effective_transaction_id(p_household,movement.id)<>movement.id then continue;end if;
    if movement.review_state<>'UNREVIEWED' or movement.economic_type<>'UNCLASSIFIED' then continue;end if;
    candidates:=private.classification_rule_candidates(p_household,movement);
    if jsonb_array_length(candidates)=0 then continue;end if;
    reason:='SUGGESTION';rule:=null;
    if jsonb_array_length(candidates)>1 then reason:='TIE';
    else select r.* into rule from private.classification_rules r where r.id=(candidates->0->>'id')::uuid;end if;
    if private.classification_origin_pending(movement) then reason:='ORIGIN_REVIEW';end if;
    if reason='SUGGESTION' and rule.mode='AUTO' and rule.classification->>'economicType' in('EXPENSE','FEE')
      and movement.direction='OUT' and exists(select from private.card_purchase_occurrences r join private.commitments p
        on p.household_id=r.household_id and p.id=r.commitment_id join private.obligations o on o.household_id=r.household_id and o.id=r.effective_obligation_id
        where p.household_id=p_household and p.account_id=movement.account_id and o.total_cents=movement.cents and
          (o.period=movement.period or exists(select from private.external_transaction_refs e where e.household_id=p_household and e.transaction_id=movement.id
            and e.data#>>'{cardMetadata,installmentNumber}'=r.sequence::text and (e.data#>>'{cardMetadata,totalInstallments}' is null or e.data#>>'{cardMetadata,totalInstallments}'=p.installment_count::text))))
      then reason:='ORIGIN_REVIEW'; end if;
    if reason='SUGGESTION' and rule.mode='AUTO' and movement.created_at>=rule.auto_since then
      begin
        select m.* into actor from public.household_members m join public.households h on h.id=m.household_id
          join auth.users u on u.id=m.user_id join private.allowed_identities a on a.household_id=m.household_id and a.email=lower(u.email) and a.enabled
          where m.id=rule.created_by and m.household_id=p_household and m.active and u.email_confirmed_at is not null
            and m.shared_policy_accepted_at is not null and m.accepted_policy_version=h.shared_policy_version;
        if not found then raise exception 'Autorização da regra indisponível' using errcode='42501';end if;
        payload:=private.classification_rule_payload(p_household,rule,jsonb_build_array(jsonb_build_object('id',movement.id,'version',movement.version)));
        approved:=private.plan_transaction_classification(p_household,payload);correlation:=gen_random_uuid();
        persisted:=private.persist_transaction_classification(actor,approved,'Aplicação automática autorizada da regra local',correlation);item:=persisted->0;
        insert into private.classification_rule_applications(household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,candidates,generated_obligation_id,before_data,after_data,basis,purchase)
          values(p_household,movement.id,rule.id,rule.version,'APPLIED','APPLIED',private.classification_rule_snapshot(rule),candidates,(item->>'generatedObligationId')::uuid,item->'before',item->'after',item->'basis',item->'purchase');
        continue;
      exception when sqlstate 'P0010' then reason:='INCOME_REQUIRED';
        when data_exception or check_violation or not_null_violation or foreign_key_violation or insufficient_privilege or no_data_found or serialization_failure then reason:='INVALID_ACTION';
      end;
    end if;
    insert into private.classification_rule_applications(household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,candidates)
      values(p_household,movement.id,rule.id,rule.version,'SUGGESTED',reason,case when rule.id is not null then private.classification_rule_snapshot(rule) end,candidates);
  end loop;
end;
$$;

create or replace function public.preview_undo_classification_rule_application(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.duplicate_actor();
  return jsonb_build_object('ok',true,'data',private.rule_undo_preview(actor.household_id,p_id),'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Revise a segurança da sessão.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT','A aplicação da regra mudou.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Uma competência afetada está fechada.');
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Não é possível desfazer a regra sem preservar as alterações posteriores.');
end;$$;
