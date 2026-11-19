create table private.couple_reimbursement_versions (
  household_id uuid not null,
  transfer_id uuid not null,
  version integer not null check(version in(1,2)),
  source_id uuid not null,
  paid_on date not null,
  posting_date date not null,
  amount_cents bigint not null check(amount_cents between 1 and 999999999999999),
  applied_cents bigint not null check(applied_cents>=0),
  excess_cents bigint not null check(excess_cents>=0),
  audit_event_id uuid not null references public.audit_events(id),
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
  created_at timestamptz not null default clock_timestamp(),
  primary key(household_id,transfer_id,version),
  foreign key(household_id,transfer_id) references private.transfer_links(household_id,id),
  foreign key(household_id,source_id) references private.bank_transactions(household_id,id),
  check(applied_cents+excess_cents=amount_cents),
  check(paid_on between date '0001-01-01' and date '9999-12-31'),
  check(posting_date between paid_on and date '9999-12-31')
);
alter table private.couple_reimbursement_versions enable row level security;
revoke all on private.couple_reimbursement_versions from public,anon,authenticated,service_role;
create trigger immutable_couple_reimbursement before update or delete on private.couple_reimbursement_versions
  for each row execute function private.immutable_audit();

alter table private.settlement_postings drop constraint posting_one_origin,
  add column reimbursement_id uuid,
  add column reimbursement_version integer,
  add constraint posting_one_origin check(
    num_nonnulls(payment_id,opening_id,reimbursement_id)=1
    and (payment_id is null)=(payment_version is null)
    and (opening_id is null)=(opening_version is null)
    and (reimbursement_id is null)=(reimbursement_version is null)),
  add constraint posting_reimbursement_fk foreign key(household_id,reimbursement_id,reimbursement_version)
    references private.couple_reimbursement_versions(household_id,transfer_id,version),
  add constraint posting_reimbursement_version unique(reimbursement_id,reimbursement_version,member_id);
create or replace view public.settlement_postings_read with(security_invoker=true) as
  select id,household_id,payment_id,payment_version,member_id,cents::text as cents,posting_date,kind,reverses,opening_id,opening_version,
    reimbursement_id,reimbursement_version from private.settlement_postings;

create or replace function private.posting_reversal_origin() returns trigger language plpgsql security invoker set search_path='' as $$
declare original private.settlement_postings;
begin
  if new.kind='REVERSE' then
    select * into original from private.settlement_postings where id=new.reverses and household_id=new.household_id;
    if not found or original.kind<>'APPLY' or row(new.payment_id,new.opening_id,new.reimbursement_id,new.member_id,new.cents)
      is distinct from row(original.payment_id,original.opening_id,original.reimbursement_id,original.member_id,-original.cents) then
      raise exception 'Reversão deve negar a mesma origem e integrante' using errcode='23514';end if;
  end if;
  return new;
end;$$;

create function private.check_couple_reimbursement_graph() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  event private.couple_reimbursement_versions; original private.couple_reimbursement_versions; link private.transfer_links;
  count_postings integer; consistent boolean; direction integer;
begin
  if tg_table_name='settlement_postings' then
    select * into strict event from private.couple_reimbursement_versions v
      where v.household_id=new.household_id and v.transfer_id=new.reimbursement_id and v.version=new.reimbursement_version;
  else
    event:=new;
  end if;
  select * into strict link from private.transfer_links l where l.household_id=event.household_id and l.id=event.transfer_id;
  if link.kind<>'COUPLE_SETTLEMENT' or link.cents<>event.amount_cents or link.outgoing_transaction_id is distinct from event.source_id then
    raise exception 'Baixa exige vínculo bilateral com a saída canônica' using errcode='23514';end if;
  if event.version=2 then
    select * into original from private.couple_reimbursement_versions v
     where v.household_id=event.household_id and v.transfer_id=event.transfer_id and v.version=1;
    if not found or event.posting_date<original.posting_date
      or (event.source_id,event.paid_on,event.amount_cents,event.applied_cents,event.excess_cents)
        is distinct from (original.source_id,original.paid_on,original.amount_cents,original.applied_cents,original.excess_cents) then
      raise exception 'Compensação deve preservar a geração confirmada' using errcode='23514';end if;
  end if;
  direction:=case when event.version=1 then 1 else -1 end;
  select count(*),coalesce(bool_and(
    s.member_id in(link.from_member_id,link.to_member_id) and s.posting_date=event.posting_date
    and s.kind=case when direction=1 then 'APPLY' else 'REVERSE' end
    and s.cents=direction*(case when s.member_id=link.from_member_id then event.applied_cents else -event.applied_cents end)),true)
  into count_postings,consistent
  from private.settlement_postings s
  where s.household_id=event.household_id and s.reimbursement_id=event.transfer_id and s.reimbursement_version=event.version;
  if count_postings<>(case when event.applied_cents>0 then 2 else 0 end) or not consistent then
    raise exception 'Baixa exige par exato de lançamentos sem crédito fictício' using errcode='23514';end if;
  return null;
end;$$;
create constraint trigger couple_reimbursement_conservation after insert on private.couple_reimbursement_versions
  deferrable initially deferred for each row execute function private.check_couple_reimbursement_graph();
create constraint trigger couple_reimbursement_postings_conservation after insert on private.settlement_postings
  deferrable initially deferred for each row when(new.reimbursement_id is not null)
  execute function private.check_couple_reimbursement_graph();

