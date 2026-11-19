create table private.period_closure_history (
  household_id uuid not null,
  period date not null,
  version integer not null check(version>0),
  action text not null check(action in('CLOSE','REOPEN')),
  event_id uuid not null unique references public.audit_events(id),
  recorded_at timestamptz not null,
  basis jsonb,
  primary key(household_id,period,version),
  foreign key(household_id,period) references public.period_closures(household_id,period),
  check((action='CLOSE' and jsonb_typeof(basis)='object' and basis is not null) or (action='REOPEN' and basis is null))
);
alter table private.period_closure_history enable row level security;
revoke all on private.period_closure_history from public,anon,authenticated,service_role;
create trigger immutable_period_history before update or delete on private.period_closure_history
  for each row execute function private.immutable_audit();

alter function public.read_monthly_settlement(date) set schema private;
alter function private.read_monthly_settlement(date) rename to live_monthly_settlement;
alter function public.read_settlement_event(uuid) set schema private;
alter function private.read_settlement_event(uuid) rename to live_settlement_event;

create function private.period_settlement_rows(p_household uuid,p_period date,p_member_a uuid,p_block text)
returns table(id uuid,sort_day date,detail jsonb) language sql stable security invoker set search_path='' as $$
  select e.id,e.posting_date,e.detail
  from private.monthly_settlement_confirmed_lines(p_household,p_member_a,p_period,(p_period+interval '1 month')::date) e
  where p_block='CONFIRMED'

  union all

  select f.id,f.due_date,jsonb_build_object('id',f.id,'commitmentId',f.commitment_id,'kind',f.kind,'description',f.description,
    'period',f.period,'dueDate',f.due_date,'status',f.status,'dueCents',f.due_cents::text,
    'shares',case when f.share_a is not null and f.share_b is not null then jsonb_build_array(f.share_a::text,f.share_b::text) end)
    ||case when f.occurrence_id is not null then jsonb_build_object('occurrenceId',f.occurrence_id) else '{}'::jsonb end
  from private.monthly_settlement_forecast(p_household,p_period) f where p_block='FORECAST'

  union all

  select q.id,q.posting_date,jsonb_build_object('id',q.id,'version',q.version,'description',q.description,'postingDate',q.posting_date,
    'paidOn',q.paid_on,'pendingContributions',q.pending_contributions,'credits',jsonb_build_array(q.credit_a::text,q.credit_b::text))
  from private.monthly_settlement_provisional(p_household,p_period,(p_period+interval '1 month')::date) q where p_block='PROVISIONAL';
$$;

create function private.closed_period_basis(p_household uuid,p_period date) returns jsonb
language sql stable security invoker set search_path='' as $$
  select h.basis from public.period_closures c join private.period_closure_history h
    on h.household_id=c.household_id and h.period=c.period and h.version=c.version and h.action='CLOSE'
  where c.household_id=p_household and c.period=p_period and c.reopened_at is null;
$$;

create function private.valid_closure_month(p_period date) returns boolean
language sql immutable security invoker set search_path='' as $$
  select coalesce(p_period between date '0001-01-01' and date '9999-12-01' and extract(day from p_period)=1,false);
$$;

