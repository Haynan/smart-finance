create table private.payment_funding (
  household_id uuid not null,
  payment_id uuid not null,
  payment_version integer not null check (payment_version>0),
  basis jsonb not null check (jsonb_typeof(basis)='object'),
  primary key(payment_id,payment_version),
  foreign key(household_id,payment_id) references private.payments(household_id,id)
);
create index payment_funding_household on private.payment_funding(household_id,payment_id,payment_version);
alter table private.payment_funding enable row level security;
revoke all on private.payment_funding from public,anon,authenticated,service_role;
grant select on private.payment_funding to authenticated;
create policy payment_funding_read on private.payment_funding for select to authenticated
using(private.financial_member(household_id));

create view public.payment_funding_read with(security_invoker=true) as
select household_id,payment_id,payment_version,basis from private.payment_funding;
revoke all on public.payment_funding_read from public,anon,authenticated,service_role;
grant select on public.payment_funding_read to authenticated;

create function private.payment_funding_coverage(
  p_household uuid,p_payment uuid,p_allocations jsonb,p_reversal boolean,p_provisional boolean,p_paid_on date
)
returns table(obligation_id uuid,loan_a bigint,loan_b bigint,chronology_ok boolean)
language sql stable security invoker set search_path='' as $$
with proposed as (
  select (a->>'obligationId')::uuid id,
    sum((a#>>'{financed,0}')::bigint)::bigint a,
    sum((a#>>'{financed,1}')::bigint)::bigint b
  from jsonb_array_elements(p_allocations) e(a) group by 1
), approved as (
  select p.id,p.a,p.b,
    sum(f.purchase_share_a) share_a,sum(f.purchase_share_b) share_b,
    coalesce(sum(f.purchase_share_a) filter(where p_paid_on is null or t.civil_date<=p_paid_on),0) received_a,
    coalesce(sum(f.purchase_share_b) filter(where p_paid_on is null or t.civil_date<=p_paid_on),0) received_b,
    coalesce(bool_or(t.civil_date>p_paid_on),false) has_later_receipt
  from proposed p
  join private.active_funding_links f on f.household_id=p_household and f.obligation_id=p.id
  join private.debt_terms d on d.household_id=f.household_id and d.loan_id=f.loan_id
  join private.bank_transactions t on t.household_id=d.household_id and t.id=d.receipt_transaction_id
  group by p.id,p.a,p.b
), posted as (
  select (line->>'obligationId')::uuid id,p.id payment_id,
    (line#>>'{shares,0}')::bigint a,(line#>>'{shares,1}')::bigint b
  from private.payment_funding f join private.payments p on p.household_id=f.household_id
    and p.id=f.payment_id and p.version=f.payment_version
    and (p.status='CONFIRMED' or (p_provisional and p.status='PROVISIONAL' and p.id is distinct from p_payment))
  cross join lateral jsonb_array_elements(f.basis->'allocations') e(line)
  where f.household_id=p_household
), prior as (
  select a.obligation_id,sum(a.financed_a_cents)::bigint a,sum(a.financed_b_cents)::bigint b
  from private.payments p join private.payment_allocations a on a.household_id=p.household_id
    and a.payment_id=p.id and a.payment_version=p.version
  where p.household_id=p_household and p.id=p_payment and p.status='CONFIRMED'
  group by a.obligation_id
), capacity as (
  select p.*,
    p.received_a-coalesce(s.other_a,0) cap_a,p.received_b-coalesce(s.other_b,0) cap_b,
    coalesce(s.other_a,0) used_loan_a,coalesce(s.other_b,0) used_loan_b,
    coalesce(r.a,0) gross_a,coalesce(r.b,0) gross_b,
    least(p.a,coalesce(s.same_a,0)) kept_a,least(p.b,coalesce(s.same_b,0)) kept_b
  from approved p left join prior r on r.obligation_id=p.id
  cross join lateral (
    select sum(s.a) filter(where s.payment_id is distinct from p_payment) other_a,
      sum(s.b) filter(where s.payment_id is distinct from p_payment) other_b,
      sum(s.a) filter(where s.payment_id=p_payment) same_a,
      sum(s.b) filter(where s.payment_id=p_payment) same_b
    from posted s where s.id=p.id
  ) s
), covered as (
  select c.*,
    (c.kept_a+case when p_reversal then 0 else least(greatest(c.cap_a-c.kept_a,0),greatest(c.a-c.gross_a,0)) end)::bigint loan_a,
    (c.kept_b+case when p_reversal then 0 else least(greatest(c.cap_b-c.kept_b,0),greatest(c.b-c.gross_b,0)) end)::bigint loan_b
  from capacity c
)
select c.id,c.loan_a,c.loan_b,
  case when c.has_later_receipt then coalesce((
    select c.a-c.loan_a<=greatest(b.due_a-c.share_a-usage.own_a,0)
      and c.b-c.loan_b<=greatest(b.due_b-c.share_b-usage.own_b,0)
    from private.card_bill_adjustment_balance(p_household,c.id,p_payment) b
    cross join lateral (
      select greatest(coalesce(sum(a.financed_a_cents),0)-c.used_loan_a,0) own_a,
        greatest(coalesce(sum(a.financed_b_cents),0)-c.used_loan_b,0) own_b
      from private.payment_allocations a
      join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      where a.household_id=p_household and a.obligation_id=c.id and p.id is distinct from p_payment
        and (p.status='CONFIRMED' or (p_provisional and p.status='PROVISIONAL'))
    ) usage
  ),false) else true end
from covered c;
$$;
revoke all on function private.payment_funding_coverage(uuid,uuid,jsonb,boolean,boolean,date) from public,anon,authenticated,service_role;

create function private.with_payment_funding(p_household uuid,q jsonb,p_explicit jsonb,p_reversal boolean default false)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  selected_payment uuid:=(q->>'paymentId')::uuid;
  total_a bigint:=(q#>>'{contributions,0}')::bigint;
  total_b bigint:=(q#>>'{contributions,1}')::bigint;
  pending_a bigint:=coalesce((q#>>'{pendingContributions,0}')::bigint,0);
  pending_b bigint:=coalesce((q#>>'{pendingContributions,1}')::bigint,0);
  due_a bigint;
  due_b bigint;
  loan_a bigint;
  loan_b bigint;
  loan_total bigint;
  chronology_ok boolean;
  paid_a bigint:=total_a-pending_a;
  paid_b bigint:=total_b-pending_b;
  old_funding jsonb;
  old_loan_a bigint:=0;
  old_loan_b bigint:=0;
  old_paid_a bigint;
  old_paid_b bigint;
  own_pair bigint[];
  loan_pair bigint[];
  minimum_a bigint;
  maximum_a bigint;
  lines jsonb;
  credit bigint[];
begin
  select coalesce(sum((a#>>'{financed,0}')::bigint),0),coalesce(sum((a#>>'{financed,1}')::bigint),0)
    into due_a,due_b from jsonb_array_elements(q->'allocations') a;
  select coalesce(sum(c.loan_a),0),coalesce(sum(c.loan_b),0),jsonb_agg(
    jsonb_build_object('obligationId',c.obligation_id,'shares',jsonb_build_array(c.loan_a::text,c.loan_b::text))
    order by c.obligation_id) filter(where c.loan_a+c.loan_b>0),coalesce(bool_and(c.chronology_ok),true)
    into loan_a,loan_b,lines,chronology_ok
  from private.payment_funding_coverage(
    p_household,selected_payment,q->'allocations',p_reversal,coalesce(q->'confirmed'='false'::jsonb,false),
    case when not p_reversal then (q->>'paidOn')::date end
  ) c;
  loan_total:=loan_a+loan_b;
  if not chronology_ok then
    raise exception 'A saída excede os recursos próprios e os empréstimos recebidos até a data. Revise a origem da compra.' using errcode='22023';
  end if;
  if p_explicit is not null and (jsonb_typeof(p_explicit)<>'string' or (p_explicit#>>'{}') !~ '^(0|[1-9][0-9]{0,14})$') then
    raise exception 'Informe em centavos a parte do empréstimo usada pelo primeiro integrante.' using errcode='22023';end if;
  select f.basis,a.cents-a.pending_cents,b.cents-b.pending_cents,
    coalesce((f.basis#>>'{contributions,0}')::bigint,0),
    coalesce((f.basis#>>'{contributions,1}')::bigint,0)
  into old_funding,old_paid_a,old_paid_b,old_loan_a,old_loan_b
  from private.payments p left join private.payment_funding f on f.household_id=p.household_id
    and f.payment_id=p.id and f.payment_version=p.version
  join private.payment_contributions a on a.payment_id=p.id and a.payment_version=p.version and a.member_id=p.member_a
  join private.payment_contributions b on b.payment_id=p.id and b.payment_version=p.version and b.member_id=p.member_b
  where p.household_id=p_household and p.id=selected_payment and p.status='CONFIRMED';
  old_loan_a:=coalesce(old_loan_a,0);old_loan_b:=coalesce(old_loan_b,0);
  old_paid_a:=coalesce(old_paid_a,0);old_paid_b:=coalesce(old_paid_b,0);
  if p_reversal and old_funding is not null then
    loan_pair:=case when loan_total=0 then array[0,0]::bigint[]
      else private.allocate_pair(loan_total,old_loan_a,old_loan_b) end;
    own_pair:=case when due_a+due_b=loan_total then array[0,0]::bigint[]
      else private.allocate_pair(due_a+due_b-loan_total,old_paid_a-old_loan_a,old_paid_b-old_loan_b) end;
    paid_a:=own_pair[1]+loan_pair[1];paid_b:=own_pair[2]+loan_pair[2];
    pending_a:=total_a-paid_a;pending_b:=total_b-paid_b;
    q:=q||jsonb_build_object('pendingCents',(pending_a+pending_b)::text,
      'pendingContributions',jsonb_build_array(pending_a::text,pending_b::text));
  elsif loan_total>0 then
    minimum_a:=greatest(old_loan_a,loan_total-old_loan_b-(paid_b-old_paid_b));
    maximum_a:=least(old_loan_a+(paid_a-old_paid_a),loan_total-old_loan_b);
    if minimum_a>maximum_a or (minimum_a<>maximum_a and p_explicit is null) then
      raise exception 'Informe quanto do empréstimo foi usado pelo primeiro integrante. A prévia deve preservar a origem já confirmada.' using errcode='22023';end if;
    loan_pair:=array[coalesce(old_loan_a+(p_explicit#>>'{}')::bigint,minimum_a),0];
    loan_pair[2]:=loan_total-loan_pair[1];
    if loan_pair[1] not between minimum_a and maximum_a then
      raise exception 'A parte do empréstimo excede os aportes físicos ou muda a origem preservada.' using errcode='22023';end if;
  else
    if coalesce((p_explicit#>>'{}')::bigint,0)<>0 then
      raise exception 'Nenhum valor desta aplicação está vinculado a um empréstimo.' using errcode='22023';end if;
    return q-'funding';
  end if;
  credit:=private.contribution_credits(paid_a-loan_pair[1],paid_b-loan_pair[2],due_a-loan_a,due_b-loan_b);
  q:=(q-'funding')||jsonb_build_object('credits',jsonb_build_array(credit[1]::text,credit[2]::text));
  if loan_total>0 then
    q:=q||jsonb_build_object('funding',jsonb_build_object(
      'contributions',jsonb_build_array(loan_pair[1]::text,loan_pair[2]::text),
      'responsibility',jsonb_build_array(loan_a::text,loan_b::text),'allocations',lines));
  end if;
  return q;
end;
$$;
revoke all on function private.with_payment_funding(uuid,jsonb,jsonb,boolean) from public,anon,authenticated,service_role;

create function private.save_payment_funding(p_household uuid,p_payment uuid,p_version integer,q jsonb)
returns void language sql volatile security invoker set search_path='' as $$
  insert into private.payment_funding(household_id,payment_id,payment_version,basis)
  select p_household,p_payment,p_version,q->'funding' where q?'funding';
$$;
revoke all on function private.save_payment_funding(uuid,uuid,integer,jsonb) from public,anon,authenticated,service_role;

alter function private.plan_payment(uuid,jsonb) rename to plan_payment_before_purchase_funding;
create function private.plan_payment(p_household uuid,p_payload jsonb) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.with_payment_funding(p_household,
    private.plan_payment_before_purchase_funding(p_household,p_payload-'borrowedContributionA'),
    p_payload->'borrowedContributionA');
$$;
revoke all on function private.plan_payment(uuid,jsonb) from public,anon,authenticated,service_role;

alter function private.plan_bank_reconciliation(uuid,jsonb) rename to plan_bank_reconciliation_before_purchase_funding;
create function private.plan_bank_reconciliation(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare plan jsonb;
begin
  plan:=private.plan_bank_reconciliation_before_purchase_funding(p_household,p_payload-'borrowedContributionA');
  return jsonb_set(plan,'{preview}',private.with_payment_funding(p_household,plan->'preview',p_payload->'borrowedContributionA'));
end;
$$;
revoke all on function private.plan_bank_reconciliation(uuid,jsonb) from public,anon,authenticated,service_role;

alter function private.plan_card_bill_payment(uuid,jsonb) rename to plan_card_bill_payment_before_purchase_funding;
create function private.plan_card_bill_payment(p_household uuid,p_payload jsonb) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.with_payment_funding(p_household,
    private.plan_card_bill_payment_before_purchase_funding(p_household,p_payload-'borrowedContributionA'),
    p_payload->'borrowedContributionA')||
      case when p_payload?'borrowedContributionA'
        then jsonb_build_object('borrowedContributionA',p_payload->'borrowedContributionA') else '{}'::jsonb end;
$$;
revoke all on function private.plan_card_bill_payment(uuid,jsonb) from public,anon,authenticated,service_role;

alter function private.plan_bank_reconciliation_reversal(uuid,jsonb) rename to plan_bank_reversal_before_purchase_funding;
create function private.plan_bank_reconciliation_reversal(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare plan jsonb;snapshot jsonb;before_a bigint;before_b bigint;predecessor jsonb;older jsonb;selected_payment uuid;
begin
  plan:=private.plan_bank_reversal_before_purchase_funding(p_household,p_payload);
  selected_payment:=(p_payload->>'paymentId')::uuid;
  older:=(private.active_bank_reversal_basis(p_household,selected_payment)).snapshot;
  select v.snapshot into predecessor from private.bank_reconciliation_versions v
    where v.household_id=p_household and v.payment_id=selected_payment
      and v.payment_version=(older->>'paymentVersion')::integer
      and v.payment_version<(p_payload->>'paymentVersion')::integer;
  snapshot:=plan->'paymentSnapshot';
  if (older?'funding' or predecessor?'funding') and predecessor->'contributions'=snapshot->'contributions'
    and predecessor->'pendingContributions'=snapshot->'pendingContributions'
    and (select jsonb_object_agg(a->>'obligationId',a->'financed') from jsonb_array_elements(predecessor->'allocations') a)
      =(select jsonb_object_agg(a->>'obligationId',a->'financed') from jsonb_array_elements(snapshot->'allocations') a) then
    snapshot:=(snapshot-'funding')||jsonb_build_object('credits',predecessor->'credits')||
      case when predecessor?'funding' then jsonb_build_object('funding',predecessor->'funding') else '{}'::jsonb end;
  else
    snapshot:=private.with_payment_funding(p_household,snapshot,null,true);
  end if;
  before_a:=(plan#>>'{preview,creditsBefore,0}')::bigint;
  before_b:=(plan#>>'{preview,creditsBefore,1}')::bigint;
  return jsonb_build_object('paymentSnapshot',snapshot,'preview',(plan->'preview')||
    jsonb_build_object('pendingAfterCents',snapshot->'pendingCents','creditsAfter',snapshot->'credits',
      'creditsDelta',jsonb_build_array(((snapshot#>>'{credits,0}')::bigint-before_a)::text,
        ((snapshot#>>'{credits,1}')::bigint-before_b)::text)));
end;
$$;
revoke all on function private.plan_bank_reconciliation_reversal(uuid,jsonb) from public,anon,authenticated,service_role;

create trigger immutable_payment_funding before update or delete on private.payment_funding
  for each row execute function private.immutable_audit();

alter function private.bank_difference_plan(uuid,jsonb) rename to bank_difference_plan_before_purchase_funding;
create function private.bank_difference_plan(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  plan jsonb;
  selected_obligation uuid;
  selected_payment uuid;
begin
  plan:=private.bank_difference_plan_before_purchase_funding(p_household,p_payload);
  selected_obligation:=(plan#>>'{preview,after,obligationId}')::uuid;
  selected_payment:=(plan#>>'{preview,after,paymentId}')::uuid;
  if plan#>>'{preview,before,obligationVersion}' is distinct from plan#>>'{preview,after,obligationVersion}'
    and exists(select from private.purchase_funding_totals(p_household,selected_obligation) f where f.cents>0) then
    raise exception 'Revise a origem financiada no detalhe da compra antes de alterar a composição.' using errcode='22023';
  end if;
  if plan#>>'{preview,before,paymentVersion}' is distinct from plan#>>'{preview,after,paymentVersion}'
    and (exists(select from private.purchase_funding_totals(p_household,selected_obligation) f where f.cents>0)
      or exists(select from private.payment_funding f join private.payments p on p.household_id=f.household_id
        and p.id=f.payment_id and p.version=f.payment_version where f.household_id=p_household and p.id=selected_payment)) then
    raise exception 'Aplique o saldo na prévia de conciliação que confirma também a origem financiada.' using errcode='22023';
  end if;
  return plan;
end;
$$;
revoke all on function private.bank_difference_plan(uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function public.preview_payment(p_payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;plan jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Confira a segurança e o acesso da sessão.','correlationId',correlation);end if;
  plan:=private.plan_payment(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'data',plan,'version',greatest((plan->>'paymentVersion')::int,1),'correlationId',correlation);
exception when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise o movimento vinculado, as contribuições e a confirmação em espécie.','correlationId',correlation);
  when insufficient_privilege then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data de lançamento em competência aberta.','correlationId',correlation);
  when too_many_rows then return jsonb_build_object('ok',false,'code','ALLOCATION_EXCEEDS_BALANCE','message','O pagamento excede o saldo ainda aberto. Revise os pagamentos confirmados.','correlationId',correlation);
end;
$$;

create or replace function public.record_payment(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;payment private.payments;failure text;correlation uuid:=gen_random_uuid();fingerprint text;result jsonb;plan jsonb;item jsonb;
  created uuid;generation integer;people uuid[];confirmed boolean;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise o motivo e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='record_payment' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  select * into payment from private.payments p where p.household_id=actor.household_id and p.transaction_id=(p_payload->>'transactionId')::uuid;
  if p_version is distinct from coalesce(payment.version,0) then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','O pagamento mudou. Atualize e revise novamente.','correlationId',correlation);end if;
  plan:=private.plan_payment(actor.household_id,p_payload);
  if plan is distinct from p_preview then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A prévia mudou. Revise novamente antes de confirmar.','correlationId',correlation);end if;
  created:=coalesce(payment.id,gen_random_uuid());generation:=coalesce(payment.version,0)+1;confirmed:=(plan->>'confirmed')::boolean;
  people:=array[(plan->'members'->>0)::uuid,(plan->'members'->>1)::uuid];
  if payment.id is null then
    insert into private.payments(id,household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at)
      values(created,actor.household_id,(plan->>'transactionId')::uuid,(plan->>'amount')::bigint,(plan->>'paidOn')::date,(plan->>'date')::date,
        case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end,people[1],people[2],actor.id,case when confirmed then actor.id end,case when confirmed then now() end);
  else
    update private.payments set version=generation,status=case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end,posting_date=(plan->>'date')::date,
      confirmed_by=case when confirmed then actor.id end,confirmed_at=case when confirmed then now() end,updated_at=now() where id=created and household_id=actor.household_id;
  end if;
  insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents)
    values(actor.household_id,created,generation,people[1],(plan->'contributions'->>0)::bigint),(actor.household_id,created,generation,people[2],(plan->'contributions'->>1)::bigint);
  for item in select value from jsonb_array_elements(plan->'allocations') loop
    insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents)
      values(actor.household_id,created,generation,(item->>'obligationId')::uuid,(item->>'cents')::bigint,(item->'financed'->>0)::bigint,(item->'financed'->>1)::bigint);
  end loop;
  perform private.save_payment_funding(actor.household_id,created,generation,plan);
  if confirmed then
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
      values(actor.household_id,created,generation,people[1],(plan->'credits'->>0)::bigint,(plan->>'date')::date,'APPLY'),(actor.household_id,created,generation,people[2],(plan->'credits'->>1)::bigint,(plan->>'date')::date,'APPLY');
    update private.bank_transactions set status='POSTED',confirmed_by=actor.id,confirmed_at=now(),version=version+1,updated_at=now()
      where household_id=actor.household_id and id=(plan->>'transactionId')::uuid and status='PENDING';
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'payment.record',created,
    jsonb_build_object('before',case when payment.id is not null then jsonb_build_object('status',payment.status,'version',payment.version) end,'after',plan||jsonb_build_object('paymentId',created,'status',case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end,'version',generation)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'record_payment',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise o movimento vinculado, as contribuições e a confirmação em espécie.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Pagamento indisponível nesta sessão.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Escolha uma data de lançamento em competência aberta.','correlationId',correlation);
  when too_many_rows then return jsonb_build_object('ok',false,'code','ALLOCATION_EXCEEDS_BALANCE','message','O pagamento excede o saldo ainda aberto. Revise os pagamentos confirmados.','correlationId',correlation);
end;
$$;

create or replace function public.record_bank_reconciliation(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  previous private.payments;
  plan jsonb;
  preview jsonb;
  stored_preview jsonb;
  confirmed_movement private.bank_transactions;
  allocation jsonb;
  report jsonb;
  selected_payment uuid;
  generation integer;
  bank_day date;
  posting_day date;
  correlation uuid:=gen_random_uuid();
  fingerprint text;
  receipt jsonb;
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
  then raise exception 'Revise o motivo e a versão do pagamento.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_bank_reconciliation' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  -- Check the payment generation before recalculating its residual, including concurrent confirmation.
  select * into previous from private.payments p where p.household_id=actor.household_id and p.transaction_id=(p_payload->>'transactionId')::uuid;
  if coalesce(previous.version,0)<>p_version then raise exception 'O pagamento foi atualizado.' using errcode='40001';end if;
  plan:=private.plan_bank_reconciliation(actor.household_id,p_payload);
  preview:=plan->'preview';
  if preview is distinct from p_preview then raise exception 'A origem, o informe ou o saldo mudou.' using errcode='40001';end if;

  stored_preview:=preview;
  if preview->'confirmCash'='true'::jsonb then
    update private.bank_transactions t set status='POSTED',version=t.version+1,confirmed_by=actor.id,
      confirmed_at=clock_timestamp(),updated_at=clock_timestamp()
    where t.household_id=actor.household_id and t.id=(preview->>'transactionId')::uuid
      and t.version=(preview->>'transactionVersion')::integer and t.status='PENDING'
    returning * into confirmed_movement;
    if not found then raise exception 'A saída em espécie foi atualizada.' using errcode='40001';end if;
    plan:=private.bank_reconciliation_origin(confirmed_movement);
    stored_preview:=preview||jsonb_build_object('transactionVersion',confirmed_movement.version,
      'proofStamp',encode(extensions.digest((plan->'proof')::text,'sha256'),'hex'));
  end if;
  selected_payment:=previous.id;
  generation:=p_version+1;
  bank_day:=(preview->>'paidOn')::date;
  posting_day:=coalesce((preview->>'postingDate')::date,bank_day);
  if selected_payment is null then
    insert into private.payments(household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at)
    values(actor.household_id,(preview->>'transactionId')::uuid,(preview->>'amountCents')::bigint,bank_day,bank_day,'CONFIRMED',
      (preview#>>'{members,0}')::uuid,(preview#>>'{members,1}')::uuid,actor.id,actor.id,clock_timestamp())
    returning id into selected_payment;
  else
    if previous.status='CONFIRMED' then
      insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
      select s.household_id,s.payment_id,generation,s.member_id,-s.cents,posting_day,'REVERSE',s.id from private.settlement_postings s
        where s.household_id=actor.household_id and s.payment_id=previous.id and s.payment_version=previous.version and s.kind='APPLY';
      update private.payments set status='REVERSED',version=generation,updated_at=clock_timestamp() where id=selected_payment;
      generation:=generation+1;
    end if;
    update private.payments set status='CONFIRMED',version=generation,posting_date=posting_day,confirmed_by=actor.id,confirmed_at=clock_timestamp(),
      updated_at=clock_timestamp() where id=selected_payment;
  end if;
  insert into private.bank_reconciliation_versions(household_id,payment_id,payment_version,snapshot,proof,transaction_ids,batch_ids)
  values(actor.household_id,selected_payment,generation,stored_preview,plan->'proof',
    array(select value::uuid from jsonb_array_elements_text(plan->'transactionIds')),
    array(select value::uuid from jsonb_array_elements_text(plan->'batchIds')));

  if previous.status='CONFIRMED' then
    insert into private.bank_reconciliation_reports(household_id,payment_id,payment_version,occurrence_id,report_version,paid_on,cents,actor_id)
      select l.household_id,l.payment_id,generation,l.occurrence_id,l.report_version,l.paid_on,l.cents,l.actor_id
        from private.bank_reconciliation_reports l where l.household_id=actor.household_id and l.payment_id=previous.id and l.payment_version=previous.version;
  end if;
  for allocation in select value from jsonb_array_elements(preview->'allocations') loop
    insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents,basis)
      values(actor.household_id,selected_payment,generation,(allocation->>'obligationId')::uuid,(allocation->>'cents')::bigint,
        (allocation#>>'{financed,0}')::bigint,(allocation#>>'{financed,1}')::bigint,'BANK_RECONCILIATION');
    report:=allocation->'report';
    if report is not null and report<>'null'::jsonb and not exists(
      select from private.bank_reconciliation_reports l where l.household_id=actor.household_id and l.payment_id=selected_payment
        and l.payment_version=generation and l.occurrence_id=(report->>'occurrenceId')::uuid and l.report_version=(report->>'version')::int
    ) then
      insert into private.bank_reconciliation_reports(household_id,payment_id,payment_version,occurrence_id,report_version,paid_on,cents,actor_id)
      select r.household_id,selected_payment,generation,r.occurrence_id,r.version,r.paid_on,r.cents,r.actor_id
        from private.recurrence_payment_reports r where r.household_id=actor.household_id
          and r.occurrence_id=(report->>'occurrenceId')::uuid and r.version=(report->>'version')::integer;
      if not found then raise exception 'O informe foi atualizado.' using errcode='40001';end if;
    end if;
  end loop;

  insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents,pending_cents)
    select actor.household_id,selected_payment,generation,(preview->'members'->>i)::uuid,
      (preview->'contributions'->>i)::bigint,(preview->'pendingContributions'->>i)::bigint from generate_series(0,1) i;
  perform private.save_payment_funding(actor.household_id,selected_payment,generation,preview);
  insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
    select actor.household_id,selected_payment,generation,(preview->'members'->>i)::uuid,
      (preview->'credits'->>i)::bigint,posting_day,'APPLY' from generate_series(0,1) i;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,case when preview->>'accountType'='CASH' then 'reconciliation.cash_record' else 'reconciliation.record' end,selected_payment,jsonb_build_object('after',preview),btrim(p_reason),correlation);

  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',selected_payment),'version',generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'record_bank_reconciliation',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Obrigação ou movimento indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A composição ou a prova mudou. Revise a prévia.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da conciliação.');
end;$$;

create or replace function public.record_bank_reconciliation_reversal(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  payment private.payments;
  current_basis private.bank_reconciliation_versions;
  plan jsonb;
  preview jsonb;
  snapshot jsonb;
  row_plan jsonb;
  posting date;
  reversal_generation integer;
  applied_generation integer;
  prior_event uuid;
  apply_action text;
  reverse_action text;
  selected_event uuid;
  receipt jsonb;
  fingerprint text;
  reason text:=private.duplicate_reason(p_reason);
  correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_version is null or p_version<1 or p_key is null or reason is null or length(reason) not between 3 and 500 or private.rule_control_text(reason)
  then raise exception 'Informe a versão da conciliação e justifique a reversão.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  actor:=private.duplicate_actor();

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_bank_reconciliation_reversal' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  plan:=private.plan_bank_reconciliation_reversal(actor.household_id,p_payload);
  preview:=plan->'preview';
  if p_version is distinct from (preview#>>'{payload,paymentVersion}')::integer or p_preview is distinct from preview then
    raise exception 'A conciliação ou a prévia mudou. Confira novamente.' using errcode='40001';end if;
  select * into strict payment from private.payments p where p.household_id=actor.household_id and p.id=(p_payload->>'paymentId')::uuid;
  current_basis:=private.active_bank_reversal_basis(actor.household_id,payment.id);
  posting:=(p_payload->>'postingDate')::date;
  reversal_generation:=payment.version+1;
  applied_generation:=(preview->>'resultPaymentVersion')::integer;
  snapshot:=plan->'paymentSnapshot';
  apply_action:=case when preview->>'accountType'='CASH' then 'reconciliation.cash_record' else 'reconciliation.record' end;
  reverse_action:=case when preview->>'accountType'='CASH' then 'reconciliation.cash_reverse' else 'reconciliation.reverse' end;

  select e.id into prior_event from public.audit_events e
    where e.household_id=actor.household_id and e.entity_id=payment.id and (
      (e.action=reverse_action and e.changes#>>'{after,resultPaymentVersion}'=payment.version::text)
      or (e.action=apply_action and e.changes#>>'{after,paymentVersion}' in ((payment.version-1)::text,(payment.version-2)::text)))
      and not exists(select from public.audit_events back where back.household_id=e.household_id and back.reverses=e.id)
    order by (e.action=reverse_action) desc,
      case when e.action=apply_action then (e.changes#>>'{after,paymentVersion}')::integer end desc nulls last,e.id limit 1;

  insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
    select s.household_id,s.payment_id,reversal_generation,s.member_id,-s.cents,posting,'REVERSE',s.id
      from private.settlement_postings s where s.household_id=actor.household_id and s.payment_id=payment.id
        and s.payment_version=payment.version and s.kind='APPLY';
  update private.payments p set status='REVERSED',version=reversal_generation,posting_date=posting,updated_at=clock_timestamp()
    where p.household_id=actor.household_id and p.id=payment.id;

  if preview->>'resultStatus'='CONFIRMED' then
    update private.payments p set status='CONFIRMED',version=applied_generation,posting_date=posting,
      confirmed_by=actor.id,confirmed_at=clock_timestamp(),updated_at=clock_timestamp() where p.household_id=actor.household_id and p.id=payment.id;
    insert into private.bank_reconciliation_versions(household_id,payment_id,payment_version,snapshot,proof,transaction_ids,batch_ids)
      values(actor.household_id,payment.id,applied_generation,snapshot,current_basis.proof,current_basis.transaction_ids,current_basis.batch_ids);
    insert into private.bank_reconciliation_reports(household_id,payment_id,payment_version,occurrence_id,report_version,paid_on,cents,actor_id)
      select r.household_id,r.payment_id,applied_generation,r.occurrence_id,r.report_version,r.paid_on,r.cents,r.actor_id
      from private.bank_reconciliation_reports r join private.recurrence_occurrences o
        on o.household_id=r.household_id and o.id=r.occurrence_id
      where r.household_id=actor.household_id and r.payment_id=payment.id and r.payment_version=payment.version
        and exists(select from jsonb_array_elements(preview->'allocations') a(value)
          where a.value->>'obligationId'=o.obligation_id::text and a.value->>'reportAction'='RETAINED');
    for row_plan in select value from jsonb_array_elements(snapshot->'allocations') loop
      insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents,basis)
        values(actor.household_id,payment.id,applied_generation,(row_plan->>'obligationId')::uuid,(row_plan->>'cents')::bigint,
          (row_plan#>>'{financed,0}')::bigint,(row_plan#>>'{financed,1}')::bigint,'BANK_RECONCILIATION');
    end loop;
    insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents,pending_cents)
      select actor.household_id,payment.id,applied_generation,(snapshot->'members'->>i)::uuid,
        (snapshot->'contributions'->>i)::bigint,(snapshot->'pendingContributions'->>i)::bigint from generate_series(0,1) i;
    perform private.save_payment_funding(actor.household_id,payment.id,applied_generation,snapshot);
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
      select actor.household_id,payment.id,applied_generation,(snapshot->'members'->>i)::uuid,(snapshot->'credits'->>i)::bigint,
        posting,'APPLY' from generate_series(0,1) i;
  end if;

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id,reverses)
    values(actor.household_id,actor.id,reverse_action,payment.id,jsonb_build_object('after',preview),reason,correlation,prior_event)
    returning id into selected_event;
  insert into private.bank_reconciliation_reversals(household_id,payment_id,reversal_version,audit_event_id,posting_date,snapshot)
    values(actor.household_id,payment.id,reversal_generation,selected_event,posting,preview);
  insert into private.bank_reconciliation_reversal_parts(household_id,payment_id,reversal_version,obligation_id,cents)
    select actor.household_id,payment.id,reversal_generation,(a.value->>'obligationId')::uuid,(a.value->>'unappliedCents')::bigint
      from jsonb_array_elements(preview->'allocations') a(value) where a.value->>'unappliedCents'<>'0';

  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',payment.id),'version',applied_generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'record_bank_reconciliation_reversal',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Conciliação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A conciliação mudou. Confira uma nova prévia.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a composição da reversão.');
end;$$;

create or replace function public.record_card_bill_payment(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;q jsonb;old private.payments;payment_id uuid;gen integer;posting date;confirmed boolean;target_status text;
  member_a uuid;member_b uuid;allocation jsonb;saved private.operation_keys;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    then raise exception 'Revise o motivo e a versão do pagamento.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id and k.operation='record_card_bill_payment' and k.key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada.' using errcode='P0004';end if;
  q:=private.plan_card_bill_payment(actor.household_id,p_payload);
  if q is distinct from p_preview or p_version<>(q->>'paymentVersion')::integer then raise exception 'Prévia alterada.' using errcode='40001';end if;
  posting:=(q->>'postingDate')::date;confirmed:=(q->>'confirmed')::boolean;target_status:=case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end;
  member_a:=(q#>>'{members,0}')::uuid;member_b:=(q#>>'{members,1}')::uuid;gen:=p_version+1;
  payment_id:=(q->>'paymentId')::uuid;
  if payment_id is not null then
    select * into strict old from private.payments p where p.household_id=actor.household_id and p.id=payment_id;
    if q->>'operation'='REVIEW_PENDING' then
      if old.status='CONFIRMED' then
        insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
          select s.household_id,s.payment_id,gen,s.member_id,-s.cents,posting,'REVERSE',s.id from private.settlement_postings s
          where s.household_id=actor.household_id and s.payment_id=old.id and s.payment_version=old.version and s.kind='APPLY';
      end if;
      update private.payments set status='REVERSED',posting_date=posting,version=gen,updated_at=clock_timestamp() where id=old.id;gen:=gen+1;
    end if;
    update private.payments set card_bill_id=(q->>'billId')::uuid,transfer_link_id=(q->>'transferId')::uuid,status=target_status,
      posting_date=posting,confirmed_by=case when confirmed then actor.id end,confirmed_at=case when confirmed then clock_timestamp() end,version=gen,updated_at=clock_timestamp()
      where id=old.id;
  else
    insert into private.payments(household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at,card_bill_id,transfer_link_id)
      values(actor.household_id,(q->>'transactionId')::uuid,(q->>'amountCents')::bigint,(q->>'paidOn')::date,posting,target_status,member_a,member_b,actor.id,
        case when confirmed then actor.id end,case when confirmed then clock_timestamp() end,(q->>'billId')::uuid,(q->>'transferId')::uuid) returning id into payment_id;
  end if;
  insert into private.card_payment_versions(household_id,payment_id,payment_version,card_bill_id,transfer_link_id,bill_version,transfer_version,kind,snapshot)
    values(actor.household_id,payment_id,gen,(q->>'billId')::uuid,(q->>'transferId')::uuid,(q->>'billVersion')::integer,(q->>'transferVersion')::integer,'APPLY',q);
  for allocation in select value from jsonb_array_elements(q->'allocations') loop
    insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents,basis,card_bill_item_id)
      values(actor.household_id,payment_id,gen,(allocation->>'obligationId')::uuid,(allocation->>'cents')::bigint,(allocation#>>'{financed,0}')::bigint,
        (allocation#>>'{financed,1}')::bigint,'OWN_CARD_PAYMENT',(allocation->>'itemId')::uuid);
  end loop;
  insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents,pending_cents)
    select actor.household_id,payment_id,gen,(q->'members'->>i)::uuid,(q->'contributions'->>i)::bigint,(q->'pendingContributions'->>i)::bigint from generate_series(0,1) i;
  perform private.save_payment_funding(actor.household_id,payment_id,gen,q);
  if confirmed then
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
      select actor.household_id,payment_id,gen,(q->'members'->>i)::uuid,(q->'credits'->>i)::bigint,posting,'APPLY' from generate_series(0,1) i;
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'card_bill_payment.'||lower(q->>'operation'),payment_id,jsonb_build_object('before',q->'before','after',q),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',payment_id),'version',gen,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'record_card_bill_payment',p_key,fingerprint,result);
  return result;
exception when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Fatura ou pagamento indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A composição da fatura ou a origem mudou.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Uma competência de gravação está fechada.');
  when assert_failure then return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já pertence a outra confirmação.');
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da quitação.');
end;$$;

create or replace function private.check_payment_graph() returns trigger language plpgsql security definer set search_path='' as $$
declare ids uuid[];item uuid;entry private.payments;gen integer;contributed numeric;pending numeric;allocated numeric;funded_a numeric;funded_b numeric;counted integer;obligation private.obligations;is_bank boolean;funding jsonb;loan_a bigint;loan_b bigint;used_a bigint;used_b bigint;
begin
  if tg_table_name='payments' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.payment_id end,case when tg_op<>'DELETE' then new.payment_id end];end if;
  for item in select distinct unnest(ids) loop
    select * into entry from private.payments p where p.id=item;if not found then continue;end if;
    if not exists(select 1 from private.payment_contributions c where c.payment_id=item) then raise exception 'Pagamento exige contribuições e alocações' using errcode='23514';end if;
    for gen in select c.payment_version from private.payment_contributions c where c.payment_id=item union select a.payment_version from private.payment_allocations a where a.payment_id=item loop
      is_bank:=exists(select from private.bank_reconciliation_versions v where v.payment_id=item and v.payment_version=gen);
      select count(*),sum(c.cents),sum(c.pending_cents) into counted,contributed,pending from private.payment_contributions c where c.payment_id=item and c.payment_version=gen;
      select coalesce(sum(a.cents),0),coalesce(sum(a.financed_a_cents),0),coalesce(sum(a.financed_b_cents),0) into allocated,funded_a,funded_b from private.payment_allocations a where a.payment_id=item and a.payment_version=gen;
      if gen>entry.version or counted<>2 or contributed is distinct from entry.amount_cents::numeric or allocated+pending is distinct from contributed
        or (entry.card_bill_id is null and (
          (not is_bank and pending<>0) or (is_bank and allocated=0)
          or exists(select from private.payment_allocations a where a.payment_id=item and a.payment_version=gen
            and a.basis<>case when is_bank then 'BANK_RECONCILIATION' else 'CASH_PURCHASE' end)))
        or (entry.card_bill_id is not null and is_bank)
        or (entry.card_bill_id is not null and not exists(select from private.card_payment_versions v where v.payment_id=item and v.payment_version=gen and v.kind='APPLY'))
        or exists(select 1 from private.payment_contributions c where c.payment_id=item and c.payment_version=gen and c.member_id not in(entry.member_a,entry.member_b)) then
        raise exception 'Pagamento, contribuições e alocações devem conservar o valor' using errcode='23514';end if;
      select f.basis into funding from private.payment_funding f
        where f.household_id=entry.household_id and f.payment_id=item and f.payment_version=gen;
      loan_a:=coalesce((funding#>>'{responsibility,0}')::bigint,0);
      loan_b:=coalesce((funding#>>'{responsibility,1}')::bigint,0);
      used_a:=coalesce((funding#>>'{contributions,0}')::bigint,0);
      used_b:=coalesce((funding#>>'{contributions,1}')::bigint,0);
      if loan_a<0 or loan_b<0 or used_a<0 or used_b<0 or loan_a+loan_b<>used_a+used_b or loan_a>funded_a or loan_b>funded_b
        or exists(select from private.payment_contributions c where c.payment_id=item and c.payment_version=gen and
          c.cents-c.pending_cents<case when c.member_id=entry.member_a then used_a else used_b end) then
        raise exception 'A origem emprestada deve conservar o valor e os aportes do pagamento' using errcode='23514';
      end if;
      if exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=gen and s.kind='APPLY') and exists(
        select 1 from private.settlement_postings s join private.payment_contributions c on c.payment_id=s.payment_id and c.payment_version=s.payment_version and c.member_id=s.member_id
        where s.payment_id=item and s.payment_version=gen and s.kind='APPLY' and s.cents<>c.cents-c.pending_cents-case when s.member_id=entry.member_a then funded_a-loan_a+used_a else funded_b-loan_b+used_b end) then
        raise exception 'Crédito deve corresponder à contribuição menos responsabilidade' using errcode='23514';end if;
    end loop;
    for gen in select distinct s.payment_version from private.settlement_postings s where s.payment_id=item loop
      if gen>entry.version or (exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=gen and s.kind='APPLY')
        and (select count(*) from private.payment_contributions c where c.payment_id=item and c.payment_version=gen)<>2) then raise exception 'Posting exige geração válida de pagamento' using errcode='23514';end if;
      if (select count(*)<>2 or sum(s.cents)<>0 or count(distinct s.kind)<>1 or bool_or(s.member_id not in(entry.member_a,entry.member_b))
        from private.settlement_postings s where s.payment_id=item and s.payment_version=gen) then raise exception 'Postings bilaterais exigem soma zero' using errcode='23514';end if;
    end loop;
    if exists(select 1 from private.settlement_postings s left join private.settlement_postings original on original.id=s.reverses
      where s.payment_id=item and s.kind='REVERSE' and (original.kind<>'APPLY' or original.payment_id<>item or original.member_id<>s.member_id or s.cents<>-original.cents)) then
      raise exception 'Reversão deve negar o snapshot original' using errcode='23514';end if;
    if exists(select 1 from private.settlement_postings s where s.payment_id=item and s.kind='APPLY' and not exists(select 1 from private.settlement_postings reversal where reversal.reverses=s.id)
      and (entry.status<>'CONFIRMED' or s.payment_version<>entry.version)) then raise exception 'Crédito anterior precisa ser revertido' using errcode='23514';end if;
    if entry.status='CONFIRMED' and ((select count(*) from private.settlement_postings s where s.payment_id=item and s.payment_version=entry.version and s.kind='APPLY')<>2
      or (select count(*) from private.payment_contributions c where c.payment_id=item and c.payment_version=entry.version)<>2) then
      raise exception 'Confirmação exige alocações e postings completos' using errcode='23514';end if;
    if entry.status='PROVISIONAL' and exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=entry.version) then
      raise exception 'Provisório não gera crédito confirmado' using errcode='23514';end if;
    for obligation in select distinct o.* from private.obligations o join private.payment_allocations a on a.obligation_id=o.id where a.payment_id=item loop
      if obligation.snapshot->'members' is distinct from jsonb_build_array(entry.member_a,entry.member_b) then raise exception 'Integrantes divergem da responsabilidade aprovada' using errcode='23514';end if;
      select coalesce(sum(a.cents),0),coalesce(sum(a.financed_a_cents),0),coalesce(sum(a.financed_b_cents),0) into allocated,funded_a,funded_b
        from private.payment_allocations a join private.payments p on p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED' where a.household_id=entry.household_id and a.obligation_id=obligation.id;
      if allocated>obligation.total_cents or funded_a>(obligation.snapshot->'shares'->>0)::bigint or funded_b>(obligation.snapshot->'shares'->>1)::bigint then
        raise exception 'Alocações excedem saldo da obrigação' using errcode='23514';end if;
      select coalesce(sum(a.cents),0) into allocated from private.payment_allocations a
        join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
        where a.household_id=entry.household_id and a.obligation_id=obligation.id and p.status in('CONFIRMED','PROVISIONAL');
      if allocated>obligation.total_cents then raise exception 'O conjunto ativo excede o devido' using errcode='23514';end if;
    end loop;
  end loop;
  return null;
end;
$$;

create function private.provisional_payment_credits(p_exclude uuid default null)
returns table(household_id uuid,payment_id uuid,payment_version integer,member_a uuid,member_b uuid,
  pending_contributions jsonb,funding jsonb,credit_a bigint,credit_b bigint)
language sql stable security definer set search_path='' as $$
with projected as materialized (
  select a.household_id,a.payment_id,a.payment_version,a.obligation_id,
    sum(f.financed_a)::bigint a,sum(f.financed_b)::bigint b
  from private.provisional_allocations(p_exclude) f join private.payment_allocations a on a.id=f.id
  group by a.household_id,a.payment_id,a.payment_version,a.obligation_id
), reserved as (
  select q.*,p.projection_order,
    least(q.a,coalesce((l.line#>>'{shares,0}')::bigint,0)) loan_a,
    least(q.b,coalesce((l.line#>>'{shares,1}')::bigint,0)) loan_b
  from projected q join private.payments p on p.household_id=q.household_id and p.id=q.payment_id
  left join private.payment_funding f on f.household_id=q.household_id and f.payment_id=q.payment_id and f.payment_version=q.payment_version
  left join lateral (
    select line from jsonb_array_elements(f.basis->'allocations') e(line)
    where e.line->>'obligationId'=q.obligation_id::text
  ) l on true
), calculated as (
  select r.*,sum(r.loan_a) over by_obligation cumulative_a,sum(r.loan_b) over by_obligation cumulative_b from reserved r
  window by_obligation as(partition by r.household_id,r.obligation_id order by r.projection_order,r.payment_id rows unbounded preceding)
), requested as (
  select r.household_id,r.obligation_id,sum(r.loan_a) a,sum(r.loan_b) b
  from reserved r where r.loan_a+r.loan_b>0 group by r.household_id,r.obligation_id
), available as (
  select q.household_id,f.*
  from (
    select r.household_id,jsonb_agg(jsonb_build_object('obligationId',r.obligation_id,'financed',jsonb_build_array(r.a::text,r.b::text))) items
    from requested r group by r.household_id
  ) q cross join lateral private.payment_funding_coverage(q.household_id,null,q.items,false,false,null) f
), assigned as (
  select c.household_id,c.payment_id,c.payment_version,sum(c.a)::bigint gross_a,sum(c.b)::bigint gross_b,
    sum(least(coalesce(v.loan_a,0),c.cumulative_a)-least(coalesce(v.loan_a,0),c.cumulative_a-c.loan_a))::bigint loan_a,
    sum(least(coalesce(v.loan_b,0),c.cumulative_b)-least(coalesce(v.loan_b,0),c.cumulative_b-c.loan_b))::bigint loan_b
  from calculated c left join available v on v.household_id=c.household_id and v.obligation_id=c.obligation_id
  group by c.household_id,c.payment_id,c.payment_version
), net as (
  select p.household_id,p.id payment_id,f.payment_version,p.member_a,p.member_b,
    f.gross_a-f.loan_a own_a,f.gross_b-f.loan_b own_b,
    f.loan_a,f.loan_b,c_a.cents total_a,c_b.cents total_b,
    f.loan_a+f.loan_b borrowed,
    case when f.gross_a+f.gross_b=0 then array[0,0]::bigint[]
      when source.basis is not null and f.gross_a+f.gross_b=c_a.cents+c_b.cents-c_a.pending_cents-c_b.pending_cents
        then array[c_a.cents-c_a.pending_cents,c_b.cents-c_b.pending_cents]
      else private.allocate_pair(f.gross_a+f.gross_b,c_a.cents,c_b.cents) end paid,
    case when f.loan_a+f.loan_b=0 then 0 else
      (private.allocate_pair(f.loan_a+f.loan_b,(source.basis#>>'{contributions,0}')::bigint,
        (source.basis#>>'{contributions,1}')::bigint))[1] end proposed_borrow_a
  from assigned f join private.payments p on p.household_id=f.household_id and p.id=f.payment_id and p.version=f.payment_version
  join private.payment_contributions c_a on c_a.payment_id=p.id and c_a.payment_version=p.version and c_a.member_id=p.member_a
  join private.payment_contributions c_b on c_b.payment_id=p.id and c_b.payment_version=p.version and c_b.member_id=p.member_b
  left join private.payment_funding source on source.household_id=p.household_id and source.payment_id=p.id and source.payment_version=p.version
), credits as (
  select n.*,greatest(0,n.borrowed-n.paid[2],least(n.paid[1],n.proposed_borrow_a)) loan_contribution_a
  from net n
)
select c.household_id,c.payment_id,c.payment_version,c.member_a,c.member_b,
  jsonb_build_array((c.total_a-c.paid[1])::text,(c.total_b-c.paid[2])::text),
  case when c.borrowed>0 then jsonb_build_object(
    'contributions',jsonb_build_array(c.loan_contribution_a::text,(c.borrowed-c.loan_contribution_a)::text),
    'responsibility',jsonb_build_array(c.loan_a::text,c.loan_b::text)) end,
  c.paid[1]-c.loan_contribution_a-c.own_a,c.paid[2]-c.borrowed+c.loan_contribution_a-c.own_b
from credits c;
$$;
revoke all on function private.provisional_payment_credits(uuid) from public,anon,authenticated,service_role;
grant execute on function private.provisional_payment_credits(uuid) to authenticated;

create or replace function private.provisional_settlement_balances(p_exclude uuid default null)
returns table(household_id uuid,member_id uuid,cents numeric)
language sql stable security invoker rows 2 set search_path='' as $$
  select c.household_id,m.member_id,sum(m.cents)
  from private.provisional_payment_credits(p_exclude) c
  cross join lateral (values(c.member_a,c.credit_a),(c.member_b,c.credit_b)) m(member_id,cents)
  group by c.household_id,m.member_id;
$$;

create view public.payment_provisional_credits_read with(security_invoker=true) as
select c.household_id,c.payment_id,c.payment_version,c.pending_contributions,c.funding,
  jsonb_build_array(c.credit_a::text,c.credit_b::text) credits
from private.provisional_payment_credits() c;
revoke all on public.payment_provisional_credits_read from public,anon,authenticated,service_role;
grant select on public.payment_provisional_credits_read to authenticated;

create or replace function private.purchase_funding_consumed(p_household uuid,p_obligation uuid)
returns table(a bigint,b bigint)
language sql stable security invoker rows 1 set search_path='' as $$
  select coalesce(sum((line#>>'{shares,0}')::bigint),0)::bigint,
    coalesce(sum((line#>>'{shares,1}')::bigint),0)::bigint
  from private.payment_funding f
  join private.payments p on p.household_id=f.household_id and p.id=f.payment_id
    and p.version=f.payment_version and p.status='CONFIRMED'
  cross join lateral jsonb_array_elements(f.basis->'allocations') t(line)
  where f.household_id=p_household and line->>'obligationId'=p_obligation::text;
$$;
