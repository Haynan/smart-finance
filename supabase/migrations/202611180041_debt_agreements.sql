create table private.debt_agreement_versions (
  household_id uuid not null references public.households(id),
  debt_id uuid not null,
  version integer not null check(version>1),
  action text not null check(action in('RENEGOTIATE','FORGIVE','CANCEL')),
  adjustment_date date not null check(adjustment_date between date '0001-01-01' and date '9999-12-31'),
  last_due_date date,
  preview jsonb not null check(jsonb_typeof(preview)='object'),
  created_at timestamptz not null default clock_timestamp(),
  primary key(household_id,debt_id,version),
  foreign key(household_id,debt_id) references private.commitments(household_id,id),
  check((action='RENEGOTIATE')=(last_due_date is not null))
);
create table private.debt_agreement_offsets (
  household_id uuid not null,
  debt_id uuid not null,
  agreement_version integer not null,
  obligation_id uuid not null,
  share_a bigint not null check(share_a between 0 and 999999999999999),
  share_b bigint not null check(share_b between 0 and 999999999999999),
  primary key(household_id,debt_id,agreement_version,obligation_id),
  foreign key(household_id,debt_id,agreement_version) references private.debt_agreement_versions(household_id,debt_id,version),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id),
  check(share_a+share_b between 1 and 999999999999999)
);
create index debt_agreement_offsets_target on private.debt_agreement_offsets(household_id,obligation_id);
alter table private.debt_agreement_versions enable row level security;
alter table private.debt_agreement_offsets enable row level security;
create policy debt_agreement_versions_read on private.debt_agreement_versions for select to authenticated
  using(private.financial_member(household_id));
create policy debt_agreement_offsets_read on private.debt_agreement_offsets for select to authenticated
  using(private.financial_member(household_id));
revoke all on private.debt_agreement_versions,private.debt_agreement_offsets from public,anon,authenticated,service_role;
grant select(household_id,debt_id,version,action,last_due_date) on private.debt_agreement_versions to authenticated;
grant select(household_id,obligation_id,share_a,share_b) on private.debt_agreement_offsets to authenticated;
create trigger immutable_debt_agreement before update or delete on private.debt_agreement_versions
  for each row execute function private.immutable_audit();
create trigger immutable_debt_agreement_offset before update or delete on private.debt_agreement_offsets
  for each row execute function private.immutable_audit();

create function private.debt_agreement_offset(p_household uuid,p_obligation uuid)
returns table(a bigint,b bigint,total bigint) language sql stable security invoker rows 1 set search_path='' as $$
  select coalesce(sum(d.share_a),0)::bigint,coalesce(sum(d.share_b),0)::bigint,coalesce(sum(d.share_a+d.share_b),0)::bigint
  from private.debt_agreement_offsets d where d.household_id=p_household and d.obligation_id=p_obligation;