create function private.closure_integrity_errors(p_household uuid,p_period date,p_until date,p_members uuid[],p_settlement jsonb)
returns bigint language sql stable security invoker set search_path='' as $$
  with raw as materialized (
    select s.* from private.settlement_postings s
    where s.household_id=p_household and s.posting_date>=p_period and s.posting_date<p_until
  ), inconsistent as (
    select 1 from raw s
    group by coalesce(s.payment_id,s.opening_id,s.reimbursement_id),coalesce(s.payment_version,s.opening_version,s.reimbursement_version)
    having count(*)<>2 or count(distinct s.member_id)<>2 or count(distinct s.kind)<>1
      or count(distinct s.posting_date)<>1 or sum(s.cents)<>0 or bool_or(not s.member_id=any(p_members))

    union all

    select 1 from private.monthly_settlement_events(p_household,p_members[1],p_period,p_until) e
    where e.kind like 'PAYMENT_%' and (e.credit_a<>e.contribution_a-e.responsibility_a
      or e.credit_b<>e.contribution_b-e.responsibility_b)

    union all

    select 1 from raw s left join private.settlement_postings original
      on original.household_id=s.household_id and original.id=s.reverses
    left join private.opening_balances o on o.household_id=s.household_id and o.id=s.opening_id
    left join private.couple_reimbursement_versions r on r.household_id=s.household_id and r.transfer_id=s.reimbursement_id
      and r.version=s.reimbursement_version
    where (s.kind='REVERSE' and (original.kind,original.payment_id,original.opening_id,original.reimbursement_id,original.member_id,-original.cents)
      is distinct from ('APPLY',s.payment_id,s.opening_id,s.reimbursement_id,s.member_id,s.cents))
      or (s.kind='APPLY' and s.opening_id is not null
        and s.cents is distinct from case when s.member_id=o.member_a then o.credit_a_cents when s.member_id=o.member_b then -o.credit_a_cents end)
      or (s.kind='APPLY' and s.reimbursement_id is not null
        and s.cents is distinct from case when s.member_id=(r.snapshot->>'fromMemberId')::uuid then r.applied_cents
          when s.member_id=(r.snapshot->>'toMemberId')::uuid then -r.applied_cents end)

    union all

    select 1
    where p_settlement is null or cardinality(p_members) is distinct from 2
      or (p_settlement#>>'{previousCredit,0}')::numeric+(p_settlement#>>'{previousCredit,1}')::numeric<>0
      or (p_settlement#>>'{confirmed,periodCredit,0}')::numeric+(p_settlement#>>'{confirmed,periodCredit,1}')::numeric<>0

    union all

    select 1 from private.payments p
    where p.household_id=p_household and p.posting_date>=p_period and p.posting_date<p_until and p.status='CONFIRMED'
      and (select count(*) from raw s where s.payment_id=p.id and s.payment_version=p.version and s.kind='APPLY')<>2
  )
  select count(*) from inconsistent;
$$;

create function private.closure_source_stamp(p_household uuid,p_transaction uuid) returns text
language sql stable security invoker set search_path='' as $$
  with aliases as materialized (select id from private.identity_group(p_household,p_transaction)), refs as (
    select r.id,jsonb_build_array(r.id,r.pending_revision,r.source_missing_at is not null) basis
    from private.external_transaction_refs r join aliases t on t.id=r.transaction_id
    where r.household_id=p_household and (r.pending_revision is not null or r.source_missing_at is not null)
    union all
    select r.id,jsonb_build_array(r.id,r.pending_revision,false) from private.import_rows r join aliases t on t.id=r.transaction_id
    where r.household_id=p_household and r.pending_revision is not null
  )
  select encode(extensions.digest(jsonb_agg(basis order by id,basis)::text,'sha256'),'hex') from refs;
$$;

create function private.period_closure_inputs(p_household uuid,p_period date) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  until_date date:=(p_period+interval '1 month')::date;
  settlement jsonb:=private.live_monthly_settlement(p_period)->'data';
  income jsonb:=private.income_basis(p_household,p_period,true);
  review_items jsonb; items jsonb; members uuid[];
  open_count bigint; open_cents numeric; errors bigint; bases jsonb;
begin
  select array_agg(m.id order by m.member_order) into members from public.household_members m
  where m.household_id=p_household and m.active;
  errors:=private.closure_integrity_errors(p_household,p_period,until_date,members,settlement);
  with obligations as materialized (
    select o.id,o.version,o.due_date,c.kind,
      greatest(due.due_a-due.paid_a,0)::numeric+greatest(due.due_b-due.paid_b,0)::numeric as open_cents,
      due.paid_a::numeric+due.paid_b::numeric paid_cents,'OBLIGATION'::text target
    from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    cross join lateral private.card_bill_adjustment_balance(o.household_id,o.id) due
    where o.household_id=p_household and o.period=p_period and c.kind<>'THIRD_PARTY_ACQUISITION'
  ), bills as materialized (
    select b.id,b.version,b.due_date,s.paid_cents::numeric paid_cents,
      least(greatest(b.total_cents::numeric-s.paid_cents::numeric,0),s.open_cents::numeric+s.reserved_cents::numeric) remaining
    from private.card_bills b join public.card_bill_payment_states_read s on s.household_id=b.household_id and s.bill_id=b.id
    where b.household_id=p_household and b.due_date>=p_period and b.due_date<until_date and b.total_cents is not null
  ), bill_coverage as (
    select b.id,o.id obligation_id,o.open_cents,sum(least(t.capacity::numeric,t.available::numeric+reserve.cents)) represented
    from bills b cross join lateral private.card_bill_payment_targets(p_household,b.id) t
    join obligations o on o.id=t.obligation_id and o.open_cents>0
    cross join lateral (
      select coalesce(sum((u->>'cents')::numeric),0) cents from private.payments p
      join private.card_payment_versions v on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
      cross join lateral jsonb_array_elements(v.snapshot->'targetUses') u
      where p.household_id=p_household and p.card_bill_id=b.id and p.status='PROVISIONAL' and u->>'itemId'=t.item_id::text
    ) reserve
    where t.capacity is not null and t.available is not null
    group by b.id,o.id,o.open_cents
  ), reviewed as (
    select * from obligations

    union all
    select r.id,r.version,r.due_date,'RECURRENCE',r.adjusted_due_cents::numeric,0::numeric,'OCCURRENCE'
    from public.calendar_occurrences_read r where r.household_id=p_household and r.period=p_period and r.obligation_id is null

    union all
    -- The bill contributes only the open cash not already represented by this month's obligations.
    select b.id,b.version,b.due_date,'CARD_BILL',greatest(b.remaining-coverage.cents,0),b.paid_cents,'CARD_BILL'
    from bills b cross join lateral (
      select coalesce(sum(least(o.open_cents,o.represented)),0) cents from bill_coverage o where o.id=b.id
    ) coverage
  )
  select coalesce(jsonb_agg(jsonb_build_array(r.id,r.version,r.kind,r.due_date,r.open_cents::text,r.paid_cents::text,r.target) order by r.id),'[]'),
    count(*) filter(where r.open_cents>0 or r.open_cents is null),sum(r.open_cents) filter(where r.open_cents>0)
  into items,open_count,open_cents from reviewed r;

  with funding_available as materialized (select private.purchase_funding_unassigned_since(p_household) since_date),
  linked as materialized (
    select 'UNCLASSIFIED' k,t.id,t.version,null::numeric cents
    from public.review_transactions_read t where t.household_id=p_household and t.period=p_period
      and t.import_undone_at is null and (t.economic_type='UNCLASSIFIED' or t.needs_review)

    union all

    select 'FUNDING',o.id,o.version,null::numeric
    from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    cross join funding_available f
    left join lateral (select r.action from private.purchase_funding_reviews r where r.household_id=o.household_id and r.obligation_id=o.id
      order by r.version desc limit 1) last_review on true
    where o.household_id=p_household and o.period=p_period and c.kind in('ONE_OFF','RECURRENCE','CARD_PURCHASE')
      and last_review.action is distinct from 'OWN_FUNDS'
      and not exists(select from private.active_funding_links f where f.household_id=o.household_id and f.obligation_id=o.id)
      and exists(select from private.active_obligations active where active.household_id=o.household_id and active.id=o.id)
      and f.since_date<=private.purchase_funding_basis_date(o,c)

    union all

    select 'DIFFERENCES',o.id,v.version,null::numeric
    from private.active_obligations o cross join lateral (
      select v.status,v.version from private.bank_difference_versions v where v.household_id=o.household_id and v.obligation_id=o.id
      order by v.version desc limit 1) v
    where o.household_id=p_household and o.period=p_period and v.status='UNEXPLAINED'

    union all

    select 'REPORTED',r.id,r.reported_version,null::numeric
    from public.calendar_occurrences_read r where r.household_id=p_household and r.period=p_period
      and r.reported_version is not null and r.reported_payment_id is null

    union all

    select 'PROVISIONAL',p.id,p.version,null::numeric from private.payments p
    where p.household_id=p_household and p.posting_date>=p_period and p.posting_date<until_date and p.status='PROVISIONAL'

    union all

    select 'REIMBURSEMENTS',l.id,l.version,null::numeric from private.transfer_links l
    where l.household_id=p_household and l.kind='COUPLE_SETTLEMENT' and l.state<>'REVERSED'
      and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)>=p_period
      and coalesce((l.outgoing_basis->>'date')::date,(l.incoming_basis->>'date')::date)<until_date
      and not exists(select from private.couple_reimbursement_versions v where v.household_id=l.household_id and v.transfer_id=l.id)

    union all

    select 'REIMBURSEMENT_EXCESS',v.transfer_id,v.version,v.excess_cents::numeric from private.couple_reimbursement_versions v
    where v.household_id=p_household and v.version=1 and v.excess_cents>0 and v.posting_date>=p_period and v.posting_date<until_date
      and private.couple_reimbursement_active(v.household_id,v.transfer_id)

    union all

    select 'BANK_EXCESS',p.id,p.version,sum(c.pending_cents)
    from private.payments p join private.bank_reconciliation_versions v
      on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    join private.payment_contributions c on c.household_id=p.household_id and c.payment_id=p.id and c.payment_version=p.version
    where p.household_id=p_household and p.status='CONFIRMED' and p.card_bill_id is null and p.posting_date>=p_period and p.posting_date<until_date
      and v.snapshot->>'accountType' is distinct from 'CASH'
    group by p.id,p.version having sum(c.pending_cents)>0

    union all

    select 'CARD_EXCESS',s.bill_id,b.version,s.pending_cents::numeric
    from public.card_bill_payment_states_read s join private.card_bills b on b.household_id=s.household_id and b.id=s.bill_id
    where s.household_id=p_household and b.due_date>=p_period and b.due_date<until_date and s.pending_cents::numeric>0
  ), counts as (
    select k,count(*) n,sum(cents) total,jsonb_agg(jsonb_build_array(id,version,cents::text)
      ||case when k='UNCLASSIFIED' then jsonb_build_array(private.closure_source_stamp(p_household,id)) else '[]'::jsonb end
      order by id,version) refs
    from linked group by k
  ), checks as (
    select k,c.n,c.total,c.refs from (values('UNCLASSIFIED'),('FUNDING'),('DIFFERENCES'),('REPORTED'),('PROVISIONAL'),
      ('REIMBURSEMENTS'),('REIMBURSEMENT_EXCESS'),('BANK_EXCESS'),('CARD_EXCESS')) required(k)
    left join counts c using(k)
    union all select 'INCOME',case when income->>'status'='confirmed' then 0 else 1 end,null,null
    union all select 'OPEN_OBLIGATIONS',open_count,open_cents,null
    union all select 'INTEGRITY',errors,null,null
  )
  select jsonb_agg(jsonb_build_object('kind',k,'count',coalesce(n,0),'cents',total::text,
    'required',coalesce(n,0)>0 and k<>'INTEGRITY') order by k),
    jsonb_build_object('obligations',items,'exceptions',coalesce(jsonb_object_agg(k,refs) filter(where refs is not null),'{}'))
  into review_items,items from checks;

  select jsonb_object_agg(b.kind,coalesce(rows.items,'[]')) into bases
  from (values('CONFIRMED'),('FORECAST'),('PROVISIONAL')) b(kind)
  cross join lateral (
    select jsonb_agg(r.detail order by case when b.kind='FORECAST' then r.sort_day end,
      case when b.kind<>'FORECAST' then r.sort_day end desc,r.id) items
    from private.period_settlement_rows(p_household,p_period,members[1],b.kind) r
  ) rows;
  return jsonb_build_object('settlement',settlement,'incomeBasis',income,'checks',review_items,'links',items,'bases',bases);
end;$$;

create function private.period_closure_projection(p_basis jsonb) returns jsonb
language sql immutable strict security invoker set search_path='' as $$
  select jsonb_build_object('settlement',p_basis->'settlement','incomeBasis',p_basis->'incomeBasis','checks',p_basis->'checks');
$$;

create function private.period_closure_stamp(p_period date,p_version integer,p_basis jsonb) returns text
language sql immutable security invoker set search_path='' as $$
  select encode(extensions.digest(jsonb_build_array(p_period,p_version,p_basis)::text,'sha256'),'hex');
$$;

create function public.read_period_closure(p_period date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members; marker public.period_closures;
  frozen jsonb; live jsonb; timeline jsonb; status text; stamp text; data jsonb;
begin
  actor:=private.duplicate_actor();
  if not private.valid_closure_month(p_period) then
    return private.sync_error('VALIDATION_ERROR','Informe o primeiro dia da competência.');end if;
  select * into marker from public.period_closures c where c.household_id=actor.household_id and c.period=p_period;
  status:=case when marker.id is null then 'OPEN' when marker.reopened_at is null then 'CLOSED' else 'REOPENED' end;
  select h.basis into frozen from private.period_closure_history h
  where h.household_id=actor.household_id and h.period=p_period and h.action='CLOSE' order by h.version desc limit 1;
  if status<>'CLOSED' then
    live:=private.period_closure_inputs(actor.household_id,p_period);
    stamp:=private.period_closure_stamp(p_period,coalesce(marker.version,0),live);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('version',h.version,'action',h.action,'at',h.recorded_at,
    'eventId',h.event_id) order by h.version desc),'[]')
  into timeline from private.period_closure_history h where h.household_id=actor.household_id and h.period=p_period;
  data:=jsonb_build_object('id',marker.id,'period',p_period,'version',coalesce(marker.version,0),'status',status,
    'closedAt',marker.closed_at,'reopenedAt',marker.reopened_at,'stamp',stamp,'history',timeline,
    'checks',coalesce(live->'checks',frozen->'checks','[]'),
    'accepted',case when status='CLOSED' then coalesce(frozen->'accepted','[]') else '[]'::jsonb end,
    'snapshot',private.period_closure_projection(frozen));
  return jsonb_build_object('ok',true,'data',data,'version',coalesce(marker.version,1),'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Competência indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function private.write_period_closure(p_period date,p_acceptances jsonb,p_stamp text,p_version integer,
  p_key uuid,p_reason text,p_reopen boolean) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  actor public.household_members; marker public.period_closures; saved private.operation_keys;
  command_name text; reason text:=private.duplicate_reason(p_reason); fingerprint text;
  correlation uuid:=gen_random_uuid(); event_id uuid; original_event uuid; closure_id uuid; generation integer; record_time timestamptz;
  reviewed jsonb; acceptances jsonb; required jsonb; receipt jsonb; outcome jsonb; open_check jsonb;
