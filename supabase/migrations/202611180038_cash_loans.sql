alter table private.commitments drop constraint commitments_check;
alter table private.commitments add constraint commitments_check check (
  (kind in('ONE_OFF','RECURRENCE') and num_nonnulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0)
  or (kind='CARD_PURCHASE' and num_nulls(account_id,contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0
    and installment_count between 1 and 1200 and total_cents between installment_count and 999999999999999
    and contract_date between date '0001-01-01' and date '9999-12-31'
    and extract(day from first_period)=1 and first_period between date '0001-01-01' and date '9999-12-01'
    and first_due_date between date '0001-01-01' and date '9999-12-31' and jsonb_typeof(approval)='object')
  or (kind='CASH_LOAN' and account_id is null
    and num_nulls(contract_date,total_cents,installment_count,first_period,first_due_date,approval)=0
    and installment_count between 1 and 360 and total_cents between installment_count and 999999999999999
    and contract_date between date '0001-01-01' and date '9999-12-31'
    and first_due_date between date '0001-01-01' and date '9999-12-31'
    and first_period=date_trunc('month',first_due_date::timestamp)::date and jsonb_typeof(approval)='object')
);

create table private.third_parties (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  name text not null check(length(btrim(name)) between 2 and 120),
  created_at timestamptz not null default clock_timestamp(),
  unique(household_id,id)
);
create unique index third_parties_name on private.third_parties(household_id,lower(btrim(name)));
alter table private.third_parties enable row level security;
create policy third_parties_read on private.third_parties for select to authenticated using(private.financial_member(household_id));
revoke all on private.third_parties from public,anon,authenticated,service_role;
grant select(id,household_id,name) on private.third_parties to authenticated;

create table private.debt_terms (
  loan_id uuid primary key,
  household_id uuid not null references public.households(id),
  third_party_id uuid not null,
  principal_cents bigint check(principal_cents between 1 and 999999999999999),
  charges_cents bigint check(charges_cents between 0 and 999999999999999),
  total_to_repay_cents bigint check(total_to_repay_cents between 1 and 999999999999999),
  forgiveness_cents bigint check(forgiveness_cents between 1 and 999999999999999),
  forgiveness_reason text check(length(btrim(forgiveness_reason)) between 3 and 500),
  receipt_transaction_id uuid,
  receipt_transaction_version integer check(receipt_transaction_version>0),
  receipt_source_ids uuid[] not null default '{}',
  opening_date date,
  opening_balance_cents bigint check(opening_balance_cents between 1 and 999999999999999),
  opening_principal_cents bigint check(opening_principal_cents between 0 and 999999999999999),
  opening_charges_cents bigint check(opening_charges_cents between 0 and 999999999999999),
  opening_paid_count integer check(opening_paid_count>=0),
  opening_paid_cents bigint check(opening_paid_cents between 0 and 999999999999999),
  preview jsonb not null check(jsonb_typeof(preview)='object'),
  created_at timestamptz not null default clock_timestamp(),
  unique(household_id,receipt_transaction_id),
  check((forgiveness_cents is null)=(forgiveness_reason is null)),
  check((opening_principal_cents is null)=(opening_charges_cents is null)),
  check(opening_principal_cents is null or opening_principal_cents+opening_charges_cents=opening_balance_cents),
  check((opening_balance_cents<=total_to_repay_cents) is not false),
  check((opening_balance_cents+opening_paid_cents=total_to_repay_cents) is not false),
  check(
    (receipt_transaction_id is not null and receipt_transaction_version is not null and receipt_transaction_id=any(receipt_source_ids)
      and num_nulls(principal_cents,charges_cents,total_to_repay_cents)=0
      and num_nonnulls(opening_date,opening_balance_cents,opening_principal_cents,opening_charges_cents,opening_paid_count,opening_paid_cents)=0)
    or (receipt_transaction_id is null and receipt_transaction_version is null and cardinality(receipt_source_ids)=0
      and opening_date is not null and opening_balance_cents is not null)
  ),
  check((total_to_repay_cents>=principal_cents or forgiveness_cents is not null) is not false),
  check((principal_cents+charges_cents-coalesce(forgiveness_cents,0)=total_to_repay_cents) is not false),
  foreign key(household_id,loan_id) references private.commitments(household_id,id),
  foreign key(household_id,third_party_id) references private.third_parties(household_id,id),
  foreign key(household_id,receipt_transaction_id) references private.bank_transactions(household_id,id)
);
alter table private.debt_terms enable row level security;
create policy debt_terms_read on private.debt_terms for select to authenticated using(private.financial_member(household_id));
revoke all on private.debt_terms from public,anon,authenticated,service_role;
grant select(loan_id,household_id,third_party_id,preview) on private.debt_terms to authenticated;
create trigger preserve_debt_terms before delete on private.debt_terms
  for each row execute function private.immutable_audit();

create view public.third_parties_read with(security_invoker=true) as
  select t.id,t.household_id,t.name from private.third_parties t;

create view public.cash_loan_installments_read with(security_invoker=true) as
  select o.household_id,o.commitment_id as loan_id,o.id as obligation_id,o.sequence,o.period,o.due_date,
    o.total_cents::text as total_cents,paid.cents::text as paid_cents,greatest(o.total_cents-paid.cents,0)::text as open_cents
  from private.active_obligations o join private.debt_terms d on d.household_id=o.household_id and d.loan_id=o.commitment_id
  cross join lateral (
    select coalesce(sum(a.cents),0) as cents from private.payment_allocations a
      join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED'
      where a.household_id=o.household_id and a.obligation_id=o.id
  ) paid;

create view public.cash_loans_read with(security_invoker=true) as
  select c.id,c.household_id,c.description,t.name as creditor_name,c.first_due_date,
    (c.first_due_date+make_interval(months=>c.installment_count-1))::date as last_due_date,
    balance.next_due_date,balance.open_cents,balance.remaining_installments,d.preview
  from private.commitments c join private.debt_terms d on d.household_id=c.household_id and d.loan_id=c.id
  join private.third_parties t on t.household_id=d.household_id and t.id=d.third_party_id
  cross join lateral (
    select min(i.due_date) filter(where i.open_cents::bigint>0) as next_due_date,
      coalesce(sum(i.open_cents::bigint),0)::text as open_cents,
      count(*) filter(where i.open_cents::bigint>0) as remaining_installments
    from public.cash_loan_installments_read i where i.household_id=c.household_id and i.loan_id=c.id
  ) balance;
revoke all on public.third_parties_read,public.cash_loans_read,public.cash_loan_installments_read from public,anon,authenticated,service_role;
grant select on public.third_parties_read,public.cash_loans_read,public.cash_loan_installments_read to authenticated;

create function private.debt_receipt_source_used(p_household uuid,p_ids uuid[]) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select from private.debt_terms d where d.household_id=p_household and d.receipt_source_ids&&p_ids);
$$;