create function private.couple_reimbursement_valid_leg(p_household uuid,p_id uuid,p_member uuid,p_direction text) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
    where t.household_id=p_household and t.id=p_id and t.direction=p_direction and t.currency='BRL' and t.cents>0
      and (a.ownership='JOINT' or a.owner_id=p_member) and a.type in('BANK','CASH')
      and t.import_undone_at is null and t.economic_type='COUPLE_SETTLEMENT'
      and private.effective_transaction_id(p_household,t.id)=t.id and not private.classification_origin_pending(t));
$$;

create function private.couple_reimbursement_proof(l private.transfer_links) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  debit private.bank_transactions; debit_type text; candidate_status text; description text; stamp text; paid_on date;
begin
  if l.state='REVERSED' then return jsonb_build_object('status','NEEDS_REVIEW');end if;
  if l.outgoing_transaction_id is null then return jsonb_build_object('status','AWAITING_OUTGOING');end if;
  select t.* into debit from private.bank_transactions t where t.household_id=l.household_id and t.id=l.outgoing_transaction_id;
  select a.type into debit_type from private.accounts a where a.household_id=l.household_id and a.id=debit.account_id;
  description:=nullif(btrim(debit.original_description),'');
  if not private.couple_reimbursement_valid_leg(l.household_id,l.outgoing_transaction_id,l.from_member_id,'OUT')
    or private.transfer_basis(l.household_id,l.outgoing_transaction_id) is distinct from l.outgoing_basis
    or (l.incoming_transaction_id is not null and (
      not private.couple_reimbursement_valid_leg(l.household_id,l.incoming_transaction_id,l.to_member_id,'IN')
      or private.transfer_basis(l.household_id,l.incoming_transaction_id) is distinct from l.incoming_basis))
    or exists (select from private.payments p where p.household_id=l.household_id and p.transaction_id=debit.id and p.status<>'REVERSED')
  then candidate_status:='NEEDS_REVIEW';
  elsif debit.status<>'POSTED' then candidate_status:='AWAITING_POSTED';
  elsif not ((debit.source='MANUAL' and debit_type='CASH') or private.payment_statement_row(debit)) then candidate_status:='NEEDS_REVIEW';
  else
    paid_on:=debit.civil_date;
    candidate_status:=case when private.bank_reconciliation_month_open(l.household_id,paid_on) then 'PROVEN' else 'PERIOD_CLOSED' end;
    stamp:=encode(extensions.digest(jsonb_build_array(l.id,l.version,debit.id,debit.version,
      private.transfer_basis(l.household_id,debit.id))::text,'sha256'),'hex');
  end if;
  return jsonb_build_object('status',candidate_status,'paidOn',paid_on,'description',description,
    'sourceId',debit.id,'proofStamp',stamp);
end;$$;

create function private.couple_reimbursement_read(l private.transfer_links) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare latest private.couple_reimbursement_versions; proof jsonb; label text;
begin
  select * into latest from private.couple_reimbursement_versions r
    where r.household_id=l.household_id and r.transfer_id=l.id order by r.version desc limit 1;
  proof:=private.couple_reimbursement_proof(l);
  select nullif(btrim(t.original_description),'') into label from private.bank_transactions t
    where t.household_id=l.household_id and t.id=coalesce(l.outgoing_transaction_id,l.incoming_transaction_id);
  return jsonb_build_object('id',l.id,'transferVersion',l.version,'version',coalesce(latest.version,0),
    'status',case when latest.version=1 then 'CONFIRMED' when latest.version=2 or l.state='REVERSED' then 'REVERSED' else 'PENDING' end,
    'proofStatus',proof->>'status','description',coalesce(label,'Reembolso do casal'),
    'fromMemberId',l.from_member_id,'toMemberId',l.to_member_id,'amountCents',l.cents::text,
    'appliedCents',coalesce(latest.applied_cents,0)::text,'pendingCents',case when latest.version=1 then latest.excess_cents::text else '0' end,
    'paidOn',coalesce(latest.paid_on,(proof->>'paidOn')::date),'postingDate',latest.posting_date);
end;$$;

create function private.plan_couple_reimbursement(p_household uuid,p_id uuid,p_reversal boolean,p_date date)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  link private.transfer_links; latest private.couple_reimbursement_versions; proof jsonb;
  current_credit record; physical_credit record; paid_on date; posting_date date;
  can_apply numeric; applied bigint; delta_a bigint; delta_b bigint; data jsonb;
