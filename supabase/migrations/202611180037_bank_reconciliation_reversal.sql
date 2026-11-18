create table private.bank_reconciliation_reversals (
  household_id uuid not null,
  payment_id uuid not null,
  reversal_version integer not null check(reversal_version>1),
  audit_event_id uuid not null,
  posting_date date not null,
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
  created_at timestamptz not null default clock_timestamp(),
  primary key(payment_id,reversal_version),
  unique(household_id,payment_id,reversal_version),
  foreign key(household_id,payment_id) references private.payments(household_id,id),
  foreign key(household_id,audit_event_id) references public.audit_events(household_id,id)
);
alter table private.bank_reconciliation_reversals enable row level security;
revoke all on private.bank_reconciliation_reversals from public,anon,authenticated,service_role;
create trigger immutable_bank_reconciliation_reversals before update or delete on private.bank_reconciliation_reversals
  for each row execute function private.immutable_audit();

create table private.bank_reconciliation_reversal_parts (
  household_id uuid not null,
  payment_id uuid not null,
  reversal_version integer not null,
  obligation_id uuid not null,
  cents bigint not null check(cents between 1 and 999999999999999),
  created_at timestamptz not null default clock_timestamp(),
  primary key(payment_id,reversal_version,obligation_id),
  foreign key(household_id,payment_id,reversal_version)
    references private.bank_reconciliation_reversals(household_id,payment_id,reversal_version),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id)
);
create index bank_reconciliation_reversal_parts_obligation on private.bank_reconciliation_reversal_parts(household_id,obligation_id,created_at desc);
alter table private.bank_reconciliation_reversal_parts enable row level security;
revoke all on private.bank_reconciliation_reversal_parts from public,anon,authenticated,service_role;
grant select on private.bank_reconciliation_reversal_parts to authenticated;
create policy bank_reconciliation_reversal_parts_read on private.bank_reconciliation_reversal_parts for select to authenticated
  using(private.financial_member(household_id));
create trigger immutable_bank_reconciliation_reversal_parts before update or delete on private.bank_reconciliation_reversal_parts
  for each row execute function private.immutable_audit();

create function private.bank_reconciliation_history(p_household uuid,p_payment uuid) returns table(paid_on date,reversal_version integer)
language sql stable security definer rows 1 set search_path='' as $$
  select (select (b.snapshot->>'paidOn')::date from private.bank_reconciliation_versions b
      where b.household_id=p_household and b.payment_id=p_payment order by b.payment_version desc limit 1),
    (select max(r.reversal_version) from private.bank_reconciliation_reversals r where r.household_id=p_household and r.payment_id=p_payment)
  where private.financial_member(p_household);
$$;
revoke all on function private.bank_reconciliation_history(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.bank_reconciliation_history(uuid,uuid) to authenticated;

create or replace view public.payments_read with(security_invoker=true) as
  select p.id,p.household_id,p.transaction_id,p.amount_cents::text as amount,p.paid_on,p.posting_date,p.source,p.status,p.member_a,p.member_b,
    p.reported_by,p.confirmed_by,p.confirmed_at,p.version,p.created_at,p.card_bill_id,p.transfer_link_id,
    h.paid_on as bank_paid_on,h.reversal_version as bank_reversal_version
  from private.payments p left join lateral private.bank_reconciliation_history(p.household_id,p.id) h on true;

create function private.bank_reversal_source_needs_review(p_movement private.bank_transactions,p_basis private.bank_reconciliation_versions)
returns boolean language plpgsql stable security invoker set search_path='' as $$
declare current_proof jsonb; original_graph jsonb; current_graph jsonb;
begin
  if p_movement.id is null then return true;end if;
  current_proof:=private.bank_reconciliation_origin(p_movement);
  if current_proof->>'paidOn' is distinct from p_basis.snapshot->>'paidOn' then return true;end if;
  -- Marcas de observação mudam a cada sincronização, mesmo sem alterar a prova financeira.
  select jsonb_agg(k.value-'stamp' order by k.value->>'kind',k.value->>'id') into original_graph
    from jsonb_array_elements(p_basis.proof) k(value) where k.value->>'kind' in('MOVEMENT','MERGE');
  select jsonb_agg(k.value-'stamp' order by k.value->>'kind',k.value->>'id') into current_graph
    from jsonb_array_elements(current_proof->'proof') k(value) where k.value->>'kind' in('MOVEMENT','MERGE');
  return current_graph is distinct from original_graph;
exception when invalid_parameter_value then return true;
end;$$;

create function private.active_bank_reversal_basis(p_household uuid,p_payment uuid) returns private.bank_reconciliation_versions
language plpgsql stable security invoker set search_path='' as $$
declare basis private.bank_reconciliation_versions;
begin
  select b.* into basis from private.payments p join private.bank_reconciliation_versions b
    on b.household_id=p.household_id and b.payment_id=p.id and b.payment_version=p.version
  where p.household_id=p_household and p.id=p_payment and p.status='CONFIRMED';
  if not found then raise exception 'Conciliação ativa indisponível nesta família.' using errcode='42501';end if;
  return basis;
end;$$;

create function public.read_bank_reconciliation_reversal(p_payment_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  payment private.payments;
  movement private.bank_transactions;
  current_basis private.bank_reconciliation_versions;
  rows jsonb;
begin
  actor:=private.duplicate_actor();
  current_basis:=private.active_bank_reversal_basis(actor.household_id,p_payment_id);
  select * into strict payment from private.payments p where p.household_id=actor.household_id and p.id=p_payment_id;
  select * into movement from private.bank_transactions t where t.household_id=actor.household_id and t.id=payment.transaction_id;
  select coalesce(jsonb_agg(jsonb_build_object('obligationId',a.value->'obligationId','description',a.value->'description',
    'cents',a.value->'cents','hasReport',coalesce(jsonb_typeof(a.value->'report')='object',false)) order by a.value->>'obligationId'),'[]')
    into rows from jsonb_array_elements(current_basis.snapshot->'allocations') a(value);
  return jsonb_build_object('ok',true,'version',payment.version,'correlationId',gen_random_uuid(),'data',
    jsonb_build_object('paymentId',payment.id,'paymentVersion',payment.version,'paidOn',current_basis.snapshot->'paidOn',
      'postingDate',payment.posting_date,'amountCents',payment.amount_cents::text,'pendingCents',current_basis.snapshot->'pendingCents',
      'members',current_basis.snapshot->'members','credits',current_basis.snapshot->'credits',
      'sourceNeedsReview',private.bank_reversal_source_needs_review(movement,current_basis),
      'sourcePeriodClosed',not private.bank_reconciliation_month_open(actor.household_id,(current_basis.snapshot->>'paidOn')::date),
      'allocations',rows));
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function private.plan_bank_reconciliation_reversal(p_household uuid,p_payload jsonb) returns jsonb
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
    'allocations',reviewed));
end;$$;