$$;
revoke all on function private.debt_agreement_offset(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.debt_agreement_offset(uuid,uuid) to authenticated;

create or replace function private.card_bill_adjustment_balance(p_household uuid,p_obligation uuid,p_exclude uuid default null)
returns table(due_a bigint,due_b bigint,paid_a bigint,paid_b bigint,reserved bigint) language sql stable security invoker rows 1 set search_path='' as $$
  select (o.snapshot#>>'{shares,0}')::bigint+r.a-d.a,(o.snapshot#>>'{shares,1}')::bigint+r.b-d.b,p.a,p.b,p.reserved
  from private.active_obligations o cross join lateral private.debt_agreement_offset(o.household_id,o.id) d
  cross join lateral(select coalesce(sum(r.share_a),0)::bigint a,coalesce(sum(r.share_b),0)::bigint b
    from private.card_bill_refund_parts r where r.household_id=o.household_id and r.obligation_id=o.id) r
  cross join lateral(select coalesce(sum(a.financed_a_cents) filter(where pay.status='CONFIRMED'),0)::bigint a,
    coalesce(sum(a.financed_b_cents) filter(where pay.status='CONFIRMED'),0)::bigint b,
    coalesce(sum(a.cents) filter(where pay.status='PROVISIONAL'),0)::bigint reserved
    from private.payment_allocations a join private.payments pay on pay.household_id=a.household_id and pay.id=a.payment_id and pay.version=a.payment_version
    where a.household_id=o.household_id and a.obligation_id=o.id and pay.id is distinct from p_exclude and pay.status<>'REVERSED') p
  where o.household_id=p_household and o.id=p_obligation;
$$;

create or replace function private.write_debt_installment(p_household uuid,p_loan uuid,p_description text,p_approval jsonb,p_installment jsonb,p_category uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare
  components jsonb; item jsonb; new_obligation uuid; new_component uuid; position smallint:=0;
begin
  select jsonb_agg(jsonb_build_object('description',case c.value->>'kind'
      when 'PRINCIPAL' then case when p_category is null then 'Principal' else 'Aquisição' end when 'CHARGE' then 'Encargos'
      when 'FORGIVENESS' then 'Perdão' when 'TRANSFERRED_BALANCE' then 'Saldo transferido' else 'Saldo sem composição' end,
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
        'incomeBasis',p_approval->'incomeBasis','components',components)||case when p_installment?'agreementVersion' then
      jsonb_build_object('agreementVersion',p_installment->'agreementVersion') else '{}'::jsonb end)
    returning id into new_obligation;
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

create function private.debt_agreement_rows(p_household uuid,p_debt uuid)
returns table(id uuid,sequence integer,version integer,period date,due_date date,paid bigint,open_a bigint,open_b bigint,reserved bigint)
language sql stable security invoker set search_path='' as $$
  select o.id,o.sequence,o.version,o.period,o.due_date,b.paid_a+b.paid_b,
    b.due_a-b.paid_a,b.due_b-b.paid_b,b.reserved
  from private.active_obligations o
  cross join lateral private.card_bill_adjustment_balance(p_household,o.id) b
  where o.household_id=p_household and o.commitment_id=p_debt;
$$;

create function private.debt_agreement_schedule(
  p_rows jsonb,p_previous bigint,p_charges bigint,p_discount bigint,p_weights bigint[],p_last_sequence integer
) returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare
  installment jsonb; result jsonb:='[]'; components jsonb;
  total bigint:=p_previous+p_charges-p_discount;
  gross bigint:=p_previous+p_charges;
  prefix bigint:=0; gross_prefix bigint; gross_previous bigint:=0;
  transferred_mid bigint; transferred_prefix bigint; transferred_previous bigint:=0;
  discount_before bigint[]:=array[0::bigint,0]; discount_after bigint[];
  delta_a bigint; delta_b bigint; gross_a bigint; gross_b bigint;
begin
  for installment in select value from jsonb_array_elements(p_rows) loop
    prefix:=prefix+(installment->>'cents')::bigint;
    -- Cotas líquidas vêm do saldo substituído; a composição também fecha por prefixo.
    gross_prefix:=div(gross::numeric*prefix,total)::bigint;
    discount_after:=private.allocate_pair(gross_prefix-prefix,p_weights[1],p_weights[2]);
    delta_a:=discount_after[1]-discount_before[1];delta_b:=discount_after[2]-discount_before[2];
    gross_a:=(installment#>>'{shares,0}')::bigint+delta_a;gross_b:=(installment#>>'{shares,1}')::bigint+delta_b;
    transferred_mid:=div(p_previous::numeric*(gross_previous+gross_a),gross)::bigint;
    transferred_prefix:=div(p_previous::numeric*gross_prefix,gross)::bigint;
    components:='[]';
    if transferred_prefix>transferred_previous then
      components:=jsonb_build_array(private.cash_loan_preview_component('TRANSFERRED_BALANCE',
        transferred_mid-transferred_previous,transferred_prefix-transferred_mid));end if;
    if gross_a+gross_b>transferred_prefix-transferred_previous then
      components:=components||jsonb_build_array(private.cash_loan_preview_component('CHARGE',
        gross_a-transferred_mid+transferred_previous,gross_b-transferred_prefix+transferred_mid));end if;
    if delta_a+delta_b>0 then
      components:=components||jsonb_build_array(private.cash_loan_preview_component('FORGIVENESS',-delta_a,-delta_b));end if;

    result:=result||jsonb_build_array((installment-array['cents','chargeCents'])||jsonb_build_object(
      'sequence',p_last_sequence+(installment->>'sequence')::integer,'totalCents',installment->'cents','components',components));
    gross_previous:=gross_prefix;transferred_previous:=transferred_prefix;discount_before:=discount_after;
  end loop;
  return result;
end;$$;

create function private.plan_debt_agreement(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  debt private.commitments; adjustment_action text:=p_payload->>'action'; adjustment_date date;
  charges bigint; discount bigint; paid bigint; previous bigint; next_open bigint:=0; weights bigint[];
  last_sequence integer; schedule jsonb; replaced jsonb; installments jsonb:='[]'; next_shares jsonb:='["0","0"]';
  has_closed boolean; has_reserved boolean;
  base_keys text[]:=array['debtId','debtVersion','adjustmentDate','action'];
  schedule_keys text[]:=array['firstDueDate','installmentCount','chargesCents','discountCents'];
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or coalesce(adjustment_action,'') not in('RENEGOTIATE','FORGIVE','CANCEL')
    or not (p_payload?&base_keys)
    or jsonb_typeof(p_payload->'debtId') is distinct from 'string'
    or jsonb_typeof(p_payload->'debtVersion') is distinct from 'number' or p_payload->>'debtVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'adjustmentDate') is distinct from 'string' or p_payload->>'adjustmentDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or (adjustment_action='RENEGOTIATE' and (not (p_payload?&schedule_keys) or p_payload-(base_keys||schedule_keys)<>'{}'::jsonb))
    or (adjustment_action<>'RENEGOTIATE' and p_payload-base_keys<>'{}'::jsonb)
  then raise exception 'Informe os dados e a ação explícita do acordo.' using errcode='22023';end if;
  select * into debt from private.commitments c where c.household_id=p_household and c.id=(p_payload->>'debtId')::uuid
    and c.kind in('CASH_LOAN','THIRD_PARTY_CARD');
  if not found then raise exception 'Acordo indisponível nesta família.' using errcode='42501';end if;
  if debt.version<>(p_payload->>'debtVersion')::integer then
    raise exception 'A versão do acordo mudou. Confira novamente.' using errcode='40001';end if;
  adjustment_date:=(p_payload->>'adjustmentDate')::date;
  if not private.bank_reconciliation_month_open(p_household,adjustment_date) then
    raise exception 'A competência da alteração está fechada.' using errcode='P0901';end if;

  with rows as materialized (select * from private.debt_agreement_rows(p_household,debt.id))
  select
    coalesce(sum(r.paid),0)::bigint,
    array[coalesce(sum(r.open_a),0)::bigint,coalesce(sum(r.open_b),0)::bigint],
    coalesce(max(r.sequence),0),
    bool_or(not private.bank_reconciliation_month_open(p_household,r.period) or not private.bank_reconciliation_month_open(p_household,r.due_date))
      filter(where r.open_a+r.open_b>0),
    bool_or(r.reserved>0) filter(where r.open_a+r.open_b>0),
    jsonb_agg(jsonb_build_object('obligationId',r.id,'version',r.version,'dueDate',r.due_date,'paidCents',r.paid::text,
      'openCents',(r.open_a+r.open_b)::text,'shares',jsonb_build_array(r.open_a::text,r.open_b::text))
      order by r.due_date,r.sequence) filter(where r.open_a+r.open_b>0)
  into paid,weights,last_sequence,has_closed,has_reserved,replaced from rows r;
  previous:=weights[1]+weights[2];
  if previous<=0 then raise exception 'O acordo não tem saldo em aberto.' using errcode='22023';end if;
  if has_closed then raise exception 'Há saldo a substituir em competência fechada.' using errcode='P0901';end if;
  if has_reserved then raise exception 'Resolva a reserva de pagamento antes de alterar o acordo.' using errcode='22023';end if;

  if adjustment_action='RENEGOTIATE' then
    charges:=private.cash_loan_cents(p_payload->'chargesCents');discount:=private.cash_loan_cents(p_payload->'discountCents');
    next_open:=previous+charges-discount;
    if next_open<=0 then
      raise exception 'Para extinguir o saldo, selecione perdão ou cancelamento.' using errcode='22023';end if;
    schedule:=private.third_party_card_schedule(p_household,jsonb_build_object('firstDueDate',p_payload->'firstDueDate',
      'installmentCount',p_payload->'installmentCount'),next_open,0,weights);
    next_shares:=schedule->'shares';
    installments:=private.debt_agreement_schedule(schedule->'installments',previous,charges,discount,weights,last_sequence);
  end if;
  return jsonb_build_object('payload',p_payload,'kind',debt.kind,'description',debt.description,'members',debt.approval->'members',
    'paidCents',paid::text,'previousOpenCents',previous::text,'nextOpenCents',next_open::text,
    'previousShares',jsonb_build_array(weights[1]::text,weights[2]::text),'nextShares',next_shares,
    'replaced',replaced,'installments',installments);
end;$$;

create function public.read_debt_agreement(p_debt_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; debt private.commitments; paid bigint; open_cents bigint; next_due date;
begin
  actor:=private.duplicate_actor();
  select * into debt from private.commitments c where c.household_id=actor.household_id and c.id=p_debt_id
    and c.kind in('CASH_LOAN','THIRD_PARTY_CARD');
  if not found then raise exception 'Acordo indisponível nesta família.' using errcode='42501';end if;
  select coalesce(sum(r.paid),0)::bigint,coalesce(sum(r.open_a+r.open_b),0)::bigint,
    min(r.due_date) filter(where r.open_a+r.open_b>0)
    into paid,open_cents,next_due from private.debt_agreement_rows(actor.household_id,debt.id) r;
  return jsonb_build_object('ok',true,'version',debt.version,'correlationId',gen_random_uuid(),
    'data',jsonb_build_object('id',debt.id,'version',debt.version,'kind',debt.kind,'description',debt.description,
      'members',debt.approval->'members','paidCents',paid::text,'openCents',open_cents::text,'nextDueDate',next_due));
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.preview_debt_agreement(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; preview jsonb;
begin
  actor:=private.duplicate_actor();
  preview:=private.plan_debt_agreement(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'version',(preview#>>'{payload,debtVersion}')::integer,'correlationId',gen_random_uuid(),'data',preview);
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados do acordo.');
end;$$;

create function public.record_debt_agreement(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members; saved private.operation_keys; debt private.commitments;
  preview jsonb; reason text:=private.duplicate_reason(p_reason); fingerprint text; result jsonb;
  item jsonb; adjustment_action text; new_version integer; last_due date; correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_version is null or p_version<1 or p_key is null or reason is null or length(reason) not between 3 and 500
    or private.rule_control_text(reason) then
    raise exception 'Informe versão e motivo da alteração do acordo.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_debt_agreement' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  preview:=private.plan_debt_agreement(actor.household_id,p_payload);
  if preview is distinct from p_preview or (preview#>>'{payload,debtVersion}')::integer<>p_version then
    raise exception 'O saldo, o pagamento ou a prévia mudou. Confira novamente.' using errcode='40001';end if;
  select * into strict debt from private.commitments c where c.household_id=actor.household_id and c.id=(p_payload->>'debtId')::uuid;
  new_version:=p_version+1;
  adjustment_action:=p_payload->>'action';
  select max((i.value->>'dueDate')::date) into last_due from jsonb_array_elements(preview->'installments') i(value);

  insert into private.debt_agreement_versions(household_id,debt_id,version,action,adjustment_date,last_due_date,preview)
    values(actor.household_id,debt.id,new_version,adjustment_action,(p_payload->>'adjustmentDate')::date,last_due,preview);
  insert into private.debt_agreement_offsets(household_id,debt_id,agreement_version,obligation_id,share_a,share_b)
    select actor.household_id,debt.id,new_version,(x.value->>'obligationId')::uuid,
      (x.value#>>'{shares,0}')::bigint,(x.value#>>'{shares,1}')::bigint
    from jsonb_array_elements(preview->'replaced') x(value);
  for item in select value from jsonb_array_elements(preview->'installments') loop
    perform private.write_debt_installment(actor.household_id,debt.id,debt.description,debt.approval,
      item||jsonb_build_object('agreementVersion',new_version),null);
  end loop;
  update private.commitments c set version=new_version,updated_at=clock_timestamp()
    where c.household_id=actor.household_id and c.id=debt.id and c.version=p_version;
  if not found then raise exception 'O acordo foi atualizado.' using errcode='40001';end if;

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,case adjustment_action when 'RENEGOTIATE' then 'debt.renegotiate'
      when 'FORGIVE' then 'debt.forgive' else 'debt.cancel' end,debt.id,jsonb_build_object('after',preview),reason,correlation);
  result:=jsonb_build_object('ok',true,'version',new_version,'correlationId',correlation,'data',jsonb_build_object('id',debt.id));
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'record_debt_agreement',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Acordo indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','O acordo ou saldo mudou. Confira a nova prévia.');
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados do acordo.');
end;$$;

revoke all on function private.debt_agreement_rows(uuid,uuid),private.debt_agreement_schedule(jsonb,bigint,bigint,bigint,bigint[],integer),
  private.plan_debt_agreement(uuid,jsonb),public.read_debt_agreement(uuid),public.preview_debt_agreement(jsonb),
  public.record_debt_agreement(jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_debt_agreement(uuid),public.preview_debt_agreement(jsonb),public.record_debt_agreement(jsonb,jsonb,integer,uuid,text)
  to authenticated;

create or replace view public.cash_loan_installments_read with(security_invoker=true) as
  select o.household_id,o.commitment_id as loan_id,o.id as obligation_id,o.sequence,o.period,o.due_date,
    o.total_cents::text as total_cents,paid.cents::text as paid_cents,greatest(o.total_cents-d.total-paid.cents,0)::text as open_cents,
    (o.total_cents-d.total)::text as adjusted_cents,coalesce((o.snapshot->>'agreementVersion')::integer,1) as agreement_version
  from private.active_obligations o join private.debt_terms t on t.household_id=o.household_id and t.loan_id=o.commitment_id
  cross join lateral private.debt_agreement_offset(o.household_id,o.id) d
  cross join lateral (
    select coalesce(sum(a.cents),0) as cents from private.payment_allocations a
      join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED'
      where a.household_id=o.household_id and a.obligation_id=o.id
  ) paid;

create or replace view public.third_party_card_installments_read with(security_invoker=true) as
  select o.household_id,t.repayment_id as card_id,o.id as obligation_id,plan.kind as plan_kind,o.sequence,o.period,o.due_date,
    o.total_cents::text as total_cents,paid.cents::text as paid_cents,
    case when plan.kind='REPAYMENT' then greatest(o.total_cents-d.total-paid.cents,0)::text else '0' end as open_cents,
    (o.total_cents-d.total)::text as adjusted_cents,coalesce((o.snapshot->>'agreementVersion')::integer,1) as agreement_version
  from private.third_party_card_terms t
  cross join lateral (values(t.acquisition_id,'ACQUISITION'::text),(t.repayment_id,'REPAYMENT')) plan(id,kind)
  join private.active_obligations o on o.household_id=t.household_id and o.commitment_id=plan.id
  cross join lateral private.debt_agreement_offset(o.household_id,o.id) d
  cross join lateral (
    select coalesce(sum(a.cents),0) as cents from private.payment_allocations a
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED'
    where plan.kind='REPAYMENT' and a.household_id=o.household_id and a.obligation_id=o.id
  ) paid;

create or replace view public.cash_loans_read with(security_invoker=true) as
  select c.id,c.household_id,c.description,t.name as creditor_name,c.first_due_date,
    coalesce(replacement.last_due_date,(c.first_due_date+make_interval(months=>c.installment_count-1))::date) as last_due_date,
    balance.next_due_date,balance.open_cents,balance.remaining_installments,d.preview,
    case when balance.open_cents::bigint>0 then 'OPEN' when revision.action='FORGIVE' then 'FORGIVEN'
      when revision.action='CANCEL' then 'CANCELLED' else 'SETTLED' end as agreement_status,
    c.version as agreement_version
  from private.commitments c join private.debt_terms d on d.household_id=c.household_id and d.loan_id=c.id
  join private.third_parties t on t.household_id=d.household_id and t.id=d.third_party_id
  left join lateral (select v.action from private.debt_agreement_versions v
    where v.household_id=c.household_id and v.debt_id=c.id order by v.version desc limit 1) revision on true
  left join lateral (select v.last_due_date from private.debt_agreement_versions v
    where v.household_id=c.household_id and v.debt_id=c.id and v.last_due_date is not null
    order by v.version desc limit 1) replacement on true
  cross join lateral (
    select min(i.due_date) filter(where i.open_cents::bigint>0) as next_due_date,
      coalesce(sum(i.open_cents::bigint),0)::text as open_cents,
      count(*) filter(where i.open_cents::bigint>0) as remaining_installments
    from public.cash_loan_installments_read i where i.household_id=c.household_id and i.loan_id=c.id
  ) balance;

create or replace view public.third_party_cards_read with(security_invoker=true) as
  select t.repayment_id as id,t.household_id,r.description,p.name as creditor_name,
    (a.first_due_date+make_interval(months=>a.installment_count-1))::date as acquisition_last_due_date,
    coalesce(replacement.last_due_date,(r.first_due_date+make_interval(months=>r.installment_count-1))::date) as repayment_last_due_date,
    balance.open_cents,balance.remaining_installments,t.preview,balance.next_due_date,
    case when balance.open_cents::bigint>0 then 'OPEN' when revision.action='FORGIVE' then 'FORGIVEN'
      when revision.action='CANCEL' then 'CANCELLED' else 'SETTLED' end as agreement_status,
    r.version as agreement_version
  from private.third_party_card_terms t
  join private.third_parties p on p.household_id=t.household_id and p.id=t.third_party_id
  join private.commitments r on r.household_id=t.household_id and r.id=t.repayment_id
  join private.commitments a on a.household_id=t.household_id and a.id=t.acquisition_id
  left join lateral (select v.action from private.debt_agreement_versions v
    where v.household_id=r.household_id and v.debt_id=r.id order by v.version desc limit 1) revision on true
  left join lateral (select v.last_due_date from private.debt_agreement_versions v
    where v.household_id=r.household_id and v.debt_id=r.id and v.last_due_date is not null
    order by v.version desc limit 1) replacement on true
  cross join lateral (
    select coalesce(sum(i.open_cents::bigint),0)::text as open_cents,
      count(*) filter(where i.open_cents::bigint>0) as remaining_installments,
      min(i.due_date) filter(where i.open_cents::bigint>0) as next_due_date
    from public.third_party_card_installments_read i
    where i.household_id=t.household_id and i.card_id=t.repayment_id and i.plan_kind='REPAYMENT'
  ) balance;

create or replace function private.payment_match_targets(p_household uuid,p_period date,p_id uuid)
returns table(id uuid,due_date date,details jsonb)
language sql stable security invoker set search_path='' as $$
  select o.id,o.due_date,jsonb_build_object(
    'id',o.id,'commitmentId',c.id,'version',o.version,'description',c.description,'dueDate',o.due_date,
    'openCents',balance.open::text,'expectedAccountId',r.account_id,
    'reported',case when report.occurrence_id is not null
      then jsonb_build_object('paidOn',report.paid_on,'cents',report.cents::text,'version',report.version) end,
    'status',case when paid.confirmed>0 then 'PARTIAL' when report.occurrence_id is not null or paid.provisional then 'REPORTED' else 'OPEN' end)||
      case when c.kind in('CASH_LOAN','THIRD_PARTY_CARD') then jsonb_build_object('targetKind',c.kind) else '{}'::jsonb end
  from private.active_obligations o
  join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  left join private.recurrences r on r.household_id=c.household_id and r.id=c.id
  left join private.recurrence_occurrences occurrence on occurrence.household_id=o.household_id and occurrence.obligation_id=o.id
  left join private.recurrence_payment_reports report on report.household_id=o.household_id and report.occurrence_id=occurrence.id
    and not exists(select from private.bank_reconciliation_reports l join private.payments p
      on p.household_id=l.household_id and p.id=l.payment_id and p.version=l.payment_version and p.status='CONFIRMED'
      where l.household_id=report.household_id and l.occurrence_id=report.occurrence_id and l.report_version=report.version)
  cross join lateral (
    select coalesce(sum(a.cents) filter(where p.status='CONFIRMED'),0) as confirmed,
      coalesce(bool_or(p.status='PROVISIONAL' and p.card_bill_id is null),false) as provisional
    from private.payment_allocations a join private.payments p
      on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version and p.status<>'REVERSED'
    where a.household_id=o.household_id and a.obligation_id=o.id
  ) paid
  cross join lateral (select coalesce(sum(r.cents),0) as cents from private.card_bill_refund_parts r
    where r.household_id=o.household_id and r.obligation_id=o.id) refunds
  cross join lateral (select private.payment_match_bill_coverage(o.household_id,o.id) as cents offset 0) bill
  cross join lateral private.debt_agreement_offset(o.household_id,o.id) d
  cross join lateral (select greatest(o.total_cents-d.total-paid.confirmed-refunds.cents-bill.cents,0) as open) balance
  where o.household_id=p_household and (p_period is null or o.period=p_period) and (p_id is null or o.id=p_id)
    and c.kind in('ONE_OFF','RECURRENCE','CASH_LOAN','THIRD_PARTY_CARD') and bill.cents is not null and balance.open>0
    and o.snapshot#>>'{incomeBasis,status}' is distinct from 'projection';
$$;

create or replace function private.plan_bank_reconciliation_reversal(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  payment private.payments;
  movement private.bank_transactions;
  current_basis private.bank_reconciliation_versions;
  older jsonb;
  predecessor jsonb;
  previous_line jsonb;
  retained_amounts jsonb;
  predecessor_amounts jsonb;
  proposed jsonb;
  posting date;
  selected jsonb;
  candidate jsonb;
  reviewed jsonb:='[]';
  retained jsonb:='[]';
  target_id uuid;
  removed_by_id jsonb:='{}';
  removed bigint;
  previous_applied bigint;
  kept bigint;
  sum_removed bigint:=0;
  prior_financed bigint[];
  retained_financed bigint[];
  funded_a bigint:=0;
  funded_b bigint:=0;
  total_contributions bigint[];
  pending_before bigint[];
  retained_contributions bigint[];
  pending_after bigint[];
  credits_before bigint[];
  credits_after bigint[];
  after_version integer;
  has_report boolean;
  remaining bigint;
  status text;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or not (p_payload?&array['paymentId','paymentVersion','postingDate','allocations'])
    or p_payload-array['paymentId','paymentVersion','postingDate','allocations']<>'{}'
    or jsonb_typeof(p_payload->'paymentId') is distinct from 'string'
    or jsonb_typeof(p_payload->'paymentVersion') is distinct from 'number' or p_payload->>'paymentVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'postingDate') is distinct from 'string' or p_payload->>'postingDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'allocations') is distinct from 'array' then
    raise exception 'Informe o pagamento, a data e as alocações da reversão.' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'allocations') not between 1 and 100 then
    raise exception 'Selecione de uma a cem alocações.' using errcode='22023';end if;
  select * into payment from private.payments p where p.household_id=p_household and p.id=(p_payload->>'paymentId')::uuid;
  if not found then raise exception 'Conciliação indisponível nesta família.' using errcode='42501';end if;
  if payment.version<>(p_payload->>'paymentVersion')::integer then
    raise exception 'A conciliação já foi atualizada.' using errcode='40001';end if;
  current_basis:=private.active_bank_reversal_basis(p_household,payment.id);
  older:=current_basis.snapshot;
  select b.snapshot into predecessor from private.bank_reconciliation_versions b where b.household_id=p_household
    and b.payment_id=payment.id and b.payment_version=(older->>'paymentVersion')::integer and b.payment_version<payment.version;
  posting:=(p_payload->>'postingDate')::date;
  if posting not between date '0001-01-01' and date '9999-12-31' or posting<payment.posting_date then
    raise exception 'Escolha uma data igual ou posterior ao registro contábil da conciliação.' using errcode='22023';end if;
  if not private.bank_reconciliation_month_open(p_household,posting) then
    raise exception 'Escolha uma data de compensação em competência aberta.' using errcode='P0002';end if;

  for selected in select value from jsonb_array_elements(p_payload->'allocations') loop
    if jsonb_typeof(selected) is distinct from 'object' or not (selected?&array['obligationId','cents'])
      or selected-array['obligationId','cents']<>'{}'
      or jsonb_typeof(selected->'obligationId') is distinct from 'string'
      or jsonb_typeof(selected->'cents') is distinct from 'string' or selected->>'cents'!~'^[1-9][0-9]{0,14}$' then
      raise exception 'Revise os centavos de cada alocação.' using errcode='22023';end if;
    target_id:=(selected->>'obligationId')::uuid;
    if removed_by_id?target_id::text then raise exception 'Selecione a alocação apenas uma vez.' using errcode='22023';end if;
    select a.value into candidate from jsonb_array_elements(older->'allocations') a(value)
      where a.value->>'obligationId'=target_id::text;
    if not found or (selected->>'cents')::bigint>(candidate->>'cents')::bigint then
      raise exception 'A reversão excede os centavos alocados nesta obrigação.' using errcode='22023';end if;
    removed_by_id:=removed_by_id||jsonb_build_object(target_id::text,selected->>'cents');
  end loop;

  for candidate in select value from jsonb_array_elements(older->'allocations') a order by value->>'obligationId' loop
    target_id:=(candidate->>'obligationId')::uuid;
    removed:=coalesce((removed_by_id->>target_id::text)::bigint,0);
    previous_applied:=(candidate->>'cents')::bigint;
    kept:=previous_applied-removed;
    sum_removed:=sum_removed+removed;
    prior_financed:=array[(candidate#>>'{financed,0}')::bigint,(candidate#>>'{financed,1}')::bigint];
    select a.value into previous_line from jsonb_array_elements(predecessor->'allocations') a(value)
      where a.value->>'obligationId'=target_id::text;
    if removed>0 and kept=(previous_line->>'cents')::bigint
      and (previous_line#>>'{financed,0}')::bigint<=prior_financed[1]
      and (previous_line#>>'{financed,1}')::bigint<=prior_financed[2] then
      retained_financed:=array[(previous_line#>>'{financed,0}')::bigint,(previous_line#>>'{financed,1}')::bigint];
    else
      retained_financed:=private.allocate_pair(kept,prior_financed[1],prior_financed[2]);
    end if;
    has_report:=coalesce(jsonb_typeof(candidate->'report')='object',false);
    select greatest(b.due_a-b.paid_a+b.due_b-b.paid_b+removed,0) into remaining
      from private.card_bill_adjustment_balance(p_household,target_id) b;
    if remaining is null then raise exception 'Uma alocação não tem mais obrigação ativa.' using errcode='40001';end if;

    reviewed:=reviewed||jsonb_build_array(jsonb_build_object('obligationId',target_id,'description',candidate->'description',
      'appliedBeforeCents',previous_applied::text,'unappliedCents',removed::text,'appliedAfterCents',kept::text,'remainingCents',remaining::text,
      'reportAction',case when not has_report then 'NONE' when removed>0 then 'RELEASED' else 'RETAINED' end));
    if kept>0 then
      funded_a:=funded_a+retained_financed[1];
      funded_b:=funded_b+retained_financed[2];
      if removed>0 then
        candidate:=candidate||jsonb_build_object('cents',kept::text,
          'financed',jsonb_build_array(retained_financed[1]::text,retained_financed[2]::text),
          'openAfterCents',((candidate->>'openAfterCents')::bigint+removed)::text,'report',null);
        if exists(select from private.debt_agreement_offsets d where d.household_id=p_household and d.obligation_id=target_id) then
          candidate:=candidate||jsonb_build_object('openBeforeCents',(remaining+kept)::text,'openAfterCents',remaining::text);
        end if;
      end if;
      retained:=retained||jsonb_build_array(candidate);
    end if;
  end loop;

  total_contributions:=array[(older#>>'{contributions,0}')::bigint,(older#>>'{contributions,1}')::bigint];
  pending_before:=array[(older#>>'{pendingContributions,0}')::bigint,(older#>>'{pendingContributions,1}')::bigint];
  select jsonb_object_agg(a.value->>'obligationId',a.value->'cents') into retained_amounts from jsonb_array_elements(retained) a(value);
  select jsonb_object_agg(a.value->>'obligationId',a.value->'cents') into predecessor_amounts
    from jsonb_array_elements(predecessor->'allocations') a(value);
  -- Restaurar exatamente uma geração conhecida preserva seu desempate e o histórico de aportes.
  if retained_amounts is not null and retained_amounts=predecessor_amounts and older->'contributions'=predecessor->'contributions' then
    pending_after:=array[(predecessor#>>'{pendingContributions,0}')::bigint,(predecessor#>>'{pendingContributions,1}')::bigint];
  else
    retained_contributions:=private.allocate_pair(payment.amount_cents-pending_before[1]-pending_before[2]-sum_removed,
      total_contributions[1]-pending_before[1],total_contributions[2]-pending_before[2]);
    pending_after:=array[total_contributions[1]-retained_contributions[1],total_contributions[2]-retained_contributions[2]];
  end if;
  credits_before:=array[(older#>>'{credits,0}')::bigint,(older#>>'{credits,1}')::bigint];
  credits_after:=private.contribution_credits(total_contributions[1]-pending_after[1],total_contributions[2]-pending_after[2],funded_a,funded_b);
  status:=case when jsonb_array_length(retained)>0 then 'CONFIRMED' else 'REVERSED' end;
  after_version:=payment.version+case when status='CONFIRMED' then 2 else 1 end;

  proposed:=(older-'postingDate')||jsonb_build_object('paymentId',payment.id,'paymentVersion',payment.version+1,
    'pendingCents',(pending_after[1]+pending_after[2])::text,'pendingContributions',jsonb_build_array(pending_after[1]::text,pending_after[2]::text),
    'credits',jsonb_build_array(credits_after[1]::text,credits_after[2]::text),'allocations',retained)||
    case when posting<>(older->>'paidOn')::date then jsonb_build_object('postingDate',posting) else '{}'::jsonb end;
  select * into movement from private.bank_transactions t where t.household_id=p_household and t.id=payment.transaction_id;
  return jsonb_build_object('paymentSnapshot',proposed,'preview',jsonb_build_object(
    'payload',p_payload,'paidOn',older->'paidOn','previousPostingDate',payment.posting_date,
    'sourceNeedsReview',private.bank_reversal_source_needs_review(movement,current_basis),
    'previousPeriodClosed',not private.bank_reconciliation_month_open(p_household,payment.posting_date),
    'resultPaymentVersion',after_version,'resultStatus',status,'members',older->'members','amountCents',payment.amount_cents::text,
    'pendingBeforeCents',older->'pendingCents','pendingAfterCents',proposed->'pendingCents','creditsBefore',older->'credits',
    'creditsAfter',proposed->'credits','creditsDelta',jsonb_build_array((credits_after[1]-credits_before[1])::text,(credits_after[2]-credits_before[2])::text),
    'allocations',reviewed)||case when older->>'accountType'='CASH'
      then jsonb_build_object('accountType','CASH') else '{}'::jsonb end);
end;$$;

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