begin
  select * into link from private.transfer_links l where l.household_id=p_household and l.id=p_id and l.kind='COUPLE_SETTLEMENT';
  if not found then raise exception 'Vínculo de reembolso indisponível nesta família.' using errcode='42501';end if;
  select * into latest from private.couple_reimbursement_versions r
    where r.household_id=p_household and r.transfer_id=p_id order by r.version desc limit 1;
  select * into strict current_credit from private.settlement_credit_at(p_household);
  if cardinality(current_credit.members) is distinct from 2 or current_credit.credit_a+current_credit.credit_b<>0
    or not (link.from_member_id=any(current_credit.members) and link.to_member_id=any(current_credit.members)) then
    raise exception 'Verifique os integrantes e os créditos bilaterais antes de registrar o reembolso.' using errcode='22023';end if;

  if p_reversal then
    if latest.version is distinct from 1 then raise exception 'A baixa vigente já mudou.' using errcode='40001';end if;
    if p_date is null or p_date not between latest.posting_date and date '9999-12-31' then
      raise exception 'A compensação exige data a partir da baixa original.' using errcode='22023';end if;
    if not private.bank_reconciliation_month_open(p_household,p_date) then
      raise exception 'A competência da compensação está fechada.' using errcode='P0002';end if;
    paid_on:=latest.paid_on;posting_date:=latest.posting_date;applied:=latest.applied_cents;
    delta_a:=-(latest.snapshot#>>'{creditsDelta,0}')::bigint;
    delta_b:=-(latest.snapshot#>>'{creditsDelta,1}')::bigint;
  else
    if latest.version is not null or link.state='REVERSED' then
      raise exception 'O vínculo já teve decisão contábil.' using errcode='40001';end if;
    proof:=private.couple_reimbursement_proof(link);
    if proof->>'status'='PERIOD_CLOSED' then raise exception 'A competência da saída está fechada.' using errcode='P0002';end if;
    if proof->>'status' is distinct from 'PROVEN' then
      raise exception 'Vincule a saída liquidada e confira a titularidade das pontas antes de confirmar.' using errcode='22023';end if;
    paid_on:=(proof->>'paidOn')::date;posting_date:=paid_on;
    select * into strict physical_credit from private.settlement_credit_at(p_household,paid_on+1);
    if physical_credit.credit_a+physical_credit.credit_b<>0 then
      raise exception 'A data da saída não tem saldo bilateral íntegro.' using errcode='22023';end if;
    can_apply:=greatest(0,case when current_credit.members[1]=link.from_member_id
      then least(-current_credit.credit_a,-physical_credit.credit_a)
      else least(-current_credit.credit_b,-physical_credit.credit_b) end);
    applied:=least(link.cents,can_apply)::bigint;
    delta_a:=case when current_credit.members[1]=link.from_member_id then applied else -applied end;
    delta_b:=-delta_a;
  end if;

  data:=jsonb_build_object('id',link.id,'version',coalesce(latest.version,0),'members',to_jsonb(current_credit.members),
    'fromMemberId',link.from_member_id,'toMemberId',link.to_member_id,'amountCents',link.cents::text,
    'appliedCents',applied::text,'excessCents',(link.cents-applied)::text,'paidOn',paid_on,'postingDate',posting_date,
    'creditsBefore',jsonb_build_array(current_credit.credit_a::text,current_credit.credit_b::text),
    'creditsAfter',jsonb_build_array((current_credit.credit_a+delta_a)::text,(current_credit.credit_b+delta_b)::text),
    'creditsDelta',jsonb_build_array(delta_a::text,delta_b::text));
  return data||case when p_reversal then jsonb_build_object('reversalDate',p_date)
    else jsonb_build_object('transferVersion',link.version,'sourceId',proof->'sourceId','proofStamp',proof->'proofStamp') end;
end;$$;

create function private.write_couple_reimbursement(p_id uuid,p_excess text,p_date date,p_preview jsonb,p_version integer,
  p_key uuid,p_reason text,p_reverse boolean) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  actor public.household_members; saved private.operation_keys; prior private.couple_reimbursement_versions; allowed jsonb; receipt jsonb;
  reason text:=private.duplicate_reason(p_reason); fingerprint text; command_name text;
  correlation uuid:=gen_random_uuid(); event_id uuid; new_version integer; effective_date date;
  source_id uuid; applied bigint;
begin
  actor:=private.duplicate_actor();
  if p_version is null or p_version<0 or p_key is null or reason is null or length(reason) not between 3 and 500
    or private.rule_control_text(reason) then
    raise exception 'Informe o motivo e a versão da decisão.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;
  command_name:=case when p_reverse then 'reverse_couple_reimbursement' else 'record_couple_reimbursement' end;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_excess,p_date,p_preview,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation=command_name and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;

  allowed:=private.plan_couple_reimbursement(actor.household_id,p_id,p_reverse,p_date);
  if (allowed->>'version')::integer<>p_version or allowed is distinct from p_preview then
    raise exception 'O vínculo, a origem ou o saldo mudou. Confira uma nova prévia.' using errcode='40001';end if;
  new_version:=p_version+1;
  applied:=(allowed->>'appliedCents')::bigint;
  if p_reverse then
    select * into strict prior from private.couple_reimbursement_versions r
      where r.household_id=actor.household_id and r.transfer_id=p_id and r.version=1;
    source_id:=prior.source_id;effective_date:=p_date;
  else
    if p_excess is distinct from (case when (allowed->>'excessCents')::bigint>0 then 'KEEP_PENDING' end) then
      raise exception 'Selecione manter pendente para registrar um excedente sem crédito.' using errcode='22023';end if;
    source_id:=(allowed->>'sourceId')::uuid;effective_date:=(allowed->>'postingDate')::date;
  end if;

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id,reverses)
    values(actor.household_id,actor.id,case when p_reverse then 'reimbursement.reverse' else 'reimbursement.record' end,
      p_id,jsonb_build_object('after',allowed)||case when p_excess is not null then jsonb_build_object('excessDecision',p_excess) else '{}'::jsonb end,
      reason,correlation,prior.audit_event_id)
    returning id into event_id;
  insert into private.couple_reimbursement_versions(household_id,transfer_id,version,source_id,paid_on,posting_date,
    amount_cents,applied_cents,excess_cents,audit_event_id,snapshot)
    values(actor.household_id,p_id,new_version,source_id,(allowed->>'paidOn')::date,effective_date,
      (allowed->>'amountCents')::bigint,applied,(allowed->>'excessCents')::bigint,event_id,allowed);
  if applied>0 and p_reverse then
    insert into private.settlement_postings(household_id,reimbursement_id,reimbursement_version,member_id,cents,posting_date,kind,reverses)
      select s.household_id,p_id,new_version,s.member_id,-s.cents,effective_date,'REVERSE',s.id
      from private.settlement_postings s where s.household_id=actor.household_id and s.reimbursement_id=p_id and s.reimbursement_version=1;
  elsif applied>0 then
    insert into private.settlement_postings(household_id,reimbursement_id,reimbursement_version,member_id,cents,posting_date,kind)
      select actor.household_id,p_id,new_version,(allowed->'members'->>i)::uuid,
        (allowed->'creditsDelta'->>i)::bigint,effective_date,'APPLY' from generate_series(0,1) i;
  end if;

  receipt:=jsonb_build_object('ok',true,'version',new_version,'correlationId',correlation,'data',jsonb_build_object('id',p_id));
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,command_name,p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Reembolso indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a origem, o saldo e as datas.');
end;$$;

create function public.read_couple_reimbursement(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; link private.transfer_links; data jsonb;
begin
  actor:=private.duplicate_actor();
  select * into link from private.transfer_links l where l.household_id=actor.household_id and l.id=p_id and l.kind='COUPLE_SETTLEMENT';
  if not found then raise exception 'Vínculo de reembolso indisponível nesta família.' using errcode='42501';end if;
  data:=private.couple_reimbursement_read(link);
  return jsonb_build_object('ok',true,'data',data,'version',greatest((data->>'version')::integer,1),'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.list_couple_reimbursement_links(p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; data jsonb;
begin
  actor:=private.duplicate_actor();
  if p_page is null or p_page not between 1 and 100000 then
    return private.sync_error('VALIDATION_ERROR','Informe uma página válida.');end if;
  with eligible as materialized (
    select l as base,l.id,l.updated_at
    from private.transfer_links l left join lateral (
      select r.version,r.excess_cents from private.couple_reimbursement_versions r
      where r.household_id=l.household_id and r.transfer_id=l.id order by r.version desc limit 1
    ) latest on true
    where l.household_id=actor.household_id and l.kind='COUPLE_SETTLEMENT' and l.state<>'REVERSED'
      and (latest.version is null or (latest.version=1 and latest.excess_cents>0))
  ), page as (
    select * from eligible order by updated_at desc,id limit 20 offset (p_page-1)*20
  )
  select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from eligible),
    'rows',coalesce(jsonb_agg(private.couple_reimbursement_read(p.base) order by p.updated_at desc,p.id),'[]'))
  into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Reembolsos indisponíveis nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function private.preview_couple_reimbursement(p_id uuid,p_date date,p_reverse boolean)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare actor public.household_members; data jsonb;
begin
  actor:=private.duplicate_actor();
  data:=private.plan_couple_reimbursement(actor.household_id,p_id,p_reverse,p_date);
  return jsonb_build_object('ok',true,'data',data,'version',greatest((data->>'version')::integer,1),'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
end;$$;

create function public.preview_couple_reimbursement(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select private.preview_couple_reimbursement(p_id,null,false);
$$;

create function public.preview_couple_reimbursement_reversal(p_id uuid,p_date date) returns jsonb
language sql stable security definer set search_path='' as $$
  select private.preview_couple_reimbursement(p_id,p_date,true);
$$;

create function public.record_couple_reimbursement(p_id uuid,p_excess text,p_preview jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.write_couple_reimbursement(p_id,p_excess,null,p_preview,p_version,p_key,p_reason,false);
$$;

create function public.reverse_couple_reimbursement(p_id uuid,p_date date,p_preview jsonb,p_version integer,p_key uuid,p_reason text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.write_couple_reimbursement(p_id,null,p_date,p_preview,p_version,p_key,p_reason,true);
$$;

create function private.couple_reimbursement_active(p_household uuid,p_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select coalesce((select r.version=1 from private.couple_reimbursement_versions r
    where r.household_id=p_household and r.transfer_id=p_id order by r.version desc limit 1),false);
$$;

revoke all on function private.check_couple_reimbursement_graph(),private.couple_reimbursement_valid_leg(uuid,uuid,uuid,text),
  private.couple_reimbursement_proof(private.transfer_links),private.couple_reimbursement_read(private.transfer_links),
  private.plan_couple_reimbursement(uuid,uuid,boolean,date),private.write_couple_reimbursement(uuid,text,date,jsonb,integer,uuid,text,boolean),
  private.preview_couple_reimbursement(uuid,date,boolean),private.couple_reimbursement_active(uuid,uuid),
  public.read_couple_reimbursement(uuid),public.list_couple_reimbursement_links(integer),
  public.preview_couple_reimbursement(uuid),public.preview_couple_reimbursement_reversal(uuid,date),
  public.record_couple_reimbursement(uuid,text,jsonb,integer,uuid,text),
  public.reverse_couple_reimbursement(uuid,date,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_couple_reimbursement(uuid),public.list_couple_reimbursement_links(integer),
  public.preview_couple_reimbursement(uuid),public.preview_couple_reimbursement_reversal(uuid,date),
  public.record_couple_reimbursement(uuid,text,jsonb,integer,uuid,text),public.reverse_couple_reimbursement(uuid,date,jsonb,integer,uuid,text) to authenticated;

create or replace function private.plan_transfer_reversal(p_household uuid,p_id uuid,p_version integer) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare link private.transfer_links;leg jsonb;accepted jsonb;
begin
  select * into link from private.transfer_links where household_id=p_household and id=p_id;
  if not found then raise exception 'Vínculo indisponível' using errcode='42501';end if;
  if link.state='REVERSED' or link.version is distinct from p_version then raise exception 'Vínculo alterado' using errcode='40001';end if;
  if private.couple_reimbursement_active(p_household,p_id) then
    raise exception 'Compense o reembolso confirmado antes de desfazer o vínculo.' using errcode='22023';end if;
  foreach leg in array array[private.transfer_leg(p_household,link.outgoing_transaction_id),private.transfer_leg(p_household,link.incoming_transaction_id)] loop
    if leg is not null then
      if leg->>'periodClosed'='true' then raise exception 'Competência fechada' using errcode='P0002';end if;
      if leg->>'hasPayment'='true' or leg->>'hasObligation'='true' then raise exception 'Origem possui dependência financeira' using errcode='22023';end if;
    end if;
  end loop;
  foreach accepted in array array[link.outgoing_basis,link.incoming_basis] loop
    if exists(select 1 from public.period_closures where household_id=p_household and period=date_trunc('month',(accepted->>'date')::date)::date and reopened_at is null) then
      raise exception 'Competência aprovada fechada' using errcode='P0002';end if;
  end loop;
  link.state:='REVERSED';return private.transfer_preview(link);
end;
$$;

create or replace function private.plan_transfer_link_before_card_adjustments(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  proposed private.transfer_links;previous private.transfer_links;selection jsonb;leg jsonb;outgoing jsonb;incoming jsonb;field text;side text;
  complete_reimbursement boolean:=false;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['id','kind','outgoing','incoming','fromMemberId','toMemberId']<>'{}'::jsonb
    or coalesce(p_payload->>'kind','') not in('OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT') then raise exception 'Vínculo inválido' using errcode='22023';end if;
  foreach field in array array['id','fromMemberId','toMemberId'] loop
    if jsonb_typeof(p_payload->field) is null or jsonb_typeof(p_payload->field) not in('string','null') then raise exception 'Identificador inválido' using errcode='22023';end if;
  end loop;
  proposed.household_id:=p_household;proposed.id:=(p_payload->>'id')::uuid;proposed.kind:=p_payload->>'kind';proposed.version:=0;
  proposed.from_member_id:=(p_payload->>'fromMemberId')::uuid;proposed.to_member_id:=(p_payload->>'toMemberId')::uuid;
  if proposed.id is not null then
    select * into previous from private.transfer_links where household_id=p_household and id=proposed.id;
    if not found then raise exception 'Vínculo indisponível' using errcode='42501';end if;
    if previous.state='REVERSED' then raise exception 'Vínculo já revertido' using errcode='40001';end if;
    if (proposed.kind,proposed.from_member_id,proposed.to_member_id) is distinct from (previous.kind,previous.from_member_id,previous.to_member_id) then
      raise exception 'Reverta o vínculo antes de alterar o propósito' using errcode='22023';end if;
    proposed.version:=previous.version;
    if previous.kind='COUPLE_SETTLEMENT' and private.couple_reimbursement_active(p_household,previous.id) then
      if private.transfer_basis(p_household,previous.outgoing_transaction_id) is distinct from previous.outgoing_basis then
        raise exception 'A prova do débito confirmado mudou. Confira a origem antes de completar o vínculo.' using errcode='22023';end if;
      complete_reimbursement:=previous.incoming_transaction_id is null and p_payload#>>'{incoming,id}' is not null;
    end if;
  end if;
  foreach side in array array['outgoing','incoming'] loop
    selection:=p_payload->side;
    if jsonb_typeof(selection) is null or jsonb_typeof(selection) not in('object','null') then raise exception 'Seleção inválida' using errcode='22023';end if;
    if selection<>'null'::jsonb then
      if selection-array['id','version']<>'{}'::jsonb or jsonb_typeof(selection->'id') is distinct from 'string' or jsonb_typeof(selection->'version') is distinct from 'number'
        or coalesce(selection->>'version','')!~'^[1-9][0-9]{0,9}$' then raise exception 'Seleção inválida' using errcode='22023';end if;
      leg:=private.transfer_leg(p_household,(selection->>'id')::uuid);
      if leg is null then raise exception 'Origem indisponível' using errcode='42501';end if;
      if private.effective_transaction_id(p_household,(leg->>'id')::uuid)<>(leg->>'id')::uuid then raise exception 'Alias ativo não admite novo vínculo' using errcode='22023';end if;
      if leg->>'version' is distinct from selection->>'version' then raise exception 'Origem alterada' using errcode='40001';end if;
      if leg->>'periodClosed'='true' and not (complete_reimbursement and side='outgoing'
        and (leg->>'id')::uuid=previous.outgoing_transaction_id) then
        raise exception 'Competência fechada' using errcode='P0002';end if;
      if leg->>'cents' is null or leg->>'cents'!~'^[1-9][0-9]{0,14}$' or leg->>'hasObligation'='true' or (leg->>'hasPayment'='true' and not (
        side='outgoing' and previous.kind='CARD_PAYMENT' and previous.state='PENDING_COUNTERPART' and previous.incoming_transaction_id is null
        and previous.outgoing_transaction_id=(leg->>'id')::uuid and exists(select from private.payments pay join private.card_bills bill
          on bill.household_id=pay.household_id and bill.id=pay.card_bill_id join private.bank_transactions counterpart
          on counterpart.household_id=pay.household_id and counterpart.account_id=bill.account_id and counterpart.id=(p_payload#>>'{incoming,id}')::uuid
          where pay.household_id=p_household and pay.transfer_link_id=previous.id and pay.transaction_id=previous.outgoing_transaction_id
          and pay.amount_cents=previous.cents and pay.status<>'REVERSED'))) or leg->>'needsReview'='true'
        or leg->>'economicType' not in('UNCLASSIFIED',proposed.kind)
        or (leg->>'activeTransferId' is not null and leg->>'activeTransferId' is distinct from proposed.id::text)
        or leg->>'direction' is distinct from (case when side='outgoing' then 'OUT' else 'IN' end) then raise exception 'Origem incompatível com vínculo' using errcode='22023';end if;
      if (proposed.kind in('OWN_TRANSFER','COUPLE_SETTLEMENT') and leg->>'accountType' not in('BANK','CASH'))
        or (proposed.kind='CARD_PAYMENT' and leg->>'accountType' is distinct from (case when side='incoming' then 'CREDIT_CARD' else leg->>'accountType' end))
        or (proposed.kind='CARD_PAYMENT' and side='outgoing' and leg->>'accountType' not in('BANK','CASH')) then raise exception 'Conta incompatível com propósito' using errcode='22023';end if;
      if side='outgoing' then proposed.outgoing_transaction_id:=(leg->>'id')::uuid;outgoing:=leg;
      else proposed.incoming_transaction_id:=(leg->>'id')::uuid;incoming:=leg;end if;
    end if;
  end loop;
  if outgoing is null and incoming is null then raise exception 'Selecione ao menos uma ponta' using errcode='22023';end if;
  if outgoing is not null and incoming is not null and (outgoing->>'id'=incoming->>'id' or outgoing->>'accountId'=incoming->>'accountId' or outgoing->>'cents'<>incoming->>'cents') then
    raise exception 'Contas ou valores incompatíveis' using errcode='22023';end if;
  if (previous.outgoing_transaction_id is not null and proposed.outgoing_transaction_id is distinct from previous.outgoing_transaction_id)
    or (previous.incoming_transaction_id is not null and proposed.incoming_transaction_id is distinct from previous.incoming_transaction_id) then
    raise exception 'Reverta antes de remover ou substituir uma ponta' using errcode='22023';end if;
  if proposed.kind='COUPLE_SETTLEMENT' then
    if proposed.from_member_id is null or proposed.to_member_id is null or proposed.from_member_id=proposed.to_member_id
      or (select count(*) from public.household_members where household_id=p_household and active and id in(proposed.from_member_id,proposed.to_member_id))<>2 then
      raise exception 'Declare integrantes distintos desta família' using errcode='22023';end if;
    if complete_reimbursement and incoming->>'ownership'='INDIVIDUAL'
      and incoming->>'ownerId' is distinct from proposed.to_member_id::text then
      raise exception 'A conta individual da contraparte deve pertencer ao recebedor.' using errcode='22023';end if;
  elsif proposed.from_member_id is not null or proposed.to_member_id is not null then raise exception 'Este propósito não atribui integrantes' using errcode='22023';end if;
  proposed.cents:=coalesce((outgoing->>'cents')::bigint,(incoming->>'cents')::bigint);
  proposed.state:=case when outgoing is not null and incoming is not null then 'LINKED' else 'PENDING_COUNTERPART' end;
  return private.transfer_preview(proposed);
end;
$$;

create or replace function private.monthly_settlement_events(p_household uuid,p_member_a uuid,p_from date,p_until date)
returns table(id uuid,kind text,description text,posting_date date,paid_on date,reference_id uuid,version integer,reverses_id uuid,
  credit_a bigint,credit_b bigint,paid_a numeric,paid_b numeric,contribution_a numeric,contribution_b numeric,
  responsibility_a numeric,responsibility_b numeric)
language sql stable security invoker set search_path='' as $$
  with events as materialized (
    select s.*,case when s.kind='REVERSE' then -1 else 1 end as direction,
      coalesce(original.payment_version,s.payment_version) as source_version
    from private.settlement_postings s
    left join private.settlement_postings original on original.household_id=s.household_id and original.id=s.reverses
    where s.household_id=p_household and s.member_id=p_member_a and s.posting_date>=p_from and s.posting_date<p_until
  )
  select e.id,case when e.opening_id is not null then 'OPENING_'||e.kind
      when e.reimbursement_id is not null then 'REIMBURSEMENT_'||e.kind else 'PAYMENT_'||e.kind end,
    case when e.opening_id is not null then 'Saldo inicial'
      when e.reimbursement_id is not null then 'Reembolso do casal'
      when p.card_bill_id is not null then coalesce('Fatura · '||a.name,'Pagamento de fatura')
      else coalesce(nullif(btrim(t.original_description),''),'Pagamento registrado') end,
    e.posting_date,coalesce(reimbursement.paid_on,(bank.snapshot->>'paidOn')::date,p.paid_on),coalesce(e.reimbursement_id,e.opening_id,e.payment_id),
    coalesce(e.reimbursement_version,e.opening_version,e.payment_version),e.reverses,e.cents,coalesce(other.cents,0),
    e.direction*coalesce(ca.cents-ca.pending_cents,0),e.direction*coalesce(cb.cents-cb.pending_cents,0),
    e.direction*(coalesce(ca.cents-ca.pending_cents,0)-coalesce((f.basis#>>'{contributions,0}')::bigint,0)),
    e.direction*(coalesce(cb.cents-cb.pending_cents,0)-coalesce((f.basis#>>'{contributions,1}')::bigint,0)),
    e.direction*(allocation.a-coalesce((f.basis#>>'{responsibility,0}')::bigint,0)),
    e.direction*(allocation.b-coalesce((f.basis#>>'{responsibility,1}')::bigint,0))
  from events e
  left join private.payments p on p.household_id=e.household_id and p.id=e.payment_id
  left join private.opening_balances opening on opening.household_id=e.household_id and opening.id=e.opening_id
  left join private.couple_reimbursement_versions reimbursement on reimbursement.household_id=e.household_id
    and reimbursement.transfer_id=e.reimbursement_id and reimbursement.version=e.reimbursement_version
  left join lateral (
    select s.cents from private.settlement_postings s where s.household_id=e.household_id and s.member_id=coalesce(p.member_b,opening.member_b)
      and s.payment_id=e.payment_id and s.payment_version=e.payment_version
    union all
    select s.cents from private.settlement_postings s where s.household_id=e.household_id and s.member_id=opening.member_b
      and s.opening_id=e.opening_id and s.opening_version=e.opening_version
    union all
    select s.cents from private.settlement_postings s where s.household_id=e.household_id
      and s.member_id=(reimbursement.snapshot#>>'{members,1}')::uuid
      and s.reimbursement_id=e.reimbursement_id and s.reimbursement_version=e.reimbursement_version
  ) other on true
  left join private.bank_transactions t on t.household_id=p.household_id and t.id=p.transaction_id
  left join private.card_bills bill on bill.household_id=p.household_id and bill.id=p.card_bill_id
  left join private.accounts a on a.household_id=bill.household_id and a.id=bill.account_id
  left join private.bank_reconciliation_versions bank on bank.household_id=p.household_id and bank.payment_id=p.id
    and bank.payment_version=e.source_version
  left join private.payment_funding f on f.household_id=p.household_id and f.payment_id=p.id and f.payment_version=e.source_version
  left join private.payment_contributions ca on ca.household_id=p.household_id and ca.payment_id=p.id and ca.payment_version=e.source_version and ca.member_id=p.member_a
  left join private.payment_contributions cb on cb.household_id=p.household_id and cb.payment_id=p.id and cb.payment_version=e.source_version and cb.member_id=p.member_b
  cross join lateral (
    select coalesce(sum(x.financed_a_cents),0) a,coalesce(sum(x.financed_b_cents),0) b
    from private.payment_allocations x where x.household_id=p.household_id and x.payment_id=p.id and x.payment_version=e.source_version
  ) allocation;
$$;

create or replace function public.read_monthly_settlement(p_period date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  until_date date;
  previous record;
  confirmed record;
  forecast record;
  provisional record;
  external_open numeric;
  pending jsonb;
  data jsonb;
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01' or extract(day from p_period)<>1 then
    return private.sync_error('VALIDATION_ERROR','Informe o primeiro dia da competência.');end if;
  until_date:=(p_period+interval '1 month')::date;
  select * into strict previous from private.settlement_credit_at(actor.household_id,p_period);
  if cardinality(previous.members) is distinct from 2 then
    return private.sync_error('VALIDATION_ERROR','Integrantes indisponíveis.');end if;

  select coalesce(sum(e.paid_a),0) paid_a,coalesce(sum(e.paid_b),0) paid_b,
    coalesce(sum(e.contribution_a),0) contribution_a,coalesce(sum(e.contribution_b),0) contribution_b,
    coalesce(sum(e.responsibility_a),0) responsibility_a,coalesce(sum(e.responsibility_b),0) responsibility_b,
    coalesce(sum(e.credit_a) filter(where e.kind in('PAYMENT_APPLY','PAYMENT_REVERSE')),0) advance_a,
    coalesce(sum(e.credit_b) filter(where e.kind in('PAYMENT_APPLY','PAYMENT_REVERSE')),0) advance_b,
    coalesce(sum(e.credit_a) filter(where e.kind in('OPENING_APPLY','OPENING_REVERSE')),0) opening_a,
    coalesce(sum(e.credit_b) filter(where e.kind in('OPENING_APPLY','OPENING_REVERSE')),0) opening_b,
    coalesce(sum(e.credit_a) filter(where e.kind in('REIMBURSEMENT_APPLY','REIMBURSEMENT_REVERSE')),0) reimbursed_a,
    coalesce(sum(e.credit_b) filter(where e.kind in('REIMBURSEMENT_APPLY','REIMBURSEMENT_REVERSE')),0) reimbursed_b,
    coalesce(sum(e.credit_a),0) credit_a,coalesce(sum(e.credit_b),0) credit_b
  into confirmed from private.monthly_settlement_events(actor.household_id,previous.members[1],p_period,until_date) e;

  select coalesce(sum(f.share_a) filter(where f.status='APPROVED'),0) approved_a,
    coalesce(sum(f.share_b) filter(where f.status='APPROVED'),0) approved_b,
    coalesce(sum(f.share_a) filter(where f.status='PROJECTED'),0) projected_a,
    coalesce(sum(f.share_b) filter(where f.status='PROJECTED'),0) projected_b,
    count(*) filter(where f.status='UNKNOWN') as unknown_count
  into forecast from private.monthly_settlement_forecast(actor.household_id,p_period) f;

  select coalesce(sum(p.credit_a),0) credit_a,coalesce(sum(p.credit_b),0) credit_b,count(*) total
  into provisional from private.monthly_settlement_provisional(actor.household_id,p_period,until_date) p;

  select coalesce(sum(d.cents),0) into external_open from (
    select l.open_cents::numeric as cents from public.cash_loans_read l where l.household_id=actor.household_id
    union all
    select c.open_cents::numeric from public.third_party_cards_read c where c.household_id=actor.household_id
  ) d;
  select jsonb_build_object(
    'unclassified',(select count(*) from public.review_transactions_read t
      where t.household_id=actor.household_id and t.period=p_period and t.direction='OUT'
        and t.import_undone_at is null and (t.economic_type='UNCLASSIFIED' or t.needs_review)),
    'funding',coalesce((public.list_purchase_funding_pending(p_period,1)#>>'{data,total}')::bigint,0),
    'differences',(select count(*) from private.active_obligations o cross join lateral (
      select v.status from private.bank_difference_versions v where v.household_id=o.household_id and v.obligation_id=o.id
      order by v.version desc limit 1
    ) latest where o.household_id=actor.household_id and o.period=p_period and latest.status='UNEXPLAINED'),
    'reported',(select count(*) from public.calendar_occurrences_read r
      where r.household_id=actor.household_id and r.period=p_period and r.reported_version is not null and r.reported_payment_id is null),
    'reimbursements',(select count(*) from private.transfer_links l
      where l.household_id=actor.household_id and l.kind='COUPLE_SETTLEMENT' and l.state<>'REVERSED'
        and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)>=p_period
        and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)<until_date
        and not exists(select from private.couple_reimbursement_versions v where v.household_id=l.household_id and v.transfer_id=l.id)),
    'reimbursementCents',(select coalesce(sum(v.excess_cents),0)::text from private.couple_reimbursement_versions v
      where v.household_id=actor.household_id and v.version=1 and v.posting_date>=p_period and v.posting_date<until_date
        and private.couple_reimbursement_active(v.household_id,v.transfer_id)),
    'bankCents',(select coalesce(sum(c.pending_cents),0)::text
      from private.payments p join private.bank_reconciliation_versions v
        on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
      join private.payment_contributions c
        on c.household_id=p.household_id and c.payment_id=p.id and c.payment_version=p.version
      where p.household_id=actor.household_id and p.status='CONFIRMED' and p.card_bill_id is null
        and p.posting_date>=p_period and p.posting_date<until_date and v.snapshot->>'accountType' is distinct from 'CASH'),
    'cardCents',(select coalesce(sum(s.pending_cents::numeric),0)::text
      from public.card_bill_payment_states_read s join private.card_bills b on b.household_id=s.household_id and b.id=s.bill_id
      where s.household_id=actor.household_id and b.due_date>=p_period and b.due_date<until_date)
  ) into pending;

  data:=jsonb_build_object('period',p_period,'members',to_jsonb(previous.members),
    'previousCredit',jsonb_build_array(previous.credit_a::text,previous.credit_b::text),
    'confirmed',jsonb_build_object(
      'paid',jsonb_build_array(confirmed.paid_a::text,confirmed.paid_b::text),
      'contributions',jsonb_build_array(confirmed.contribution_a::text,confirmed.contribution_b::text),
      'responsibility',jsonb_build_array(confirmed.responsibility_a::text,confirmed.responsibility_b::text),
      'advance',jsonb_build_array(confirmed.advance_a::text,confirmed.advance_b::text),
      'opening',jsonb_build_array(confirmed.opening_a::text,confirmed.opening_b::text),
      'reimbursed',jsonb_build_array(confirmed.reimbursed_a::text,confirmed.reimbursed_b::text),
      'periodCredit',jsonb_build_array(confirmed.credit_a::text,confirmed.credit_b::text),
      'endingCredit',jsonb_build_array((previous.credit_a+confirmed.credit_a)::text,(previous.credit_b+confirmed.credit_b)::text)),
    'forecast',jsonb_build_object(
      'approvedDue',jsonb_build_array(forecast.approved_a::text,forecast.approved_b::text),
      'projectedDue',jsonb_build_array(forecast.projected_a::text,forecast.projected_b::text),
      'externalOpenCents',external_open::text,'unknownCount',forecast.unknown_count),
    'provisional',jsonb_build_object('credits',jsonb_build_array(provisional.credit_a::text,provisional.credit_b::text),'count',provisional.total),
    'pending',pending);
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Acerto indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;