create function public.preview_bank_reconciliation_reversal(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; preview jsonb;
begin
  actor:=private.duplicate_actor();
  preview:=private.plan_bank_reconciliation_reversal(actor.household_id,p_payload)->'preview';
  return jsonb_build_object('ok',true,'data',preview,'version',(preview#>>'{payload,paymentVersion}')::integer,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a composição da reversão.');
end;$$;

create function public.record_bank_reconciliation_reversal(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text)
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

  select e.id into prior_event from public.audit_events e
    where e.household_id=actor.household_id and e.entity_id=payment.id and (
      (e.action='reconciliation.reverse' and e.changes#>>'{after,resultPaymentVersion}'=payment.version::text)
      or (e.action='reconciliation.record' and e.changes#>>'{after,paymentVersion}' in ((payment.version-1)::text,(payment.version-2)::text)))
      and not exists(select from public.audit_events back where back.household_id=e.household_id and back.reverses=e.id)
    order by (e.action='reconciliation.reverse') desc,
      case when e.action='reconciliation.record' then (e.changes#>>'{after,paymentVersion}')::integer end desc nulls last,e.id limit 1;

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
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
      select actor.household_id,payment.id,applied_generation,(snapshot->'members'->>i)::uuid,(snapshot->'credits'->>i)::bigint,
        posting,'APPLY' from generate_series(0,1) i;
  end if;

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id,reverses)
    values(actor.household_id,actor.id,'reconciliation.reverse',payment.id,jsonb_build_object('after',preview),reason,correlation,prior_event)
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

revoke all on function private.bank_reversal_source_needs_review(private.bank_transactions,private.bank_reconciliation_versions),
  private.active_bank_reversal_basis(uuid,uuid),private.plan_bank_reconciliation_reversal(uuid,jsonb),
  public.read_bank_reconciliation_reversal(uuid),public.preview_bank_reconciliation_reversal(jsonb),
  public.record_bank_reconciliation_reversal(jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_bank_reconciliation_reversal(uuid),public.preview_bank_reconciliation_reversal(jsonb),
  public.record_bank_reconciliation_reversal(jsonb,jsonb,integer,uuid,text) to authenticated;

-- Somente uma compensação bancária já registrada pode transportar a reaplicação a um mês aberto.
create function private.bank_reconciliation_open_adjustment(p_household uuid,p_transaction uuid,p_physical_day date) returns date
language sql stable security invoker set search_path='' as $$
  select p.posting_date from private.payments p
  where p.household_id=p_household and p.transaction_id=p_transaction and p.status in('CONFIRMED','REVERSED')
    and p.posting_date>=p_physical_day and private.bank_reconciliation_month_open(p_household,p.posting_date)
    and exists(select from private.bank_reconciliation_reversals r where r.household_id=p.household_id and r.payment_id=p.id
      and r.reversal_version<=p.version and r.posting_date=p.posting_date);
$$;

create function private.bank_reconciliation_reentry_snapshot(p_household uuid,p_transaction uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select historical.snapshot from private.payments p
  join private.bank_reconciliation_reversals r on r.household_id=p.household_id and r.payment_id=p.id and r.reversal_version=p.version
  cross join lateral (
    select b.snapshot from private.bank_reconciliation_versions b
    where b.household_id=p.household_id and b.payment_id=p.id and b.payment_version<r.reversal_version
    order by b.payment_version desc limit 1
  ) historical
  where p.household_id=p_household and p.transaction_id=p_transaction and p.status='REVERSED' and r.snapshot->>'resultStatus'='REVERSED';
$$;

revoke all on function private.bank_reconciliation_open_adjustment(uuid,uuid,date),
  private.bank_reconciliation_reentry_snapshot(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function private.plan_bank_reconciliation(p_household uuid,p_payload jsonb,p_patch jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  movement private.bank_transactions;
  payment private.payments;
  obligation private.obligations;
  reported private.recurrence_payment_reports;
  origin jsonb;
  sources uuid[];
  bank_day date;
  posting_day date;
  approved_adjustment date;
  reentry jsonb;
  requested_ids uuid[];
  previous jsonb;
  previous_item jsonb;
  allocations jsonb:='[]';
  item jsonb;
  target jsonb;
  report jsonb;
  members jsonb;
  total bigint;
  capacity bigint;
  delta bigint;
  applied_delta bigint:=0;
  own_reserve_excluded uuid;
  reserved numeric;
  open_cents bigint;
  current_financed bigint[];
  new_financed bigint[];
  financed_a bigint:=0;
  financed_b bigint:=0;
  contributed_a bigint;
  contributed_b bigint;
  pending_a bigint;
  pending_b bigint;
  applied bigint[];
  credits bigint[];
  responsibility record;
  compose boolean;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or not (p_payload?&array['transactionId','transactionVersion','contributions','allocations'])
    or p_payload-array['transactionId','transactionVersion','contributions','allocations']<>'{}'::jsonb
    or jsonb_typeof(p_payload->'transactionId') is distinct from 'string'
    or jsonb_typeof(p_payload->'transactionVersion') is distinct from 'number'
    or p_payload->>'transactionVersion' !~ '^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'contributions') is distinct from 'array'
    or jsonb_typeof(p_payload->'allocations') is distinct from 'array'
  then raise exception 'Revise os dados da alocação.' using errcode='22023';end if;

  if jsonb_array_length(p_payload->'contributions')<>2 or jsonb_array_length(p_payload->'allocations') not between 1 and 100
    or exists(select from jsonb_array_elements(p_payload->'contributions') as c(value)
      where jsonb_typeof(c.value)<>'string' or (c.value#>>'{}') !~ '^(0|[1-9][0-9]{0,14})$')
  then raise exception 'Informe as contribuições dos dois integrantes e as alocações.' using errcode='22023';end if;

  for item in select value from jsonb_array_elements(p_payload->'allocations') loop
    if jsonb_typeof(item) is distinct from 'object'
      or not (item?&array['obligationId','obligationVersion','cents','reportVersion'])
      or item-array['obligationId','obligationVersion','cents','reportVersion']<>'{}'::jsonb
      or jsonb_typeof(item->'obligationId') is distinct from 'string'
      or jsonb_typeof(item->'obligationVersion') is distinct from 'number'
      or item->>'obligationVersion' !~ '^[1-9][0-9]{0,9}$'
      or jsonb_typeof(item->'cents') is distinct from 'string' or item->>'cents' !~ '^[1-9][0-9]{0,14}$'
      or (item->'reportVersion'<>'null'::jsonb and
        (jsonb_typeof(item->'reportVersion') is distinct from 'number' or item->>'reportVersion' !~ '^[1-9][0-9]{0,9}$'))
    then raise exception 'Revise a obrigação, o valor e a versão do informe.' using errcode='22023';end if;
  end loop;
  select array_agg(distinct (value->>'obligationId')::uuid) into requested_ids from jsonb_array_elements(p_payload->'allocations');
  if cardinality(requested_ids)<>jsonb_array_length(p_payload->'allocations') then
    raise exception 'Selecione cada obrigação uma única vez.' using errcode='22023';end if;

  select * into movement from private.bank_transactions t where t.household_id=p_household and t.id=(p_payload->>'transactionId')::uuid;
  if not found then raise exception 'Movimento indisponível nesta família.' using errcode='42501';end if;
  if movement.version<>(p_payload->>'transactionVersion')::integer then
    raise exception 'O movimento foi atualizado.' using errcode='40001';end if;
  origin:=private.bank_reconciliation_origin(movement);
  bank_day:=(origin->>'paidOn')::date;
  sources:=array(select value::uuid from jsonb_array_elements_text(origin->'transactionIds'));


  total:=movement.cents;
  contributed_a:=(p_payload#>>'{contributions,0}')::bigint;
  contributed_b:=(p_payload#>>'{contributions,1}')::bigint;
  if contributed_a+contributed_b<>total then
    raise exception 'As contribuições devem somar o valor do movimento.' using errcode='22023';end if;

  select * into payment from private.payments p where p.household_id=p_household and p.transaction_id=movement.id;
  if exists(select from private.payments p where p.household_id=p_household and p.transaction_id=any(sources)
    and p.transaction_id<>movement.id and p.status<>'REVERSED')
  then raise exception 'Outra origem do grupo tem pagamento ativo.' using errcode='22023';end if;

  approved_adjustment:=private.bank_reconciliation_open_adjustment(p_household,movement.id,bank_day);
  posting_day:=case when payment.status in('CONFIRMED','REVERSED') then greatest(bank_day,payment.posting_date) else bank_day end;
  if not private.bank_reconciliation_month_open(p_household,posting_day)
    or (not private.bank_reconciliation_month_open(p_household,bank_day) and approved_adjustment is null)
  then raise exception 'A competência de liquidação está fechada e não há compensação aberta aprovada.' using errcode='P0002';end if;
  if payment.status='REVERSED' then
    reentry:=private.bank_reconciliation_reentry_snapshot(p_household,movement.id);
    if reentry is null or reentry->'contributions' is distinct from p_payload->'contributions' then
      raise exception 'Preserve os aportes registrados antes da reversão.' using errcode='22023';end if;
  end if;

  capacity:=total;
  pending_a:=contributed_a;
  pending_b:=contributed_b;
  if payment.id is not null then
    if payment.card_bill_id is not null or payment.transfer_link_id is not null or payment.amount_cents<>total or (
      payment.status='REVERSED' and not exists(select from private.bank_reconciliation_reversals r
        where r.household_id=p_household and r.payment_id=payment.id and r.reversal_version=payment.version
          and r.snapshot->>'resultStatus'='REVERSED')) then
      raise exception 'A origem está vinculada a outro pagamento.' using errcode='22023';end if;
    members:=jsonb_build_array(payment.member_a,payment.member_b);
    if not private.bank_reconciliation_month_open(p_household,payment.posting_date) then
      raise exception 'A geração anterior está em competência fechada.' using errcode='P0002';end if;
    if payment.status='CONFIRMED' then
      select v.snapshot into previous from private.bank_reconciliation_versions v where v.household_id=p_household and v.payment_id=payment.id
        and v.payment_version=payment.version;
      if previous is null or previous->>'paidOn'<>bank_day::text or previous->'contributions'<>p_payload->'contributions' then
        raise exception 'Preserve a data e as contribuições registradas da origem.' using errcode='22023';end if;
      for previous_item in select value from jsonb_array_elements(previous->'allocations') loop
        select * into obligation from private.active_obligations o where o.household_id=p_household and o.id=(previous_item->>'obligationId')::uuid;
        if not found then raise exception 'A obrigação originalmente conciliada foi alterada.' using errcode='40001';end if;
        if (approved_adjustment is null or obligation.id=any(requested_ids)) and (
          not private.bank_reconciliation_month_open(p_household,obligation.period)
          or not private.bank_reconciliation_month_open(p_household,obligation.due_date)
          or not private.bank_reconciliation_month_open(p_household,(previous_item#>>'{report,paidOn}')::date))
        then raise exception 'Uma obrigação ou informe da geração anterior está fechado.' using errcode='P0002';end if;
      end loop;
      capacity:=(previous->>'pendingCents')::bigint;
      pending_a:=(previous#>>'{pendingContributions,0}')::bigint;
      pending_b:=(previous#>>'{pendingContributions,1}')::bigint;
      allocations:=previous->'allocations';
    elsif payment.status='PROVISIONAL' then
      own_reserve_excluded:=payment.id;
      if exists(select from private.payment_allocations a where a.household_id=p_household and a.payment_id=payment.id
        and a.payment_version=payment.version and not (a.obligation_id=any(requested_ids))) then
        raise exception 'Uma reserva provisória pertence a outra obrigação.' using errcode='22023';end if;
    end if;
  end if;

  if exists(select from private.transaction_obligation_links l join private.active_obligations o
    on o.household_id=l.household_id and o.id=l.obligation_id
    where l.household_id=p_household and l.transaction_id=any(sources) and not (l.obligation_id=any(requested_ids))
      and not exists(select from jsonb_array_elements(allocations) as prior(value) where prior.value->>'obligationId'=l.obligation_id::text))
  then raise exception 'Uma associação ativa da origem pertence a outra obrigação.' using errcode='22023';end if;

  for item in select value from jsonb_array_elements(p_payload->'allocations') loop
    select * into obligation from private.active_obligations o where o.household_id=p_household and o.id=(item->>'obligationId')::uuid;
    if not found then raise exception 'Obrigação indisponível nesta família.' using errcode='42501';end if;
    compose:=p_patch is not null and (p_patch->>'id')::uuid=obligation.id;
    if compose then
      if obligation.version<>(p_patch->>'beforeVersion')::integer then
        raise exception 'A obrigação foi atualizada.' using errcode='40001';end if;
      obligation.version:=(p_patch->>'version')::integer;
      obligation.snapshot:=p_patch->'snapshot';
      obligation.total_cents:=(obligation.snapshot->>'total')::bigint;
    end if;
    if obligation.version<>(item->>'obligationVersion')::integer then
      raise exception 'A obrigação foi atualizada.' using errcode='40001';end if;
    if not private.bank_reconciliation_month_open(p_household,obligation.period)
      or not private.bank_reconciliation_month_open(p_household,obligation.due_date) then
      raise exception 'A competência da obrigação está fechada.' using errcode='P0002';end if;

    members:=coalesce(members,obligation.snapshot->'members');
    if jsonb_typeof(members) is distinct from 'array' or jsonb_array_length(members)<>2
      or obligation.snapshot->'members' is distinct from members then
      raise exception 'As responsabilidades devem usar os mesmos integrantes.' using errcode='22023';end if;
    select * into responsibility from private.card_bill_adjustment_balance(p_household,obligation.id);
    if compose then
      -- Composição já foi validada sem cobertura de fatura.
      responsibility.due_a:=(obligation.snapshot#>>'{shares,0}')::bigint;
      responsibility.due_b:=(obligation.snapshot#>>'{shares,1}')::bigint;
      target:=jsonb_build_object('openCents',(obligation.total_cents-responsibility.paid_a-responsibility.paid_b)::text,
        'description',(select c.description from private.commitments c where c.household_id=p_household and c.id=obligation.commitment_id));
    else
      select t.details into target from private.payment_match_targets(p_household,null,obligation.id) t;
      if not found then raise exception 'A obrigação não possui saldo direto conciliável.' using errcode='22023';end if;
    end if;

    select coalesce(sum(a.cents),0) into reserved
    from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=p_household and a.obligation_id=obligation.id and p.status='PROVISIONAL' and p.card_bill_id is null
      and p.id is distinct from own_reserve_excluded;
    open_cents:=greatest((target->>'openCents')::bigint-reserved,0)::bigint;
    delta:=(item->>'cents')::bigint;
    applied_delta:=applied_delta+delta;
    if delta>open_cents or applied_delta>capacity then
      raise exception 'A alocação excede o saldo da obrigação ou da origem.' using errcode='22023';end if;

    new_financed:=private.funded_responsibility(delta,responsibility.due_a,responsibility.due_b,responsibility.paid_a,responsibility.paid_b);
    select a.value into previous_item from jsonb_array_elements(allocations) as a(value) where a.value->>'obligationId'=obligation.id::text;
    current_financed:=array[coalesce((previous_item#>>'{financed,0}')::bigint,0),coalesce((previous_item#>>'{financed,1}')::bigint,0)];
    report:=previous_item->'report';
    if item->>'reportVersion' is not null then
      select r.* into reported from private.recurrence_payment_reports r join private.recurrence_occurrences o
        on o.household_id=r.household_id and o.id=r.occurrence_id
        where r.household_id=p_household and o.obligation_id=obligation.id;
      if not found or reported.version<>(item->>'reportVersion')::integer then
        raise exception 'O informe selecionado foi atualizado.' using errcode='40001';end if;
      if not private.bank_reconciliation_month_open(p_household,reported.paid_on) then
        raise exception 'A competência do informe está fechada.' using errcode='P0002';end if;
      if (report is not null and report<>'null'::jsonb and report->>'version'<>reported.version::text) or exists(
        select from private.bank_reconciliation_reports l join private.payments p
          on p.household_id=l.household_id and p.id=l.payment_id and p.version=l.payment_version and p.status='CONFIRMED'
        where l.household_id=p_household and l.occurrence_id=reported.occurrence_id and l.report_version=reported.version
          and p.id is distinct from payment.id
      ) then raise exception 'O informe já possui vínculo confirmado.' using errcode='22023';end if;
      report:=jsonb_build_object('occurrenceId',reported.occurrence_id,'version',reported.version,'paidOn',reported.paid_on,'cents',reported.cents::text);
    end if;

    select coalesce(jsonb_agg(a.value),'[]'::jsonb) into allocations from jsonb_array_elements(allocations) as a(value)
      where a.value->>'obligationId'<>obligation.id::text;
    allocations:=allocations||jsonb_build_array(jsonb_build_object('obligationId',obligation.id,'obligationVersion',obligation.version,
      'description',target->>'description','openBeforeCents',(open_cents+coalesce((previous_item->>'cents')::bigint,0))::text,
      'openAfterCents',(open_cents-delta)::text,'cents',(delta+coalesce((previous_item->>'cents')::bigint,0))::text,
      'financed',jsonb_build_array((current_financed[1]+new_financed[1])::text,(current_financed[2]+new_financed[2])::text),'report',report));
  end loop;

  if jsonb_array_length(allocations)>100 then
    raise exception 'A geração pode conter no máximo 100 obrigações.' using errcode='22023';end if;

  select jsonb_agg(a.value order by a.value->>'obligationId'),sum((a.value#>>'{financed,0}')::bigint)::bigint,
    sum((a.value#>>'{financed,1}')::bigint)::bigint into allocations,financed_a,financed_b from jsonb_array_elements(allocations) a(value);
  applied:=private.allocate_pair(applied_delta,pending_a,pending_b);
  pending_a:=pending_a-applied[1];
  pending_b:=pending_b-applied[2];
  credits:=private.contribution_credits(contributed_a-pending_a,contributed_b-pending_b,financed_a,financed_b);
  return origin || jsonb_build_object('preview',jsonb_build_object(
    'transactionId',movement.id,'transactionVersion',movement.version,'paymentId',payment.id,'paymentVersion',coalesce(payment.version,0),
    'paidOn',bank_day,'amountCents',total::text,'members',members,'contributions',p_payload->'contributions',
    'pendingCents',(pending_a+pending_b)::text,'pendingContributions',jsonb_build_array(pending_a::text,pending_b::text),
    'credits',jsonb_build_array(credits[1]::text,credits[2]::text),'allocations',allocations,
    'proofStamp',encode(extensions.digest((origin->'proof')::text,'sha256'),'hex'))||
    case when posting_day<>bank_day then jsonb_build_object('postingDate',posting_day) else '{}'::jsonb end);
end;$$;

create or replace function public.record_bank_reconciliation(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  previous private.payments;
  plan jsonb;
  preview jsonb;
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
  values(actor.household_id,selected_payment,generation,preview,plan->'proof',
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
  insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
    select actor.household_id,selected_payment,generation,(preview->'members'->>i)::uuid,
      (preview->'credits'->>i)::bigint,posting_day,'APPLY' from generate_series(0,1) i;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'reconciliation.record',selected_payment,jsonb_build_object('after',preview),btrim(p_reason),correlation);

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

create or replace function private.bank_difference_plan(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  selected_payment uuid;
  selected_obligation uuid;
  decision text;
  previous jsonb;
  proposed jsonb;
  obligation private.obligations;
  r private.recurrences;
  payment private.payments;
  movement private.bank_transactions;
  bank_proof jsonb;
  bank_snapshot jsonb;
  today date:=(now() at time zone 'America/Fortaleza')::date;
  current_date_period date:=date_trunc('month',today)::date;
  adjust jsonb;
  stored_adjustments jsonb:='[]';
  public_adjustments jsonb:='[]';
  components jsonb;
  detail jsonb;
  revised_base jsonb;
  basis jsonb;
  canonical_policy jsonb;
  weight_a bigint;
  weight_b bigint;
  regular_a bigint;
  regular_b bigint;
  next_shares bigint[];
  active_funded record;
  net_a bigint;
  net_b bigint;
  kind text;
  reason text;
  category uuid;
  base_category uuid;
  cents bigint;
  contingent bigint;
  regular bigint;
  due bigint;
  paid bigint;
  expected_version integer;
  avoidable boolean;
  avoidable_cost bigint;
  explicit_discount bigint;
  settle boolean;
  unfinished boolean:=false;
  future_option jsonb;
  future_payload jsonb;
  future_plan jsonb;
  banking_payload jsonb;
  banking_plan jsonb;
  applied_before jsonb;
  applied_after jsonb;
  effective_period date;
  snapshot jsonb;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or not p_payload?&array['paymentId','paymentVersion','obligationId','obligationVersion','explanationVersion','decision',
      'regularCents','future','adjustments','applyPendingCents','settle']
    or p_payload-array['paymentId','paymentVersion','obligationId','obligationVersion','explanationVersion','decision',
      'regularCents','future','adjustments','applyPendingCents','settle']<>'{}'
    or jsonb_typeof(p_payload->'paymentId') is distinct from 'string'
    or jsonb_typeof(p_payload->'obligationId') is distinct from 'string'
    or jsonb_typeof(p_payload->'paymentVersion') is distinct from 'number' or p_payload->>'paymentVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'obligationVersion') is distinct from 'number' or p_payload->>'obligationVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'explanationVersion') is distinct from 'number' or p_payload->>'explanationVersion'!~'^(0|[1-9][0-9]{0,9})$'
    or coalesce(p_payload->>'decision','') not in('EXPLAIN','NEEDS_REVIEW')
    or jsonb_typeof(p_payload->'regularCents') not in('null','string')
    or (p_payload->>'regularCents' is not null and p_payload->>'regularCents'!~'^[1-9][0-9]{0,14}$')
    or jsonb_typeof(p_payload->'future') not in('null','object')
    or jsonb_typeof(p_payload->'adjustments') is distinct from 'array'
    or jsonb_typeof(p_payload->'applyPendingCents') is distinct from 'string' or p_payload->>'applyPendingCents'!~'^(0|[1-9][0-9]{0,14})$'
    or jsonb_typeof(p_payload->'settle') is distinct from 'boolean'
  then raise exception 'Revise a seleção e os valores da explicação.' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'adjustments')>20 then
    raise exception 'Informe no máximo 20 ajustes de cada vez.' using errcode='22023';end if;

  selected_payment:=(p_payload->>'paymentId')::uuid;
  selected_obligation:=(p_payload->>'obligationId')::uuid;
  previous:=private.bank_difference_state(p_household,selected_payment,selected_obligation);
  if (previous->>'paymentVersion')::integer<>(p_payload->>'paymentVersion')::integer or
     (previous->>'obligationVersion')::integer<>(p_payload->>'obligationVersion')::integer or
     (previous->>'explanationVersion')::integer<>(p_payload->>'explanationVersion')::integer then
    raise exception 'A conciliação, a obrigação ou a explicação mudou.' using errcode='40001';end if;
  select * into strict obligation from private.active_obligations o where o.household_id=p_household and o.id=selected_obligation;
  select * into strict payment from private.payments p where p.household_id=p_household and p.id=selected_payment;
  if not private.bank_reconciliation_month_open(p_household,obligation.period)
    or not private.bank_reconciliation_month_open(p_household,obligation.due_date)
    or not private.bank_reconciliation_month_open(p_household,payment.posting_date) then
    raise exception 'A obrigação ou o pagamento está em competência fechada.' using errcode='P0002';end if;

  decision:=p_payload->>'decision';
  settle:=(p_payload->>'settle')::boolean;
  contingent:=(p_payload->>'applyPendingCents')::bigint;
  regular:=coalesce((p_payload->>'regularCents')::bigint,(previous->>'regularCents')::bigint);
  paid:=(previous->>'confirmedCents')::bigint;
  due:=(previous->>'adjustedDueCents')::bigint;
  avoidable_cost:=(previous->>'avoidableCents')::bigint;
  select coalesce(d.discount_cents,0) into explicit_discount from private.bank_difference_versions d
    where d.household_id=p_household and d.obligation_id=selected_obligation order by d.version desc limit 1;
  explicit_discount:=coalesce(explicit_discount,0);
  future_option:=nullif(p_payload->'future','null'::jsonb);
  expected_version:=obligation.version;
  snapshot:=obligation.snapshot;
  components:=snapshot->'components';

  if decision='NEEDS_REVIEW' then
    if p_payload->>'regularCents' is not null or future_option is not null or contingent<>0 or settle
      or jsonb_array_length(p_payload->'adjustments')>0 then
      raise exception 'A nota de revisão não altera a composição financeira.' using errcode='22023';end if;
  else
    select * into strict movement from private.bank_transactions t
      where t.household_id=p_household and t.id=payment.transaction_id;
    bank_proof:=private.bank_reconciliation_origin(movement);
    bank_snapshot:=private.bank_reconciliation_active_snapshot(p_household,payment.transaction_id);
    if bank_proof->>'paidOn' is distinct from bank_snapshot->>'paidOn' then
      raise exception 'Revise a data da origem bancária antes de explicar.' using errcode='22023';end if;
    if jsonb_array_length(p_payload->'adjustments')>0 or p_payload->>'regularCents' is not null or contingent>0 then
      if exists(select from private.card_bill_refund_parts refund where refund.household_id=p_household and refund.obligation_id=obligation.id)
        or private.payment_match_bill_coverage(p_household,obligation.id) is distinct from 0::numeric then
        raise exception 'A composição depende de fatura ou estorno. Revise-a pelo fluxo de faturas.' using errcode='22023';end if;
    end if;

    select coalesce(sum((c.value#>>'{shares,0}')::bigint),0)::bigint,
      coalesce(sum((c.value#>>'{shares,1}')::bigint),0)::bigint,
      case when count(distinct c.value->>'categoryId')=1 then min(c.value->>'categoryId')::uuid end
    into regular_a,regular_b,base_category from jsonb_array_elements(components) c(value)
      where not (c.value?'differenceKind');
    select * into r from private.recurrences rec where rec.household_id=p_household and rec.id=obligation.commitment_id;
    if r.id is null then
      weight_a:=regular_a;
      weight_b:=regular_b;
    else
      detail:=components->0;
      weight_a:=(detail#>>'{snapshot,weights,0}')::bigint;
      weight_b:=(detail#>>'{snapshot,weights,1}')::bigint;
    end if;

    if p_payload->>'regularCents' is not null then
      if r.id is null or r.kind='VARIABLE' or components#>>'{0,kind}'<>'BASE' then
        raise exception 'Reajuste regular exige uma recorrência com valor regular aprovado.' using errcode='22023';end if;
      if (previous#>>'{recurrence,nextPeriod}') is not null and future_option is null then
        raise exception 'Selecione e confira a vigência para as parcelas futuras.' using errcode='22023';end if;
      if regular<>(previous->>'regularCents')::bigint then
        next_shares:=private.allocate_pair(regular,weight_a,weight_b);
        due:=due+regular-(previous->>'regularCents')::bigint;
        revised_base:=(components->0)||jsonb_build_object('cents',regular::text,'signedCents',regular::text,
          'shares',jsonb_build_array(next_shares[1]::text,next_shares[2]::text));
        if revised_base#>>'{policy,mode}'='CUSTOM_AMOUNT' then
          revised_base:=jsonb_set(revised_base,'{policy,amounts}',revised_base->'shares');
        end if;
        components:=jsonb_set(components,'{0}',revised_base);
      end if;
    elsif future_option is not null then
      raise exception 'Informe o valor regular para revisar a vigência.' using errcode='22023';
    end if;

    if future_option is not null then
      if not future_option?&array['period','version','customAmounts'] or future_option-array['period','version','customAmounts']<>'{}'
        or jsonb_typeof(future_option->'period') is distinct from 'string' or future_option->>'period'!~'^[0-9]{4}-[0-9]{2}-01$'
        or jsonb_typeof(future_option->'version') is distinct from 'number' or future_option->>'version'!~'^[1-9][0-9]{0,9}$'
        or jsonb_typeof(future_option->'customAmounts') not in('array','null') then
        raise exception 'Revise a vigência e o rateio das parcelas futuras.' using errcode='22023';end if;
      effective_period:=(future_option->>'period')::date;
      if effective_period<=obligation.period or effective_period<current_date_period then
        raise exception 'A vigência precisa ser posterior à parcela conciliada.' using errcode='22023';end if;
      future_payload:=jsonb_build_object('id',r.id,'kind','AMOUNT','period',effective_period,'cents',regular::text,
        'customAmounts',future_option->'customAmounts');
      future_plan:=private.recurrence_revision_plan(p_household,future_payload,today);
      if (future_plan->>'version')::integer<>(future_option->>'version')::integer then
        raise exception 'A recorrência foi atualizada.' using errcode='40001';end if;
    end if;

    for adjust in select value from jsonb_array_elements(p_payload->'adjustments') loop
      if jsonb_typeof(adjust) is distinct from 'object'
        or not adjust?&array['kind','signedCents','avoidable','reason','policy','categoryId']
        or adjust-array['kind','signedCents','avoidable','reason','policy','categoryId']<>'{}'
        or coalesce(adjust->>'kind','') not in('CONTRACT_INTEREST','LATE_INTEREST','LATE_FEE','FEE','ONE_OFF_ADJUSTMENT','DISCOUNT','OTHER')
        or jsonb_typeof(adjust->'signedCents') is distinct from 'string' or adjust->>'signedCents'!~'^-?[1-9][0-9]{0,14}$'
        or jsonb_typeof(adjust->'avoidable') is distinct from 'boolean'
        or jsonb_typeof(adjust->'reason') is distinct from 'string' or length(btrim(adjust->>'reason')) not between 3 and 500
        or jsonb_typeof(adjust->'policy') is distinct from 'object'
        or jsonb_typeof(adjust->'categoryId') not in('null','string') then
        raise exception 'Informe o tipo, o valor, o rateio e a justificativa de cada ajuste.' using errcode='22023';end if;
      kind:=adjust->>'kind';
      cents:=(adjust->>'signedCents')::bigint;
      avoidable:=(adjust->>'avoidable')::boolean;
      reason:=btrim(adjust->>'reason');
      category:=(adjust->>'categoryId')::uuid;
      if (avoidable and kind not in('LATE_INTEREST','LATE_FEE','FEE')) or
        (kind='DISCOUNT' and cents>0) or (kind not in('DISCOUNT','ONE_OFF_ADJUSTMENT','OTHER') and cents<0) then
        raise exception 'O sinal ou a classificação evitável é incompatível com o tipo informado.' using errcode='22023';end if;
      if category is not null and not exists(select from private.categories c where c.household_id=p_household and c.id=category
        and not c.archived and c.kind in('CONSUMPTION','FINANCING','UNDECOMPOSED')) then
        raise exception 'Categoria de ajuste indisponível.' using errcode='22023';end if;
      if cents<0 then category:=coalesce(category,base_category);end if;
      canonical_policy:=adjust->'policy';
      if adjust->'policy'='{"mode":"MATCH_REGULAR"}' then
        next_shares:=private.allocate_pair(abs(cents),weight_a,weight_b);
        canonical_policy:=jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',jsonb_build_array(next_shares[1]::text,next_shares[2]::text));
        basis:=jsonb_build_object('mode','CUSTOM_AMOUNT','weights',canonical_policy->'amounts');
      else
        detail:=private.approve_purchase(p_household,jsonb_build_object('description',previous->>'description',
          'period',obligation.period,'dueDate',obligation.due_date,'total',abs(cents)::text,'components',jsonb_build_array(
            jsonb_build_object('description','Ajuste confirmado','kind','BASE','cents',abs(cents)::text,'policy',adjust->'policy'))));
        if detail->'members' is distinct from previous->'members' or detail#>>'{incomeBasis,status}'='projection'
          or detail#>'{components,0,policy}' is distinct from adjust->'policy' then
          raise exception 'Ajuste exige responsabilidade confirmada dos integrantes originais.' using errcode='22023';end if;
        next_shares:=array[(detail#>>'{shares,0}')::bigint,(detail#>>'{shares,1}')::bigint];
        basis:=(detail#>'{components,0,snapshot}')||jsonb_build_object('incomeBasis',detail->'incomeBasis');
      end if;
      if cents<0 then next_shares:=array[-next_shares[1],-next_shares[2]];end if;
      detail:=jsonb_build_object('kind',kind,'signedCents',cents::text,'avoidable',avoidable,'reason',reason,
        'shares',jsonb_build_array(next_shares[1]::text,next_shares[2]::text));
      public_adjustments:=public_adjustments||jsonb_build_array(detail);
      detail:=detail||jsonb_build_object('kind',case when cents<0 then 'DISCOUNT' else 'FEE' end,'differenceKind',kind,
        'description',left(reason,200),'cents',abs(cents)::text,'policy',canonical_policy,'snapshot',basis,'categoryId',category);
      stored_adjustments:=stored_adjustments||jsonb_build_array(detail);
      due:=due+cents;
      if avoidable then avoidable_cost:=avoidable_cost+cents;end if;
      if kind='DISCOUNT' then explicit_discount:=explicit_discount-cents;end if;
    end loop;

    components:=components||stored_adjustments;
    select sum((x.value#>>'{shares,0}')::bigint)::bigint,sum((x.value#>>'{shares,1}')::bigint)::bigint
      into net_a,net_b from jsonb_array_elements(components) x(value);
    select coalesce(sum(a.cents),0) as total,coalesce(sum(a.financed_a_cents),0) as a,coalesce(sum(a.financed_b_cents),0) as b
    into active_funded from private.payment_allocations a join private.payments p
      on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=p_household and a.obligation_id=obligation.id and p.status in('CONFIRMED','PROVISIONAL');
    if due not between 1 and 999999999999999 or jsonb_array_length(components)>100 or
      net_a<active_funded.a or net_b<active_funded.b or due<active_funded.total or
      contingent>(previous->>'pendingMovementCents')::bigint or due<paid+contingent
    then raise exception 'O devido ou o rateio ficaria abaixo do valor já confirmado, reservado ou selecionado.' using errcode='22023';end if;
    paid:=paid+contingent;
    unfinished:=(previous->>'pendingMovementCents')::bigint>0 and contingent=0
      and revised_base is null and jsonb_array_length(stored_adjustments)=0;
    if settle and unfinished then
      raise exception 'A sobra ainda exige uma destinação explícita.' using errcode='22023';end if;
    if settle and (paid<>due or active_funded.total>(previous->>'confirmedCents')::bigint) then
      raise exception 'A baixa integral exige diferença zero e ausência de reservas provisórias.' using errcode='22023';end if;

    snapshot:=snapshot||jsonb_build_object('components',components,'total',due::text,
      'shares',jsonb_build_array(net_a::text,net_b::text));
    if revised_base is not null or jsonb_array_length(stored_adjustments)>0 then expected_version:=expected_version+1;end if;

    if contingent>0 then
      banking_payload:=jsonb_build_object('transactionId',payment.transaction_id,'transactionVersion',movement.version,
        'contributions',bank_snapshot->'contributions','allocations',jsonb_build_array(jsonb_build_object(
          'obligationId',obligation.id,'obligationVersion',expected_version,'cents',contingent::text,'reportVersion',null)));
      banking_plan:=private.plan_bank_reconciliation(p_household,banking_payload,
        case when expected_version<>obligation.version then jsonb_build_object('id',obligation.id,
          'beforeVersion',obligation.version,'version',expected_version,'snapshot',snapshot) end)->'preview';
      select a.value into applied_before from jsonb_array_elements(bank_snapshot->'allocations') a(value)
        where a.value->>'obligationId'=selected_obligation::text;
      select a.value into applied_after from jsonb_array_elements(banking_plan->'allocations') a(value)
        where a.value->>'obligationId'=selected_obligation::text;
      if net_a<active_funded.a+(applied_after#>>'{financed,0}')::bigint-(applied_before#>>'{financed,0}')::bigint
        or net_b<active_funded.b+(applied_after#>>'{financed,1}')::bigint-(applied_before#>>'{financed,1}')::bigint then
        raise exception 'A aplicação deslocaria uma responsabilidade provisória já reservada.' using errcode='22023';end if;
    end if;
  end if;

  proposed:=previous||jsonb_build_object('paymentVersion',payment.version+case when banking_plan is not null then 2 else 0 end,
    'obligationVersion',expected_version,'explanationVersion',(previous->>'explanationVersion')::integer+1,
    'regularCents',regular::text,'adjustedDueCents',due::text,'confirmedCents',paid::text,'remainingCents',greatest(due-paid,0)::text,
    'pendingMovementCents',((previous->>'pendingMovementCents')::bigint-contingent)::text,
    'differenceCents',(paid-regular)::text,'unexplainedCents',case when settle then (paid-due)::text end,'avoidableCents',avoidable_cost::text,
    'status',case when decision='EXPLAIN' and not unfinished then 'COMPLETE' else 'UNEXPLAINED' end,
    'recurrence',case when future_plan is not null then
      jsonb_set(previous->'recurrence','{version}',to_jsonb((future_plan->>'version')::integer+1)) else previous->'recurrence' end);
  return jsonb_build_object('preview',jsonb_build_object('payload',p_payload,'before',previous,'after',proposed,
    'adjustments',public_adjustments,'future',future_plan,'newPayment',banking_plan),'snapshot',snapshot,'base',revised_base,
    'adjustments',stored_adjustments,'bankingPayload',banking_payload,'discountCents',explicit_discount::text);
end;$$;

create or replace view public.recurrence_occurrences_read with(security_invoker=true) as
  select o.id,o.household_id,o.recurrence_id,o.sequence,o.period,o.original_due_date,o.due_date,
    o.original_amount_cents::text as original_amount_cents,o.regular_cents::text as regular_cents,
    o.estimated_cents::text as estimated_cents,o.charge_cents::text as charge_cents,o.amount_effective_period,o.amount_revision,
    o.responsibility,o.approval,o.obligation_id,o.version,o.created_at,o.updated_at,
    c.description,r.category_id,r.account_id,r.expense_owner_id,r.operational_payer_id,r.kind,
    coalesce(explanation.regular_cents,o.charge_cents,o.regular_cents)::text as expected_cents,p.cents::text as paid_cents,
    case when p.cents>=amount.due then 'SETTLED' when p.cents>0 then 'PARTIAL'
      when o.due_date>d.today then 'PLANNED' else 'OPEN' end as payment_status,
    o.due_date<d.today and p.cents<coalesce(amount.due,1) as overdue,
    case when o.approval#>>'{incomeBasis,status}'='projection' then 'PROJECTED' when o.obligation_id is not null then 'APPROVED'
      when coalesce(o.charge_cents,o.regular_cents) is null then 'AWAITING_CHARGE' else 'UNAVAILABLE' end as responsibility_status,
    amount.due::text as adjusted_due_cents,
    (amount.due-coalesce(explanation.regular_cents,o.charge_cents,o.regular_cents))::text as adjustment_cents,
    case when amount.due is not null then greatest(amount.due-p.cents,0)::text end as remaining_cents,
    coalesce(explanation.avoidable_cents,0)::text as avoidable_cents,
    coalesce(explanation.discount_cents,0)::text as discount_cents,
    case when p.cents<amount.due and reversal.created_at>coalesce(explanation.created_at,'-infinity'::timestamptz) then 'UNEXPLAINED'
      when explanation.settlement_requested and p.cents<>amount.due then 'UNEXPLAINED'
      else explanation.status end as explanation_status,
    explanation.version as explanation_version
  from private.recurrence_occurrences o
  join private.recurrences r on r.household_id=o.household_id and r.id=o.recurrence_id
  join private.commitments c on c.household_id=r.household_id and c.id=r.id
  left join private.obligations obligation on obligation.household_id=o.household_id and obligation.id=o.obligation_id
  left join lateral (
    select e.regular_cents,e.avoidable_cents,e.discount_cents,e.settlement_requested,e.status,e.version,e.created_at
    from private.bank_difference_versions e where e.household_id=o.household_id and e.obligation_id=o.obligation_id
    order by e.version desc limit 1
  ) explanation on true
  left join lateral (
    select max(r.created_at) as created_at from private.bank_reconciliation_reversal_parts r
    where r.household_id=o.household_id and r.obligation_id=o.obligation_id
  ) reversal on true
  left join lateral (
    select coalesce(sum(r.cents),0) as cents from private.card_bill_refund_parts r
    where r.household_id=o.household_id and r.obligation_id=o.obligation_id
  ) refunds on true
  cross join lateral (select coalesce(obligation.total_cents-refunds.cents,o.charge_cents,o.regular_cents) as due) amount
  cross join lateral (select (now() at time zone 'America/Fortaleza')::date as today) d
  cross join lateral (
    select coalesce(sum(a.cents),0) as cents from private.payment_allocations a
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=o.household_id and a.obligation_id=o.obligation_id and p.status='CONFIRMED'
  ) p;


create or replace function public.list_financial_evidence(p_target_kind text,p_target_id uuid,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; rows jsonb; total bigint;
begin
  actor:=private.duplicate_actor();
  if p_page is null or p_page<1 then
    return private.sync_error('VALIDATION_ERROR','Informe uma página válida.');end if;
  if private.financial_evidence_target_version(actor.household_id,p_target_kind,p_target_id,true) is null then
    raise exception 'Vínculo indisponível.' using errcode='42501';end if;
  select count(*) into total from private.financial_evidence e where e.household_id=actor.household_id and e.target_kind=p_target_kind
    and e.target_id=p_target_id and e.state in('ACTIVE','DELETE_PENDING');
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'version',e.version,'fileName',e.file_name,'mimeType',e.mime_type,
    'sizeBytes',e.size_bytes,'state',e.state,'createdAt',e.created_at) order by e.created_at desc,e.id),'[]')
  into rows from (
    select a.* from private.financial_evidence a where a.household_id=actor.household_id and a.target_kind=p_target_kind
      and a.target_id=p_target_id and a.state in('ACTIVE','DELETE_PENDING')
    order by a.created_at desc,a.id limit 20 offset (p_page::bigint-1)*20
  ) e;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('rows',rows,'page',p_page,'pageSize',20,'total',total,
      'allowUpload',private.financial_evidence_target_version(actor.household_id,p_target_kind,p_target_id,false) is not null),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create or replace function private.bank_difference_state(p_household uuid,p_payment uuid,p_obligation uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  obligation private.obligations;
  payment private.payments;
  commitment private.commitments;
  occurrence private.recurrence_occurrences;
  r private.recurrences;
  previous private.bank_difference_versions;
  snapshot jsonb;
  paid bigint;
  pending bigint;
  regular bigint;
  original bigint;
  refund_cents bigint;
  due bigint;
  next_period date;
begin
  select * into obligation from private.active_obligations o where o.household_id=p_household and o.id=p_obligation;
  select * into commitment from private.commitments c where c.household_id=p_household and c.id=obligation.commitment_id;
  select p.* into payment from private.payments p join private.bank_reconciliation_versions v
    on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    where p.household_id=p_household and p.id=p_payment and p.status='CONFIRMED'
      and exists(select from private.payment_allocations a where a.household_id=p.household_id and a.payment_id=p.id
        and a.payment_version=p.version and a.obligation_id=p_obligation and a.basis='BANK_RECONCILIATION');
  if obligation.id is null or payment.id is null or commitment.kind not in('ONE_OFF','RECURRENCE') then
    raise exception 'Conciliação ou obrigação indisponível nesta família.' using errcode='42501';end if;
  select v.snapshot into strict snapshot from private.bank_reconciliation_versions v
    where v.household_id=p_household and v.payment_id=payment.id and v.payment_version=payment.version;
  pending:=(snapshot->>'pendingCents')::bigint;
  select coalesce(sum(a.cents),0)::bigint into paid from private.payment_allocations a
    join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
    where a.household_id=p_household and a.obligation_id=obligation.id and p.status='CONFIRMED';
  select * into previous from private.bank_difference_versions d where d.household_id=p_household and d.obligation_id=obligation.id
    order by d.version desc limit 1;
  select * into occurrence from private.recurrence_occurrences o
    where o.household_id=p_household and o.obligation_id=obligation.id;
  select * into r from private.recurrences rec where rec.household_id=p_household and rec.id=occurrence.recurrence_id;
  regular:=coalesce(previous.regular_cents,occurrence.charge_cents,occurrence.regular_cents,obligation.total_cents);
  original:=case when previous.id is not null then previous.original_cents when occurrence.id is not null
    then occurrence.original_amount_cents else obligation.total_cents end;
  if r.id is not null and (r.occurrence_count is null or occurrence.sequence<r.occurrence_count) then
    next_period:=(r.first_period+make_interval(months=>occurrence.sequence*r.interval_months))::date;
    if next_period>coalesce(r.end_period,date '9999-12-01') then next_period:=null;end if;
  end if;

  select coalesce(sum(refund.cents),0)::bigint into refund_cents from private.card_bill_refund_parts refund
    where refund.household_id=p_household and refund.obligation_id=p_obligation;
  due:=obligation.total_cents-refund_cents;
  return jsonb_build_object('paymentId',p_payment,'paymentVersion',payment.version,'obligationId',p_obligation,
    'obligationVersion',obligation.version,'explanationVersion',coalesce(previous.version,0),'description',commitment.description,
    'period',obligation.period,'members',obligation.snapshot->'members','originalCents',original::text,'regularCents',regular::text,
    'adjustedDueCents',due::text,'confirmedCents',paid::text,'remainingCents',greatest(due-paid,0)::text,
    'pendingMovementCents',pending::text,'differenceCents',(paid-regular)::text,
    'unexplainedCents',case when previous.settlement_requested then (paid-due)::text end,
    'avoidableCents',coalesce(previous.avoidable_cents,0)::text,
    'status',case when paid<due and exists(select from private.bank_reconciliation_reversal_parts part
      where part.household_id=p_household and part.obligation_id=p_obligation and part.created_at>coalesce(previous.created_at,'-infinity'::timestamptz)) then 'UNEXPLAINED'
      when previous.settlement_requested and paid<>due then 'UNEXPLAINED'
      else coalesce(previous.status,case when pending=0 and paid=due then 'COMPLETE' else 'UNEXPLAINED' end) end,
    'recurrence',case when r.id is not null then jsonb_build_object('id',r.id,'version',commitment.version,'nextPeriod',next_period) end);
end;$$;

create or replace function private.payment_match_available(p_movement private.bank_transactions,p_obligation uuid) returns bigint
language plpgsql stable security invoker set search_path='' as $$
declare
  active_snapshot jsonb:=private.bank_reconciliation_active_snapshot(p_movement.household_id,p_movement.id);
  remnant bigint;
  origin jsonb;
  adjustment_day date;
  physical_day date;
begin
  if active_snapshot is null then
    remnant:=private.payment_match_available_before_bank_reconciliation(p_movement,p_obligation);
    if remnant is null or private.bank_reconciliation_reentry_snapshot(p_movement.household_id,p_movement.id) is null then
      return remnant;end if;
    origin:=private.bank_reconciliation_origin(p_movement);
    physical_day:=(origin->>'paidOn')::date;
    adjustment_day:=private.bank_reconciliation_open_adjustment(p_movement.household_id,p_movement.id,physical_day);
    if not private.bank_reconciliation_month_open(p_movement.household_id,physical_day) and adjustment_day is null then
      return null;end if;
    if exists(select from private.payments p where p.household_id=p_movement.household_id and p.transaction_id=p_movement.id
      and not private.bank_reconciliation_month_open(p_movement.household_id,p.posting_date)) then return null;end if;
    return remnant;
  end if;
  remnant:=(active_snapshot->>'pendingCents')::bigint;
  if remnant<=0 then return null;end if;
  origin:=private.bank_reconciliation_origin(p_movement);
  if origin->>'paidOn' is distinct from active_snapshot->>'paidOn' then return null;end if;
  physical_day:=(origin->>'paidOn')::date;
  adjustment_day:=private.bank_reconciliation_open_adjustment(p_movement.household_id,p_movement.id,physical_day);
  if (not private.bank_reconciliation_month_open(p_movement.household_id,physical_day) and adjustment_day is null)
    or exists(select from private.payments p where p.household_id=p_movement.household_id and p.transaction_id=p_movement.id
      and not private.bank_reconciliation_month_open(p_movement.household_id,p.posting_date))
  then return null;end if;

  if exists(select from jsonb_array_elements(active_snapshot->'allocations') a(value)
    left join private.active_obligations o on o.household_id=p_movement.household_id and o.id=(a.value->>'obligationId')::uuid
    where o.id is null or ((adjustment_day is null or o.id=p_obligation) and
      (not private.bank_reconciliation_month_open(p_movement.household_id,o.period)
      or not private.bank_reconciliation_month_open(p_movement.household_id,o.due_date)
      or not private.bank_reconciliation_month_open(p_movement.household_id,(a.value#>>'{report,paidOn}')::date)))
  ) or exists(select from private.transaction_obligation_links l join private.active_obligations o
      on o.household_id=l.household_id and o.id=l.obligation_id
    where l.household_id=p_movement.household_id
      and l.transaction_id in(select value::uuid from jsonb_array_elements_text(origin->'transactionIds'))
      and l.obligation_id<>p_obligation
      and not exists(select from jsonb_array_elements(active_snapshot->'allocations') a(value)
        where a.value->>'obligationId'=l.obligation_id::text)
  ) then return null;end if;
  return remnant;
exception when invalid_parameter_value then return null;
end;$$;

create or replace function private.payment_match_candidate(p_movement private.bank_transactions,p_account_name text,p_available bigint,
  p_target jsonb,p_evidence jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  evidence_keys jsonb;
  score jsonb;
  evidence_kinds jsonb:='[]';
  due date:=(p_target->>'dueDate')::date;
  open_cents bigint:=(p_target->>'openCents')::bigint;
  posted boolean:=private.payment_match_posted(p_movement);
begin
  if posted then
    evidence_keys:=private.payment_match_keys(p_movement);
    select coalesce(jsonb_agg(k.kind order by k.i),'[]') into evidence_kinds
      from unnest(array['REFERENCE','BENEFICIARY','ALIAS']) with ordinality k(kind,i)
      where evidence_keys->>k.kind is not null;
    score:=private.payment_candidate_score(due,open_cents,p_movement.civil_date,p_available,
      evidence_keys->>'REFERENCE'=p_evidence->>'REFERENCE',evidence_keys->>'BENEFICIARY'=p_evidence->>'BENEFICIARY',
      evidence_keys->>'ALIAS'=p_evidence->>'ALIAS',p_movement.account_id=(p_target->>'expectedAccountId')::uuid);
  else
    score:=jsonb_build_object('score',0,'factors','[]'::jsonb,'dateDistance',abs(p_movement.civil_date-due),
      'amountDistance',abs(open_cents-p_available)::text);
  end if;
  return score||jsonb_build_object('id',p_movement.id,'version',p_movement.version,'date',p_movement.civil_date,
    'description',p_movement.original_description,'accountId',p_movement.account_id,'accountName',p_account_name,
    'cents',p_movement.cents::text,'availableCents',p_available::text,'tied',false,'evidenceKinds',evidence_kinds,
    'blockedReason',case when not posted then 'NOT_POSTED' end,
    'lockedContributions',coalesce(private.bank_reconciliation_active_snapshot(p_movement.household_id,p_movement.id),
      private.bank_reconciliation_reentry_snapshot(p_movement.household_id,p_movement.id))->'contributions');
end;$$;
