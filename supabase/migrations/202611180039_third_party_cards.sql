alter table private.commitments drop constraint commitments_check;
alter table private.commitments add constraint commitments_check check (
  (kind in('ONE_OFF','RECURRENCE') and num_nonnulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0)
  or (kind='CARD_PURCHASE' and num_nulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0
    and installment_count between 1 and 1200 and total_cents between installment_count and 999999999999999
    and contract_date between date '0001-01-01' and date '9999-12-31'
    and extract(day from first_period)=1 and first_period between date '0001-01-01' and date '9999-12-01'
    and first_due_date between date '0001-01-01' and date '9999-12-31' and jsonb_typeof(approval)='object')
  or (kind in('CASH_LOAN','THIRD_PARTY_ACQUISITION','THIRD_PARTY_CARD') and account_id is null
    and num_nulls(contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0
    and installment_count between 1 and 360 and total_cents between installment_count and 999999999999999
    and contract_date between date '0001-01-01' and date '9999-12-31'
    and first_due_date between date '0001-01-01' and date '9999-12-31'
    and first_period=date_trunc('month',first_due_date::timestamp)::date and jsonb_typeof(approval)='object')
);

create table private.third_party_card_terms (
  repayment_id uuid primary key,
  acquisition_id uuid not null unique,
  household_id uuid not null references public.households(id),
  third_party_id uuid not null,
  category_id uuid not null,
  charges_cents bigint not null check(charges_cents between 0 and 999999999999999),
  preview jsonb not null check(jsonb_typeof(preview)='object'),
  created_at timestamptz not null default clock_timestamp(),
  check(acquisition_id<>repayment_id),
  foreign key(household_id,repayment_id) references private.commitments(household_id,id),
  foreign key(household_id,acquisition_id) references private.commitments(household_id,id),
  foreign key(household_id,third_party_id) references private.third_parties(household_id,id),
  foreign key(household_id,category_id) references private.categories(household_id,id)
);
alter table private.third_party_card_terms enable row level security;
create policy third_party_card_terms_read on private.third_party_card_terms for select to authenticated using(private.financial_member(household_id));
revoke all on private.third_party_card_terms from public,anon,authenticated,service_role;
grant select(repayment_id,acquisition_id,household_id,third_party_id,preview) on private.third_party_card_terms to authenticated;
create trigger preserve_third_party_card_terms before delete on private.third_party_card_terms
  for each row execute function private.immutable_audit();

create view public.third_party_card_installments_read with(security_invoker=true) as
  select o.household_id,t.repayment_id as card_id,o.id as obligation_id,plan.kind as plan_kind,o.sequence,o.period,o.due_date,
    o.total_cents::text as total_cents,paid.cents::text as paid_cents,
    case when plan.kind='REPAYMENT' then greatest(o.total_cents-paid.cents,0)::text else '0' end as open_cents
  from private.third_party_card_terms t
  cross join lateral (values(t.acquisition_id,'ACQUISITION'::text),(t.repayment_id,'REPAYMENT')) plan(id,kind)
  join private.active_obligations o on o.household_id=t.household_id and o.commitment_id=plan.id
  cross join lateral (
    select coalesce(sum(a.cents),0) as cents from private.payment_allocations a
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED'
    where plan.kind='REPAYMENT' and a.household_id=o.household_id and a.obligation_id=o.id
  ) paid;

create view public.third_party_cards_read with(security_invoker=true) as
  select t.repayment_id as id,t.household_id,r.description,p.name as creditor_name,
    (a.first_due_date+make_interval(months=>a.installment_count-1))::date as acquisition_last_due_date,
    (r.first_due_date+make_interval(months=>r.installment_count-1))::date as repayment_last_due_date,
    balance.open_cents,balance.remaining_installments,t.preview
  from private.third_party_card_terms t
  join private.third_parties p on p.household_id=t.household_id and p.id=t.third_party_id
  join private.commitments r on r.household_id=t.household_id and r.id=t.repayment_id
  join private.commitments a on a.household_id=t.household_id and a.id=t.acquisition_id
  cross join lateral (
    select coalesce(sum(i.open_cents::bigint),0)::text as open_cents,
      count(*) filter(where i.open_cents::bigint>0) as remaining_installments
    from public.third_party_card_installments_read i
    where i.household_id=t.household_id and i.card_id=t.repayment_id and i.plan_kind='REPAYMENT'
  ) balance;
revoke all on public.third_party_cards_read,public.third_party_card_installments_read from public,anon,authenticated,service_role;
grant select on public.third_party_cards_read,public.third_party_card_installments_read to authenticated;

create function private.third_party_card_schedule(p_household uuid,p_schedule jsonb,p_total bigint,p_charges bigint,p_weights bigint[])
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  first_due date; last_due date; due_on date; installments integer; preview jsonb:='[]';
  amount bigint; prefix_amount bigint:=0; prefix_charges bigint:=0; previous_charges bigint:=0;
  previous_shares bigint[]:=array[0::bigint,0]; shares bigint[];
begin
  if jsonb_typeof(p_schedule) is distinct from 'object' or p_schedule-array['firstDueDate','installmentCount']<>'{}'::jsonb
    or jsonb_typeof(p_schedule->'firstDueDate') is distinct from 'string' or p_schedule->>'firstDueDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_schedule->'installmentCount') is distinct from 'number' or p_schedule->>'installmentCount'!~'^[1-9][0-9]{0,2}$' then
    raise exception 'Informe o primeiro vencimento e a quantidade de parcelas de cada plano.' using errcode='22023';end if;
  installments:=(p_schedule->>'installmentCount')::integer;
  first_due:=(p_schedule->>'firstDueDate')::date;
  last_due:=(first_due+make_interval(months=>installments-1))::date;
  if installments>360 or last_due>date '9999-12-31' or p_total<installments or p_total>999999999999999 then
    raise exception 'Cada plano deve ter até 360 parcelas válidas com pelo menos um centavo.' using errcode='22023';end if;
  for sequence in 1..installments loop
    due_on:=(first_due+make_interval(months=>sequence-1))::date;
    if not private.bank_reconciliation_month_open(p_household,due_on) then
      raise exception 'Há uma competência de parcela fechada.' using errcode='P0901';end if;
    amount:=p_total/installments+(sequence>installments-mod(p_total,installments))::integer;
    prefix_amount:=prefix_amount+amount;
    shares:=private.allocate_pair(prefix_amount,p_weights[1],p_weights[2]);
    prefix_charges:=div(p_charges::numeric*prefix_amount,p_total)::bigint;
    preview:=preview||jsonb_build_array(jsonb_build_object('sequence',sequence,'period',date_trunc('month',due_on::timestamp)::date,
      'dueDate',due_on,'cents',amount::text,'shares',jsonb_build_array((shares[1]-previous_shares[1])::text,(shares[2]-previous_shares[2])::text),
      'chargeCents',(prefix_charges-previous_charges)::text));
    previous_shares:=shares;previous_charges:=prefix_charges;
  end loop;
  return jsonb_build_object('totalCents',p_total::text,'firstDueDate',first_due,'lastDueDate',last_due,
    'shares',jsonb_build_array(shares[1]::text,shares[2]::text),'installments',preview);
end;$$;

create function private.plan_third_party_card(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  description text:=btrim(p_payload->>'description'); creditor jsonb:=p_payload->'creditor'; policy jsonb:=p_payload->'responsibility';
  category_id uuid; acquired_on date; acquisition_cents bigint; charges_cents bigint; approval jsonb; weights bigint[];
  acquisition jsonb; repayment jsonb;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Informe a compra e o acordo de reembolso.' using errcode='22023';end if;
  if not p_payload ?& array['description','creditor','categoryId','acquiredOn','acquisitionCents','chargesCents','responsibility','acquisition','repayment']
    or p_payload-array['description','creditor','categoryId','acquiredOn','acquisitionCents','chargesCents','responsibility','acquisition','repayment']<>'{}'::jsonb
    or jsonb_typeof(p_payload->'description') is distinct from 'string' or length(description) not between 3 and 200
    or jsonb_typeof(p_payload->'categoryId') is distinct from 'string'
    or jsonb_typeof(p_payload->'acquiredOn') is distinct from 'string' or p_payload->>'acquiredOn'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(creditor) is distinct from 'object' or jsonb_typeof(policy) is distinct from 'object'
    or jsonb_typeof(p_payload->'acquisition') is distinct from 'object' or jsonb_typeof(p_payload->'repayment') is distinct from 'object' then
    raise exception 'Informe a compra e o acordo de reembolso.' using errcode='22023';end if;
  category_id:=(p_payload->>'categoryId')::uuid;
  acquired_on:=(p_payload->>'acquiredOn')::date;
  if not exists(select from private.categories c where c.id=category_id and c.household_id=p_household
    and c.kind='CONSUMPTION' and not c.archived) then
    raise exception 'Selecione uma categoria de consumo ativa da família.' using errcode='22023';end if;
  if not private.bank_reconciliation_month_open(p_household,acquired_on) then
    raise exception 'A competência da aquisição está fechada.' using errcode='P0901';end if;

  case creditor->>'kind'
    when 'EXISTING' then
      if jsonb_typeof(creditor->'id') is distinct from 'string' or creditor-array['kind','id']<>'{}'::jsonb
        or not exists(select from private.third_parties p where p.household_id=p_household and p.id=(creditor->>'id')::uuid) then
        raise exception 'Selecione um titular da família.' using errcode='22023';end if;
    when 'NEW' then
      if jsonb_typeof(creditor->'name') is distinct from 'string' or creditor-array['kind','name']<>'{}'::jsonb
        or length(btrim(creditor->>'name')) not between 2 and 120 then
        raise exception 'Informe o nome do titular.' using errcode='22023';end if;
      if exists(select from private.third_parties p where p.household_id=p_household and lower(btrim(p.name))=lower(btrim(creditor->>'name'))) then
        raise exception 'Selecione o titular já cadastrado nesta família.' using errcode='22023';end if;
      p_payload:=jsonb_set(p_payload,'{creditor,name}',to_jsonb(btrim(creditor->>'name')));
    else raise exception 'Selecione ou cadastre o titular do cartão.' using errcode='22023';
  end case;
  if not (case policy->>'mode'
    when 'CUSTOM_AMOUNT' then policy-array['mode','amounts']='{}'::jsonb
    when 'CUSTOM_PERCENT' then policy-array['mode','points']='{}'::jsonb
    when 'PERSONAL_A' then policy-'mode'='{}'::jsonb
    when 'PERSONAL_B' then policy-'mode'='{}'::jsonb
    when 'HALF' then policy-'mode'='{}'::jsonb
    when 'INCOME_RATIO' then policy-'mode'='{}'::jsonb
    else false end) then raise exception 'Informe uma responsabilidade válida.' using errcode='22023';end if;

  acquisition_cents:=private.cash_loan_cents(p_payload->'acquisitionCents',false,true);
  charges_cents:=private.cash_loan_cents(p_payload->'chargesCents');
  p_payload:=jsonb_set(p_payload,'{description}',to_jsonb(description));
  approval:=private.approve_purchase(p_household,jsonb_build_object('description',description,
    'period',date_trunc('month',acquired_on::timestamp)::date,'dueDate',acquired_on,'total',acquisition_cents::text,
    'components',jsonb_build_array(jsonb_build_object('description',description,'kind','BASE','cents',acquisition_cents::text,'policy',policy))));
  if policy->>'mode'='INCOME_RATIO' and approval#>>'{incomeBasis,status}' is distinct from 'confirmed' then
    raise exception 'Confirme as rendas da competência da aquisição para adotar este rateio.' using errcode='22023';end if;
  weights:=array[(approval#>>'{components,0,snapshot,weights,0}')::bigint,(approval#>>'{components,0,snapshot,weights,1}')::bigint];
  acquisition:=private.third_party_card_schedule(p_household,p_payload->'acquisition',acquisition_cents,0,weights);
  repayment:=private.third_party_card_schedule(p_household,p_payload->'repayment',acquisition_cents+charges_cents,charges_cents,weights);
  return jsonb_build_object('approval',approval,'preview',jsonb_build_object('payload',p_payload,'members',approval->'members',
    'incomeBasis',approval->'incomeBasis','acquisition',acquisition,'repayment',repayment));
end;$$;

create function private.write_debt_installment(p_household uuid,p_loan uuid,p_description text,p_approval jsonb,p_installment jsonb,p_category uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare
  components jsonb; item jsonb; new_obligation uuid; new_component uuid; position smallint:=0;
begin
  select jsonb_agg(jsonb_build_object('description',case c.value->>'kind'
      when 'PRINCIPAL' then case when p_category is null then 'Principal' else 'Aquisição' end when 'CHARGE' then 'Encargos'
      when 'FORGIVENESS' then 'Perdão' else 'Saldo sem composição' end,
    'kind',case c.value->>'kind' when 'FORGIVENESS' then 'DISCOUNT' when 'CHARGE' then 'FEE' else 'BASE' end,
    'cents',abs((c.value->>'signedCents')::bigint)::text,'signedCents',c.value->'signedCents','shares',c.value->'shares',
    'policy',jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',part.weights),
    'snapshot',jsonb_build_object('mode','CUSTOM_AMOUNT','weights',part.weights),
    'categoryId',p_category,'debtComponent',c.value->>'kind') order by c.n) into components
  from jsonb_array_elements(p_installment->'components') with ordinality c(value,n)
  cross join lateral (select jsonb_build_array(abs((c.value#>>'{shares,0}')::bigint)::text,
    abs((c.value#>>'{shares,1}')::bigint)::text) as weights) part;

  insert into private.obligations(household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
    values(p_household,p_loan,(p_installment->>'sequence')::integer,(p_installment->>'period')::date,
      (p_installment->>'dueDate')::date,(p_installment->>'totalCents')::bigint,
      jsonb_build_object('description',p_description,'period',p_installment->'period','dueDate',p_installment->'dueDate',
        'total',p_installment->'totalCents','members',p_approval->'members','shares',p_installment->'shares',
        'incomeBasis',p_approval->'incomeBasis','components',components)) returning id into new_obligation;
  for item in select value from jsonb_array_elements(components) loop
    position:=position+1;
    insert into private.obligation_components(household_id,obligation_id,position,description,kind,cents,snapshot,category_id)
      values(p_household,new_obligation,position,item->>'description',item->>'kind',(item->>'signedCents')::bigint,item,p_category)
      returning id into new_component;
    insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
      select p_household,new_component,(p_approval->'members'->>i)::uuid,
        (item->'snapshot'->'weights'->>i)::bigint,(item->'shares'->>i)::bigint,item->'snapshot'
      from generate_series(0,1) i;
  end loop;
end;$$;


create or replace function private.write_cash_loan_installment(p_household uuid,p_loan uuid,p_description text,p_approval jsonb,p_installment jsonb)
returns void language sql security invoker set search_path='' as $$
  select private.write_debt_installment(p_household,p_loan,p_description,p_approval,p_installment,null);
$$;

create function public.preview_third_party_card(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.duplicate_actor();
  return jsonb_build_object('ok',true,'data',private.plan_third_party_card(actor.household_id,p_payload)->'preview',
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Acordo indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da compra e do reembolso.');
end;$$;

create function public.create_third_party_card(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members; saved private.operation_keys; plan jsonb; preview jsonb; payload jsonb;
  schedule record; item jsonb; total bigint; charges bigint; shares bigint[]; charge_shares bigint[]; components jsonb;
  selected_creditor uuid; category_id uuid; plan_id uuid; acquisition_id uuid; repayment_id uuid;
  correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb;
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception 'Informe o motivo e a versão do acordo.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='create_third_party_card' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  if p_version<>0 then raise exception 'A criação exige uma prévia atual.' using errcode='40001';end if;
  plan:=private.plan_third_party_card(actor.household_id,p_payload);
  preview:=plan->'preview';
  if preview is distinct from p_preview then raise exception 'Os dados da compra ou do acordo mudaram.' using errcode='40001';end if;
  payload:=preview->'payload';
  category_id:=(payload->>'categoryId')::uuid;
  if payload#>>'{creditor,kind}'='EXISTING' then
    selected_creditor:=(payload#>>'{creditor,id}')::uuid;
  else
    insert into private.third_parties(household_id,name) values(actor.household_id,payload#>>'{creditor,name}') returning id into selected_creditor;
  end if;

  for schedule in select * from (values('THIRD_PARTY_ACQUISITION',preview->'acquisition',category_id),
    ('THIRD_PARTY_CARD',preview->'repayment',null::uuid)) s(kind,details,category_id) loop
    insert into private.commitments(household_id,kind,description,contract_date,total_cents,installment_count,first_period,first_due_date,approval)
      values(actor.household_id,schedule.kind,payload->>'description',(payload->>'acquiredOn')::date,(schedule.details->>'totalCents')::bigint,
        jsonb_array_length(schedule.details->'installments'),(schedule.details#>>'{installments,0,period}')::date,
        (schedule.details->>'firstDueDate')::date,plan->'approval') returning id into plan_id;
    if schedule.kind='THIRD_PARTY_ACQUISITION' then acquisition_id:=plan_id;else repayment_id:=plan_id;end if;

    for item in select value from jsonb_array_elements(schedule.details->'installments') loop
      total:=(item->>'cents')::bigint;charges:=(item->>'chargeCents')::bigint;
      shares:=array[(item#>>'{shares,0}')::bigint,(item#>>'{shares,1}')::bigint];
      -- Distribuir o encargo dentro das cotas da prestação preserva o líquido aprovado de cada integrante.
      charge_shares:=private.allocate_pair(charges,shares[1],shares[2]);
      components:='[]';
      if total>charges then
        components:=jsonb_build_array(private.cash_loan_preview_component('PRINCIPAL',shares[1]-charge_shares[1],shares[2]-charge_shares[2]));end if;
      if charges>0 then
        components:=components||jsonb_build_array(private.cash_loan_preview_component('CHARGE',charge_shares[1],charge_shares[2]));end if;
      perform private.write_debt_installment(actor.household_id,plan_id,payload->>'description',preview,
        item||jsonb_build_object('totalCents',item->'cents','components',components),schedule.category_id);
    end loop;
  end loop;
  insert into private.third_party_card_terms(repayment_id,acquisition_id,household_id,third_party_id,category_id,charges_cents,preview)
    values(repayment_id,acquisition_id,actor.household_id,selected_creditor,category_id,(payload->>'chargesCents')::bigint,preview);

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'third_party_card.create',repayment_id,jsonb_build_object('after',preview),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',repayment_id),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'create_third_party_card',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Acordo ou titular indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A compra ou o acordo mudou. Revise a prévia.');
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da compra e do reembolso.');
end;$$;

create or replace function private.plan_transaction_classification(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if jsonb_typeof(p_payload->'records')='array' then
    if private.debt_receipt_source_used(p_household,array(select (r.value->>'id')::uuid from jsonb_array_elements(p_payload->'records') r)) then
      raise exception 'A origem está vinculada a um empréstimo.' using errcode='22023';end if;
    if exists(select from jsonb_array_elements(p_payload->'records') r join private.obligations o
      on o.household_id=p_household and o.id=(r.value->>'obligationId')::uuid
      join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id where c.kind in('CASH_LOAN','THIRD_PARTY_ACQUISITION','THIRD_PARTY_CARD')) then
      raise exception 'A classificação de consumo não pode vincular parcela de financiamento de terceiro.' using errcode='22023';end if;
  end if;
  return private.plan_transaction_classification_before_cash_loans(p_household,p_payload);
end;$$;


create or replace function private.approve_manual_entry(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if p_payload->>'obligationId' is not null and exists(select from private.obligations o
    join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    where o.household_id=p_household and o.id=(p_payload->>'obligationId')::uuid
      and c.kind in('CASH_LOAN','THIRD_PARTY_ACQUISITION','THIRD_PARTY_CARD')) then
    raise exception 'A saída comum não pode vincular parcela de financiamento de terceiro.' using errcode='22023';end if;
  return private.approve_manual_entry_before_cash_loans(p_household,p_payload);
end;$$;

revoke all on function private.third_party_card_schedule(uuid,jsonb,bigint,bigint,bigint[]),private.plan_third_party_card(uuid,jsonb),
  private.write_debt_installment(uuid,uuid,text,jsonb,jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function public.preview_third_party_card(jsonb),public.create_third_party_card(jsonb,jsonb,integer,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.preview_third_party_card(jsonb),public.create_third_party_card(jsonb,jsonb,integer,uuid,text) to authenticated;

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
    select o.id,o.period,o.due_date,o.total_cents::numeric as total,commitment.kind
    from private.active_obligations o join private.commitments commitment
      on commitment.household_id=o.household_id and commitment.id=o.commitment_id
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
      f.cents as financing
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