create function private.cash_loan_receipt_available(p_movement private.bank_transactions,p_account_type text) returns boolean
language plpgsql stable security invoker set search_path='' as $$
declare sources uuid[];
begin
  if p_movement.id is null or p_movement.direction<>'IN' or p_movement.currency<>'BRL' or p_movement.cents is null
    or p_movement.cents<=0 or p_account_type not in('BANK','CASH') or p_movement.import_undone_at is not null
    or p_movement.economic_type not in('UNCLASSIFIED','LOAN_RECEIPT')
    or not (
      (p_movement.status='POSTED' and (p_movement.source='MANUAL' or private.payment_statement_row(p_movement)))
      or (p_account_type='CASH' and p_movement.source='MANUAL' and p_movement.status='PENDING')
    )
    or private.effective_transaction_id(p_movement.household_id,p_movement.id)<>p_movement.id
    or private.classification_origin_pending(p_movement)
  then return false;end if;
  select array_agg(g.id) into sources from private.identity_group(p_movement.household_id,p_movement.id) g;
  return not private.debt_receipt_source_used(p_movement.household_id,sources)
    and not exists(select from private.transfer_links l where l.household_id=p_movement.household_id and l.state<>'REVERSED'
      and (l.outgoing_transaction_id=any(sources) or l.incoming_transaction_id=any(sources)))
    and not exists(select from private.transaction_obligation_links l join private.active_obligations o
      on o.household_id=l.household_id and o.id=l.obligation_id
      where l.household_id=p_movement.household_id and l.transaction_id=any(sources))
    and not exists(select from private.payments p where p.household_id=p_movement.household_id
      and p.transaction_id=any(sources) and p.status<>'REVERSED');
end;$$;

create function private.cash_loan_cents(p_value jsonb,p_nullable boolean default false,p_positive boolean default false) returns bigint
language plpgsql immutable security invoker set search_path='' as $$
declare digits text:=p_value#>>'{}';
begin
  if p_nullable and p_value='null'::jsonb then return null;end if;
  if jsonb_typeof(p_value) is distinct from 'string' or digits!~'^(0|[1-9][0-9]{0,14})$' or (p_positive and digits='0') then
    raise exception 'Informe os valores do empréstimo em centavos inteiros.' using errcode='22023';end if;
  return digits::bigint;
end;$$;