begin
  actor:=private.duplicate_actor();
  if not private.valid_closure_month(p_period) or p_version is null or p_version<0 or p_key is null
    or reason is null or length(reason) not between 3 and 500 or private.rule_control_text(reason) then
    return private.sync_error('VALIDATION_ERROR','Informe a competência, a versão e a justificativa.');end if;
  if not p_reopen then
    if p_stamp is null or p_stamp!~'^[0-9a-f]{64}$' or jsonb_typeof(p_acceptances) is distinct from 'array' then
      return private.sync_error('VALIDATION_ERROR','Revise a prévia e informe os aceites da competência.');end if;
    if jsonb_array_length(p_acceptances)>12 or exists(select from jsonb_array_elements(p_acceptances) a
      where jsonb_typeof(a)<>'string') then
      return private.sync_error('VALIDATION_ERROR','Informe somente os aceites pedidos no checklist.');end if;
    select coalesce(jsonb_agg(a order by a),'[]') into acceptances from jsonb_array_elements(p_acceptances) a;
  end if;

  perform 1 from public.households h where h.id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;
  command_name:=case when p_reopen then 'reopen_period' else 'close_period' end;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_period,acceptances,p_stamp,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation=command_name and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  select * into marker from public.period_closures c where c.household_id=actor.household_id and c.period=p_period;
  if coalesce(marker.version,0)<>p_version
    or (p_reopen and (marker.id is null or marker.reopened_at is not null))
    or (not p_reopen and marker.id is not null and marker.reopened_at is null) then
    return private.sync_error('VERSION_CONFLICT','A competência mudou. Confira antes de confirmar novamente.');
  end if;

  if p_reopen then
    select h.event_id,h.basis into original_event,reviewed from private.period_closure_history h
    where h.household_id=actor.household_id and h.period=p_period and h.version=p_version and h.action='CLOSE';
  else
    reviewed:=private.period_closure_inputs(actor.household_id,p_period);
    if private.period_closure_stamp(p_period,p_version,reviewed) is distinct from p_stamp then
      return private.sync_error('VERSION_CONFLICT','As bases mudaram. Confira uma nova prévia do fechamento.');end if;
    if exists(select from jsonb_array_elements(reviewed->'checks') c
      where c->>'kind'='INTEGRITY' and (c->>'count')::bigint>0) then
      return private.sync_error('VALIDATION_ERROR','O fechamento exige corrigir a divergência de centavos.');end if;
    select coalesce(jsonb_agg(c->'kind' order by c->>'kind'),'[]') into required
    from jsonb_array_elements(reviewed->'checks') c where (c->>'required')::boolean;
    if acceptances is distinct from required then
      return private.sync_error('VALIDATION_ERROR','Aceite cada exceção ativa indicada no checklist.');end if;
    reviewed:=reviewed||jsonb_build_object('accepted',acceptances);
  end if;

  generation:=p_version+1;record_time:=clock_timestamp();closure_id:=coalesce(marker.id,gen_random_uuid());
  if p_reopen then
    update public.period_closures c set reopened_at=record_time,version=generation,updated_at=record_time where c.id=closure_id;
  else
    insert into public.period_closures as c(id,household_id,period,snapshot,closed_at,version)
      values(closure_id,actor.household_id,p_period,private.period_closure_projection(reviewed),record_time,generation)
    on conflict(household_id,period) do update
      set snapshot=excluded.snapshot,closed_at=record_time,reopened_at=null,version=generation,updated_at=record_time;
  end if;
  select c into open_check from jsonb_array_elements(reviewed->'checks') c where c->>'kind'='OPEN_OBLIGATIONS';
  outcome:=jsonb_build_object('period',p_period,'version',generation,'status',case when p_reopen then 'REOPENED' else 'CLOSED' end,
    'accepted',coalesce(reviewed->'accepted','[]'),'openCount',open_check->'count','openCents',open_check->'cents',
    'settlementCredit',reviewed#>'{settlement,confirmed,endingCredit}','incomeStatus',reviewed#>'{incomeBasis,status}');
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id,reverses)
  values(actor.household_id,actor.id,case when p_reopen then 'period.reopen' else 'period.close' end,
    closure_id,jsonb_build_object('after',outcome),reason,correlation,original_event) returning id into event_id;
  insert into private.period_closure_history(household_id,period,version,action,event_id,recorded_at,basis)
  values(actor.household_id,p_period,generation,case when p_reopen then 'REOPEN' else 'CLOSE' end,
    event_id,record_time,case when not p_reopen then reviewed end);
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',closure_id),'version',generation,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
  values(actor.household_id,actor.id,command_name,p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Competência indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A competência mudou. Recarregue o checklist.');
end;$$;

create function public.close_period(p_period date,p_acceptances jsonb,p_stamp text,p_version integer,p_key uuid,p_reason text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.write_period_closure(p_period,p_acceptances,p_stamp,p_version,p_key,p_reason,false);
$$;

create function public.reopen_period(p_period date,p_version integer,p_key uuid,p_reason text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.write_period_closure(p_period,null,null,p_version,p_key,p_reason,true);
$$;

create function public.list_period_closure_exceptions(p_period date,p_version integer,p_kind text,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; frozen jsonb; target_type text; data jsonb;
begin
  actor:=private.duplicate_actor();
  target_type:=case p_kind when 'UNCLASSIFIED' then 'TRANSACTION' when 'FUNDING' then 'OBLIGATION'
    when 'DIFFERENCES' then 'OBLIGATION' when 'REPORTED' then 'OCCURRENCE' when 'PROVISIONAL' then 'PAYMENT'
    when 'REIMBURSEMENTS' then 'REIMBURSEMENT' when 'REIMBURSEMENT_EXCESS' then 'REIMBURSEMENT'
    when 'BANK_EXCESS' then 'PAYMENT' when 'CARD_EXCESS' then 'CARD_BILL' end;
  if not private.valid_closure_month(p_period) or p_version is null or p_version<1 or p_page is null
    or p_page not between 1 and 100000 or (p_kind is distinct from 'OPEN_OBLIGATIONS' and target_type is null) then
    return private.sync_error('VALIDATION_ERROR','Informe uma versão, uma exceção e uma página válidas.');end if;
  select h.basis into frozen from private.period_closure_history h where h.household_id=actor.household_id
    and h.period=p_period and h.version=p_version and h.action='CLOSE';
  if not found then raise exception 'Versão de fechamento indisponível.' using errcode='42501';end if;
  if not coalesce((frozen->'accepted')?p_kind,false) then
    return private.sync_error('VALIDATION_ERROR','Esta exceção não foi aceita na versão informada.');end if;

  with eligible as materialized (
    select r.n,jsonb_build_object('id',r.item->0,'version',r.item->1,'target',r.item->6,
      'cents',r.item->4,'dueDate',r.item->3) detail
    from jsonb_array_elements(frozen#>'{links,obligations}') with ordinality r(item,n)
    where p_kind='OPEN_OBLIGATIONS' and ((r.item->>4)::numeric>0 or r.item->>4 is null)

    union all

    select r.n,jsonb_build_object('id',r.item->0,'version',r.item->1,'target',target_type,
      'cents',r.item->2,'dueDate',null)
    from jsonb_array_elements(frozen#>array['links','exceptions',p_kind]) with ordinality r(item,n)
    where p_kind<>'OPEN_OBLIGATIONS'
  ), page as (
    select * from eligible order by n limit 20 offset (p_page-1)*20
  )
  select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from eligible),
    'rows',coalesce(jsonb_agg(p.detail order by p.n),'[]')) into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',p_version,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Versão de fechamento indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.read_monthly_settlement(p_period date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; frozen jsonb;
begin
  actor:=private.duplicate_actor();
  if not private.valid_closure_month(p_period) then
    return private.sync_error('VALIDATION_ERROR','Informe o primeiro dia da competência.');end if;
  frozen:=private.closed_period_basis(actor.household_id,p_period);
  if frozen is null then return private.live_monthly_settlement(p_period);end if;
  return jsonb_build_object('ok',true,'data',frozen->'settlement','version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Acerto indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create or replace function public.read_income_basis(p_period date,p_projection boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare member public.household_members; frozen jsonb;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.financial_member(member.household_id) then raise exception 'Acesso não autorizado' using errcode='42501';end if;
  if not private.valid_closure_month(p_period) then raise exception 'Competência inválida' using errcode='22023';end if;
  frozen:=private.closed_period_basis(member.household_id,p_period)->'incomeBasis';
  return coalesce(frozen,private.income_basis(member.household_id,p_period,p_projection));
end;$$;

create or replace function public.list_monthly_settlement_lines(p_period date,p_block text,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; frozen jsonb; members uuid[]; data jsonb;
begin
  actor:=private.duplicate_actor();
  if not private.valid_closure_month(p_period)
    or p_block is null or p_block not in('CONFIRMED','FORECAST','PROVISIONAL') or p_page is null or p_page not between 1 and 100000 then
    return private.sync_error('VALIDATION_ERROR','Informe a competência, o bloco e a página.');end if;
  frozen:=private.closed_period_basis(actor.household_id,p_period)#>array['bases',p_block];
  if frozen is not null then
    select jsonb_build_object('page',p_page,'pageSize',20,'total',jsonb_array_length(frozen),
      'rows',coalesce(jsonb_agg(frozen->g.i order by g.i),'[]')) into data
    from generate_series((p_page-1)*20,least(p_page*20,jsonb_array_length(frozen))-1) g(i);
  else
    select c.members into members from private.settlement_credit_at(actor.household_id,date '0001-01-01') c;
    if cardinality(members) is distinct from 2 then return private.sync_error('VALIDATION_ERROR','Integrantes indisponíveis.');end if;
    with eligible as materialized (
      select r.*,case when p_block='FORECAST' then r.sort_day end ascending_day,
        case when p_block<>'FORECAST' then r.sort_day end descending_day
      from private.period_settlement_rows(actor.household_id,p_period,members[1],p_block) r
    ), page as (
      select * from eligible order by ascending_day,descending_day desc,id limit 20 offset (p_page-1)*20
    )
    select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from eligible),
      'rows',coalesce(jsonb_agg(p.detail order by p.ascending_day,p.descending_day desc,p.id),'[]')) into data from page p;
  end if;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Acerto indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.read_settlement_event(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; frozen jsonb; period date; line jsonb;
begin
  actor:=private.duplicate_actor();
  select date_trunc('month',s.posting_date::timestamp)::date into period
  from private.settlement_postings s where s.household_id=actor.household_id and s.id=p_id;
  if not found then raise exception 'Base do acerto indisponível.' using errcode='42501';end if;
  frozen:=private.closed_period_basis(actor.household_id,period);
  if frozen is null then return private.live_settlement_event(p_id);end if;
  select e into line from jsonb_array_elements(frozen#>'{bases,CONFIRMED}') e where e->>'id'=p_id::text;
  if not found then raise exception 'Base do acerto indisponível.' using errcode='42501';end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('members',frozen#>'{settlement,members}','line',line),
    'version',(line->>'version')::integer,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Base do acerto indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

revoke all on function private.live_monthly_settlement(date),private.live_settlement_event(uuid),
  private.period_settlement_rows(uuid,date,uuid,text),private.closed_period_basis(uuid,date),
  private.valid_closure_month(date),private.closure_integrity_errors(uuid,date,date,uuid[],jsonb),
  private.closure_source_stamp(uuid,uuid),private.period_closure_inputs(uuid,date),
  private.period_closure_projection(jsonb),private.period_closure_stamp(date,integer,jsonb),
  private.write_period_closure(date,jsonb,text,integer,uuid,text,boolean),
  public.read_period_closure(date),public.close_period(date,jsonb,text,integer,uuid,text),public.reopen_period(date,integer,uuid,text),
  public.list_period_closure_exceptions(date,integer,text,integer),
  public.read_monthly_settlement(date),public.read_settlement_event(uuid),public.list_monthly_settlement_lines(date,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.read_period_closure(date),public.close_period(date,jsonb,text,integer,uuid,text),
  public.reopen_period(date,integer,uuid,text),public.read_monthly_settlement(date),public.read_settlement_event(uuid),
  public.list_monthly_settlement_lines(date,text,integer),public.list_period_closure_exceptions(date,integer,text,integer) to authenticated;