create function private.cash_loan_preview_component(p_kind text,p_share_a bigint,p_share_b bigint) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('kind',p_kind,'signedCents',(p_share_a+p_share_b)::text,
    'shares',jsonb_build_array(p_share_a::text,p_share_b::text));
$$;
create function private.plan_cash_loan(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  creditor jsonb:=p_payload->'creditor'; origin jsonb:=p_payload->'receipt'; policy jsonb:=p_payload->'responsibility';
  forgiveness jsonb:=p_payload->'forgiveness'; description text:=btrim(p_payload->>'description');
  contract_date date; first_due date; last_due date; due_on date; posting_period date; installment_count integer;
  principal bigint; charges bigint; original_total bigint; discount bigint:=0; outstanding bigint; paid bigint;
  schedule_principal bigint; schedule_charges bigint;
  gross bigint; gross_prefix bigint; gross_previous bigint:=0; principal_mid bigint;
  principal_prefix bigint; principal_previous bigint:=0; gross_a bigint; gross_b bigint;
  net bigint; net_prefix bigint:=0; weights bigint[]; full_approval jsonb; members jsonb;
  previous_net bigint[]:=array[0::bigint,0]; current_net bigint[]; net_a bigint; net_b bigint;
  previous_discount bigint[]:=array[0::bigint,0]; current_discount bigint[]; discount_a bigint; discount_b bigint;
  components jsonb; installments jsonb:='[]'; warnings jsonb:='[]';
  movement private.bank_transactions; account private.accounts; receipt_preview jsonb; manual_pending boolean;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Informe os dados do empréstimo.' using errcode='22023';end if;
  if not p_payload ?& array['description','creditor','contractDate','principalCents','chargesCents','totalToRepayCents',
      'forgiveness','responsibility','firstDueDate','installmentCount','receipt']
    or p_payload-array['description','creditor','contractDate','principalCents','chargesCents','totalToRepayCents',
      'forgiveness','responsibility','firstDueDate','installmentCount','receipt']<>'{}'::jsonb
    or jsonb_typeof(p_payload->'description') is distinct from 'string' or length(description) not between 3 and 200
    or jsonb_typeof(p_payload->'contractDate') is distinct from 'string' or p_payload->>'contractDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'firstDueDate') is distinct from 'string' or p_payload->>'firstDueDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'installmentCount') is distinct from 'number' or p_payload->>'installmentCount'!~'^[1-9][0-9]{0,2}$'
    or jsonb_typeof(creditor) is distinct from 'object' or jsonb_typeof(origin) is distinct from 'object'
    or jsonb_typeof(policy) is distinct from 'object' then
    raise exception 'Informe os dados válidos do empréstimo.' using errcode='22023';end if;

  contract_date:=(p_payload->>'contractDate')::date;
  first_due:=(p_payload->>'firstDueDate')::date;
  installment_count:=(p_payload->>'installmentCount')::integer;
  last_due:=(first_due+make_interval(months=>installment_count-1))::date;
  if installment_count>360 or last_due>date '9999-12-31' then
    raise exception 'Informe uma agenda de até 360 parcelas em datas válidas.' using errcode='22023';end if;

  case creditor->>'kind'
    when 'EXISTING' then
      if jsonb_typeof(creditor->'id') is distinct from 'string' or creditor-array['kind','id']<>'{}'::jsonb
        or not exists(select from private.third_parties t where t.household_id=p_household and t.id=(creditor->>'id')::uuid) then
        raise exception 'Selecione um credor da família.' using errcode='22023';end if;
    when 'NEW' then
      if jsonb_typeof(creditor->'name') is distinct from 'string' or creditor-array['kind','name']<>'{}'::jsonb
        or length(btrim(creditor->>'name')) not between 2 and 120 then
        raise exception 'Informe o nome do credor.' using errcode='22023';end if;
      if exists(select from private.third_parties t where t.household_id=p_household
        and lower(btrim(t.name))=lower(btrim(creditor->>'name'))) then
        raise exception 'Selecione o credor que já existe nesta família.' using errcode='22023';end if;
      p_payload:=jsonb_set(p_payload,'{creditor,name}',to_jsonb(btrim(creditor->>'name')));
    else raise exception 'Selecione ou cadastre um credor.' using errcode='22023';
  end case;

  if not (case policy->>'mode'
    when 'CUSTOM_AMOUNT' then policy-array['mode','amounts']='{}'::jsonb
    when 'CUSTOM_PERCENT' then policy-array['mode','points']='{}'::jsonb
    when 'PERSONAL_A' then policy-'mode'='{}'::jsonb
    when 'PERSONAL_B' then policy-'mode'='{}'::jsonb
    when 'HALF' then policy-'mode'='{}'::jsonb
    when 'INCOME_RATIO' then policy-'mode'='{}'::jsonb
    else false end) then raise exception 'Informe uma responsabilidade válida.' using errcode='22023';end if;

  principal:=private.cash_loan_cents(p_payload->'principalCents',true,true);
  charges:=private.cash_loan_cents(p_payload->'chargesCents',true);
  original_total:=private.cash_loan_cents(p_payload->'totalToRepayCents',true,true);
  if forgiveness<>'null'::jsonb then
    if jsonb_typeof(forgiveness) is distinct from 'object' or forgiveness-array['cents','reason']<>'{}'::jsonb
      or jsonb_typeof(forgiveness->'reason') is distinct from 'string' or length(btrim(forgiveness->>'reason')) not between 3 and 500
      or num_nulls(principal,charges,original_total)>0 then
      raise exception 'Informe composição e motivo do perdão.' using errcode='22023';end if;
    discount:=private.cash_loan_cents(forgiveness->'cents',false,true);
    p_payload:=jsonb_set(p_payload,'{forgiveness,reason}',to_jsonb(btrim(forgiveness->>'reason')));
  end if;
  if (original_total<principal and discount=0) or principal+charges-discount<>original_total then
    raise exception 'A composição informada deve somar ao total do acordo.' using errcode='22023';end if;

  case origin->>'kind'
    when 'NEW' then
      if origin-array['kind','transactionId','transactionVersion','confirmCash']<>'{}'::jsonb
        or jsonb_typeof(origin->'transactionId') is distinct from 'string'
        or jsonb_typeof(origin->'transactionVersion') is distinct from 'number'
        or origin->>'transactionVersion'!~'^[1-9][0-9]{0,9}$'
        or jsonb_typeof(origin->'confirmCash') is distinct from 'boolean'
        or num_nulls(principal,charges,original_total)>0 then
        raise exception 'Informe a entrada e a composição do novo empréstimo.' using errcode='22023';end if;
      select * into movement from private.bank_transactions t
        where t.household_id=p_household and t.id=(origin->>'transactionId')::uuid;
      if not found then raise exception 'Entrada indisponível nesta família.' using errcode='42501';end if;
      select * into account from private.accounts a where a.household_id=p_household and a.id=movement.account_id;
      if not found then raise exception 'Conta da entrada indisponível.' using errcode='22023';end if;
      if movement.version<>(origin->>'transactionVersion')::int then
        raise exception 'A entrada mudou. Revise a prévia.' using errcode='40001';end if;
      if not private.cash_loan_receipt_available(movement,account.type) or movement.cents<>principal then
        raise exception 'Selecione uma entrada elegível com o valor do principal.' using errcode='22023';end if;
      manual_pending:=movement.source='MANUAL' and account.type='CASH' and movement.status='PENDING';
      if (origin->>'confirmCash')::boolean<>manual_pending then
        raise exception 'Confirme explicitamente a entrada manual de dinheiro.' using errcode='22023';end if;
      if not private.bank_reconciliation_month_open(p_household,movement.civil_date) then
        raise exception 'A competência da entrada está fechada.' using errcode='P0901';end if;
      receipt_preview:=jsonb_build_object('id',movement.id,'version',movement.version,'accountId',account.id,
        'accountName',account.name,'receivedOn',movement.civil_date,'previousEconomicType',movement.economic_type);
      outstanding:=original_total; schedule_principal:=principal; schedule_charges:=charges;
    when 'OPENING' then
      if not origin ?& array['kind','asOfDate','balanceCents','remainingPrincipalCents','remainingChargesCents','priorPaidCount','priorPaidCents']
        or origin-array['kind','asOfDate','balanceCents','remainingPrincipalCents','remainingChargesCents','priorPaidCount','priorPaidCents']<>'{}'::jsonb
        or jsonb_typeof(origin->'asOfDate') is distinct from 'string' or origin->>'asOfDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or (origin->'priorPaidCount'<>'null'::jsonb and (jsonb_typeof(origin->'priorPaidCount')<>'number'
          or origin->>'priorPaidCount'!~'^(0|[1-9][0-9]{0,9})$' or (origin->>'priorPaidCount')::numeric>2147483647)) then
        raise exception 'Informe a data e o saldo histórico do empréstimo.' using errcode='22023';end if;
      perform (origin->>'asOfDate')::date;
      outstanding:=private.cash_loan_cents(origin->'balanceCents',false,true);
      schedule_principal:=private.cash_loan_cents(origin->'remainingPrincipalCents',true);
      schedule_charges:=private.cash_loan_cents(origin->'remainingChargesCents',true);
      paid:=private.cash_loan_cents(origin->'priorPaidCents',true);
      if (schedule_principal is null)<>(schedule_charges is null) or schedule_principal+schedule_charges<>outstanding then
        raise exception 'Os valores restantes devem somar ao saldo de abertura.' using errcode='22023';end if;
      if outstanding>original_total or outstanding+paid<>original_total then
        raise exception 'O saldo de abertura e o valor pago devem corresponder ao total informado.' using errcode='22023';end if;
    else raise exception 'Selecione como a dívida foi reconhecida.' using errcode='22023';
  end case;
  if installment_count>outstanding then raise exception 'Cada prestação deve ter pelo menos um centavo.' using errcode='22023';end if;
  if exists(select from generate_series(0,installment_count-1) as seq(month_offset)
    where not private.bank_reconciliation_month_open(p_household,(first_due+make_interval(months=>seq.month_offset))::date)) then
    raise exception 'Há uma competência de prestação fechada.' using errcode='P0901';end if;

  p_payload:=jsonb_set(p_payload,'{description}',to_jsonb(description));
  full_approval:=private.approve_purchase(p_household,jsonb_build_object('description',description,
    'period',date_trunc('month',contract_date::timestamp)::date,'dueDate',first_due,'total',outstanding::text,
    'components',jsonb_build_array(jsonb_build_object('description',description,'kind','BASE','cents',outstanding::text,'policy',policy))));
  if policy->>'mode'='INCOME_RATIO' and full_approval#>>'{incomeBasis,status}' is distinct from 'confirmed' then
    raise exception 'Confirme as rendas da competência do contrato para adotar este rateio.' using errcode='22023';end if;
  members:=full_approval->'members';
  weights:=array[(full_approval#>>'{components,0,snapshot,weights,0}')::bigint,(full_approval#>>'{components,0,snapshot,weights,1}')::bigint];
  gross:=schedule_principal+schedule_charges;

  for sequence in 1..installment_count loop
    due_on:=(first_due+make_interval(months=>sequence-1))::date;
    posting_period:=date_trunc('month',due_on::timestamp)::date;
    net:=outstanding/installment_count+(sequence>installment_count-mod(outstanding,installment_count))::int;
    net_prefix:=net_prefix+net;
    current_net:=private.allocate_pair(net_prefix,weights[1],weights[2]);
    net_a:=current_net[1]-previous_net[1];net_b:=current_net[2]-previous_net[2];previous_net:=current_net;
    if gross is null then
      components:=jsonb_build_array(private.cash_loan_preview_component('UNDECOMPOSED_BALANCE',net_a,net_b));
    else
      -- Apuração por prefixo conserva a cota líquida de cada integrante mesmo com perdão elevado.
      gross_prefix:=div(gross::numeric*net_prefix,outstanding)::bigint;
      current_discount:=private.allocate_pair(gross_prefix-net_prefix,weights[1],weights[2]);
      discount_a:=current_discount[1]-previous_discount[1];discount_b:=current_discount[2]-previous_discount[2];
      gross_a:=net_a+discount_a;gross_b:=net_b+discount_b;
      principal_mid:=div(schedule_principal::numeric*(gross_previous+gross_a),gross)::bigint;
      principal_prefix:=div(schedule_principal::numeric*gross_prefix,gross)::bigint;
      components:='[]';
      if principal_prefix>principal_previous then
        components:=components||jsonb_build_array(private.cash_loan_preview_component('PRINCIPAL',
          principal_mid-principal_previous,principal_prefix-principal_mid));end if;
      if gross_a+gross_b>principal_prefix-principal_previous then
        components:=components||jsonb_build_array(private.cash_loan_preview_component('CHARGE',
          gross_a-principal_mid+principal_previous,gross_b-principal_prefix+principal_mid));end if;
      if discount_a+discount_b>0 then
        components:=components||jsonb_build_array(private.cash_loan_preview_component('FORGIVENESS',-discount_a,-discount_b));end if;
      principal_previous:=principal_prefix;gross_previous:=gross_prefix;previous_discount:=current_discount;
    end if;
    installments:=installments||jsonb_build_array(jsonb_build_object('sequence',sequence,'period',posting_period,
      'dueDate',due_on,'totalCents',net::text,'shares',jsonb_build_array(net_a::text,net_b::text),'components',components));
  end loop;
  if first_due<(now() at time zone 'America/Fortaleza')::date then warnings:=warnings||'"PAST_DUE"'::jsonb;end if;
  if gross is null then warnings:=warnings||'"UNDECOMPOSED_BALANCE"'::jsonb;end if;
  return jsonb_build_object('fullApproval',full_approval,'preview',jsonb_build_object('payload',p_payload,'receipt',receipt_preview,
    'outstandingCents',outstanding::text,'composition',case when gross is null then 'PENDING' else 'COMPLETE' end,
    'firstDueDate',first_due,'lastDueDate',last_due,'approval',jsonb_build_object('members',members,'shares',full_approval->'shares',
      'incomeBasis',full_approval->'incomeBasis'),'installments',installments,'warnings',warnings));
end;$$;

create function public.list_cash_loan_receipts(p_period date,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; total bigint:=0; rows jsonb:='[]';
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01'
    or extract(day from p_period)<>1 or p_page is null or p_page<1 then
    return private.sync_error('VALIDATION_ERROR','Informe o mês e uma página válidos.');end if;
  if private.bank_reconciliation_month_open(actor.household_id,p_period) then
    with eligible as materialized (
      select t.id,t.version,t.account_id,t.civil_date,t.original_description,t.cents,t.economic_type,a.name,
        (t.source='MANUAL' and a.type='CASH' and t.status='PENDING') as requires_cash_confirmation
      from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
      where t.household_id=actor.household_id and t.period=p_period and t.direction='IN' and t.import_undone_at is null
        and a.type in('BANK','CASH') and t.economic_type in('UNCLASSIFIED','LOAN_RECEIPT')
        and private.cash_loan_receipt_available(t,a.type)
    ), page as (
      select * from eligible order by civil_date desc,id limit 20 offset (p_page::bigint-1)*20
    )
    select (select count(*) from eligible),coalesce(jsonb_agg(jsonb_build_object('id',p.id,'version',p.version,
      'accountId',p.account_id,'accountName',p.name,'civilDate',p.civil_date,'description',p.original_description,
      'cents',p.cents::text,'economicType',p.economic_type,'requiresCashConfirmation',p.requires_cash_confirmation)
      order by p.civil_date desc,p.id),'[]'::jsonb)
      into total,rows from page p;
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('page',p_page,'pageSize',20,'total',total,'rows',rows),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Entradas indisponíveis nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.preview_cash_loan(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.duplicate_actor();
  return jsonb_build_object('ok',true,'data',private.plan_cash_loan(actor.household_id,p_payload)->'preview',
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Entrada indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados do empréstimo.');
end;$$;

create function private.write_cash_loan_installment(p_household uuid,p_loan uuid,p_description text,p_approval jsonb,p_installment jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare
  components jsonb; item jsonb; new_obligation uuid; new_component uuid; position smallint:=0;
begin
  select jsonb_agg(jsonb_build_object('description',case c.value->>'kind'
      when 'PRINCIPAL' then 'Principal' when 'CHARGE' then 'Encargos'
      when 'FORGIVENESS' then 'Perdão' else 'Saldo sem composição' end,
    'kind',case c.value->>'kind' when 'FORGIVENESS' then 'DISCOUNT' when 'CHARGE' then 'FEE' else 'BASE' end,
    'cents',abs((c.value->>'signedCents')::bigint)::text,'signedCents',c.value->'signedCents','shares',c.value->'shares',
    'policy',jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',part.weights),
    'snapshot',jsonb_build_object('mode','CUSTOM_AMOUNT','weights',part.weights),
    'categoryId',null,'debtComponent',c.value->>'kind') order by c.n) into components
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
    insert into private.obligation_components(household_id,obligation_id,position,description,kind,cents,snapshot)
      values(p_household,new_obligation,position,item->>'description',item->>'kind',(item->>'signedCents')::bigint,item)
      returning id into new_component;
    insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
      select p_household,new_component,(p_approval->'members'->>i)::uuid,
        (item->'snapshot'->'weights'->>i)::bigint,(item->'shares'->>i)::bigint,item->'snapshot'
      from generate_series(0,1) i;
  end loop;
end;$$;

create function public.create_cash_loan(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members; saved private.operation_keys; plan jsonb; preview jsonb; payload jsonb; origin jsonb;
  item jsonb; selected_creditor uuid; new_loan uuid; movement_id uuid; movement_version integer; source_ids uuid[]:='{}';
  confirm_cash boolean:=false; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb;
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception 'Informe o motivo e a versão do empréstimo.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  actor:=private.duplicate_actor();

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='create_cash_loan' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  if p_version<>0 then raise exception 'A criação exige uma prévia atual.' using errcode='40001';end if;

  plan:=private.plan_cash_loan(actor.household_id,p_payload);
  preview:=plan->'preview';
  if preview is distinct from p_preview then raise exception 'Os termos ou a entrada mudaram. Revise a prévia.' using errcode='40001';end if;
  payload:=preview->'payload';origin:=payload->'receipt';

  if payload#>>'{creditor,kind}'='EXISTING' then
    selected_creditor:=(payload#>>'{creditor,id}')::uuid;
  else
    insert into private.third_parties(household_id,name) values(actor.household_id,payload#>>'{creditor,name}')
      returning id into selected_creditor;
  end if;
  if origin->>'kind'='NEW' then
    movement_id:=(origin->>'transactionId')::uuid;
    movement_version:=(origin->>'transactionVersion')::integer;
    confirm_cash:=(origin->>'confirmCash')::boolean;
    select array_agg(g.id order by g.id) into source_ids from private.identity_group(actor.household_id,movement_id) g;
    update private.bank_transactions t set economic_type='LOAN_RECEIPT',category_id=null,review_state='CONFIRMED',
      reviewed_by=actor.id,reviewed_at=clock_timestamp(),status='POSTED',
      confirmed_by=case when confirm_cash then actor.id else t.confirmed_by end,
      confirmed_at=case when confirm_cash then clock_timestamp() else t.confirmed_at end,
      version=t.version+1,updated_at=clock_timestamp()
      where t.household_id=actor.household_id and t.id=movement_id and t.version=movement_version;
    if not found then raise exception 'A entrada mudou. Revise a prévia.' using errcode='40001';end if;
  end if;
  insert into private.commitments(household_id,kind,description,contract_date,total_cents,installment_count,first_period,first_due_date,approval)
    values(actor.household_id,'CASH_LOAN',payload->>'description',(payload->>'contractDate')::date,(preview->>'outstandingCents')::bigint,
      (payload->>'installmentCount')::integer,(preview#>>'{installments,0,period}')::date,(preview->>'firstDueDate')::date,
      plan->'fullApproval') returning id into new_loan;
  insert into private.debt_terms(loan_id,household_id,third_party_id,principal_cents,charges_cents,total_to_repay_cents,
      forgiveness_cents,forgiveness_reason,receipt_transaction_id,receipt_transaction_version,receipt_source_ids,opening_date,
      opening_balance_cents,opening_principal_cents,opening_charges_cents,opening_paid_count,opening_paid_cents,preview)
    values (new_loan,actor.household_id,selected_creditor,(payload->>'principalCents')::bigint,(payload->>'chargesCents')::bigint,
      (payload->>'totalToRepayCents')::bigint,(payload#>>'{forgiveness,cents}')::bigint,payload#>>'{forgiveness,reason}',
      movement_id,movement_version,source_ids,(origin->>'asOfDate')::date,(origin->>'balanceCents')::bigint,
      (origin->>'remainingPrincipalCents')::bigint,(origin->>'remainingChargesCents')::bigint,(origin->>'priorPaidCount')::integer,
      (origin->>'priorPaidCents')::bigint,preview);
  for item in select value from jsonb_array_elements(preview->'installments') loop
    perform private.write_cash_loan_installment(actor.household_id,new_loan,payload->>'description',preview->'approval',item);
  end loop;

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'cash_loan.create',new_loan,jsonb_build_object('after',preview),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',new_loan),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'create_cash_loan',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Entrada ou credor indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A entrada ou os termos mudaram. Revise a prévia.');
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados do empréstimo.');
end;$$;

alter function private.plan_transaction_classification(uuid,jsonb) rename to plan_transaction_classification_before_cash_loans;
create function private.plan_transaction_classification(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if jsonb_typeof(p_payload->'records')='array' then
    if private.debt_receipt_source_used(p_household,array(select (r.value->>'id')::uuid from jsonb_array_elements(p_payload->'records') r)) then
      raise exception 'A origem está vinculada a um empréstimo.' using errcode='22023';end if;
    if exists(select from jsonb_array_elements(p_payload->'records') r join private.obligations o
      on o.household_id=p_household and o.id=(r.value->>'obligationId')::uuid
      join private.debt_terms d on d.household_id=o.household_id and d.loan_id=o.commitment_id) then
      raise exception 'A classificação de consumo não pode vincular prestação de empréstimo.' using errcode='22023';end if;
  end if;
  return private.plan_transaction_classification_before_cash_loans(p_household,p_payload);
end;$$;

alter function private.approve_manual_entry(uuid,jsonb) rename to approve_manual_entry_before_cash_loans;
create function private.approve_manual_entry(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if p_payload->>'obligationId' is not null and exists(select from private.obligations o
    join private.debt_terms d on d.household_id=o.household_id and d.loan_id=o.commitment_id
    where o.household_id=p_household and o.id=(p_payload->>'obligationId')::uuid) then
    raise exception 'A saída comum não pode vincular prestação de empréstimo.' using errcode='22023';end if;
  return private.approve_manual_entry_before_cash_loans(p_household,p_payload);
end;$$;

alter function private.evaluate_classification_rules(uuid,uuid[]) rename to evaluate_classification_rules_before_cash_loans;
create function private.evaluate_classification_rules(p_household uuid,p_ids uuid[]) returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform private.evaluate_classification_rules_before_cash_loans(p_household,
    array(select t.id from unnest(p_ids) t(id) where not private.debt_receipt_source_used(p_household,array[t.id])));
end;$$;

alter function private.duplicate_block(uuid,uuid,uuid,boolean) rename to duplicate_block_before_cash_loans;
create function private.duplicate_block(p_household uuid,p_canonical uuid,p_shadow uuid,p_reversal boolean default false) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if private.debt_receipt_source_used(p_household,array[p_canonical,p_shadow]) then
    return jsonb_build_object('code','VALIDATION_ERROR','reason','Um empréstimo mantém esta origem vinculada.');end if;
  return private.duplicate_block_before_cash_loans(p_household,p_canonical,p_shadow,p_reversal);
end;$$;

alter function private.file_undo_preview(uuid,uuid) rename to file_undo_preview_before_cash_loans;
create function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
  result:=private.file_undo_preview_before_cash_loans(p_household,p_batch);
  if result#>>'{blocked,code}' is distinct from 'PERIOD_CLOSED' and private.debt_receipt_source_used(p_household,
    array(select t.id from private.bank_transactions t where t.household_id=p_household and t.import_batch_id=p_batch
      union select r.transaction_id from private.import_rows r where r.household_id=p_household and r.batch_id=p_batch))
  then return jsonb_set(result,'{blocked}',jsonb_build_object('code','VALIDATION_ERROR','reason','Um empréstimo mantém este arquivo vinculado.'));end if;
  return result;
end;$$;

alter function private.rule_undo_preview(uuid,uuid) rename to rule_undo_preview_before_cash_loans;
create function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
begin
  if exists(select from private.classification_rule_applications a where a.household_id=p_household and a.id=p_id and a.state='APPLIED'
    and private.debt_receipt_source_used(p_household,array[a.transaction_id])) then
    raise exception 'Um empréstimo mantém esta classificação vinculada.' using errcode='22023';end if;
  return private.rule_undo_preview_before_cash_loans(p_household,p_id);
end;$$;

revoke all on function private.debt_receipt_source_used(uuid,uuid[]),
  private.cash_loan_receipt_available(private.bank_transactions,text),private.cash_loan_cents(jsonb,boolean,boolean),
  private.cash_loan_preview_component(text,bigint,bigint),private.plan_cash_loan(uuid,jsonb),
  private.write_cash_loan_installment(uuid,uuid,text,jsonb,jsonb),
  private.plan_transaction_classification(uuid,jsonb),private.approve_manual_entry(uuid,jsonb),
  private.evaluate_classification_rules(uuid,uuid[]),private.duplicate_block(uuid,uuid,uuid,boolean),
  private.file_undo_preview(uuid,uuid),private.rule_undo_preview(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.list_cash_loan_receipts(date,integer),public.preview_cash_loan(jsonb),
  public.create_cash_loan(jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.list_cash_loan_receipts(date,integer),public.preview_cash_loan(jsonb),
  public.create_cash_loan(jsonb,jsonb,integer,uuid,text) to authenticated;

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
    select item.obligation_id,item.category_id,item.cents::numeric as cents,case when o.kind='CASH_LOAN' then 'FINANCING' else c.kind end as kind,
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
      and (o.kind<>'CASH_LOAN' or item.is_charge)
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

create or replace view public.obligations_read with(security_invoker=true) as
  select o.id,o.household_id,o.commitment_id,c.description,o.period,o.due_date,o.total_cents::text as total,o.version,o.snapshot,o.created_at,
    card.account_id as card_purchase_account_id,c.kind as commitment_kind
  from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  left join private.card_purchase_occurrences r on r.household_id=o.household_id and r.effective_obligation_id=o.id
  left join private.commitments card on card.household_id=r.household_id and card.id=r.commitment_id;
create or replace view public.obligations_history_read with(security_invoker=true) as
  select o.id,o.household_id,o.commitment_id,c.description,o.period,o.due_date,o.total_cents::text as total,o.version,o.snapshot,o.created_at,
    exists(select from private.classification_rule_applications a where a.household_id=o.household_id and a.generated_obligation_id=o.id and a.state='UNDONE') as cancelled,
    r.occurrence_id as retired_by_occurrence_id,occ.effective_obligation_id as replacement_obligation_id,r.created_by as retired_by,r.created_at as retired_at,
    r.reason as retirement_reason,c.kind as commitment_kind
  from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  left join private.card_purchase_retirements r on r.household_id=o.household_id and r.obligation_id=o.id
  left join private.card_purchase_occurrences occ on occ.household_id=r.household_id and occ.id=r.occurrence_id;
