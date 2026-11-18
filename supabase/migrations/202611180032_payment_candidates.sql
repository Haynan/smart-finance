create table private.payment_match_evidence (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null,
  commitment_id uuid not null,
  approved_obligation_id uuid not null,
  kind text not null check(kind in('REFERENCE','BENEFICIARY','ALIAS')),
  evidence_key text not null,
  source_id uuid not null,
  approved_by uuid not null,
  version integer not null default 1 check(version>0),
  updated_at timestamptz not null default now(),
  unique(household_id,commitment_id,kind),
  foreign key(household_id,commitment_id) references private.commitments(household_id,id),
  foreign key(household_id,approved_obligation_id) references private.obligations(household_id,id),
  foreign key(household_id,source_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,approved_by) references public.household_members(household_id,id)
);
alter table private.payment_match_evidence enable row level security;
revoke all on private.payment_match_evidence from public,anon,authenticated,service_role;

create function private.payment_candidate_score(p_due date,p_open bigint,p_movement_date date,p_available bigint,
  p_reference boolean,p_beneficiary boolean,p_alias boolean,p_account boolean) returns jsonb
language sql immutable security invoker set search_path='' as $$
  with gaps as (
    select p_movement_date-p_due as days,abs(p_open::numeric-p_available::numeric) as amount
  )
  select jsonb_build_object(
    'score',sum(f.points),'dateDistance',abs(g.days),'amountDistance',g.amount::text,
    'factors',coalesce(jsonb_agg(jsonb_build_object('kind',f.kind,'points',f.points) order by f.position)
      filter(where f.points>0),'[]'::jsonb))
  from gaps g cross join lateral (values
    (1,'REFERENCE',case when p_reference then 40 else 0 end),
    (2,'BENEFICIARY',case when p_beneficiary then 30 else 0 end),
    (3,'ALIAS',case when p_alias and p_beneficiary is not true then 15 else 0 end),
    (4,'ACCOUNT',case when p_account then 10 else 0 end),
    (5,'DATE_NEAR',case when abs(g.days)<=3 then 10 else 0 end),
    (6,'DATE_WINDOW',case when g.days between -7 and 15 and abs(g.days)>3 then 5 else 0 end),
    (7,'AMOUNT',case when g.amount=0 then 10 else 0 end)
  ) f(position,kind,points) group by g.days,g.amount;
$$;

create function private.payment_match_bill_coverage(p_household uuid,p_obligation uuid) returns numeric
language sql stable security invoker set search_path='' as $$
  with possible_links as materialized (
    select i.bill_id,i.id as item_id
    from private.active_transaction_obligation_links l join private.card_bill_items i on i.household_id=l.household_id
      and i.removed_at is null and i.transaction_id is not null
      and private.effective_transaction_id(i.household_id,i.transaction_id)=l.transaction_id
    where l.household_id=p_household and l.obligation_id=p_obligation
    union
    select a.bill_id,a.item_id from private.card_bill_adjustments a
      where a.household_id=p_household and a.obligation_id=p_obligation and a.kind in('FEE','CARRY')
  ), bills as materialized (
    select s.bill_id as id,case when b.total_cents is not null then least(greatest(b.total_cents::numeric-s.paid_cents::numeric,0),
      s.open_cents::numeric+s.reserved_cents::numeric) end as remaining
    from (select distinct x.bill_id from possible_links x) linked
    join private.card_bills b on b.household_id=p_household and b.id=linked.bill_id
    join public.card_bill_payment_states_read s on s.household_id=p_household and s.bill_id=b.id
  ), reserved as (
    select p.card_bill_id as bill_id,(u->>'itemId')::uuid as item_id,sum((u->>'cents')::numeric) as cents
    from bills b join private.payments p on p.household_id=p_household and p.card_bill_id=b.id and p.status='PROVISIONAL'
    join private.card_payment_versions v on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    cross join lateral jsonb_array_elements(v.snapshot->'targetUses') u
    group by p.card_bill_id,(u->>'itemId')::uuid
  ), owned as materialized (
    select b.id as bill_id,b.remaining,t.item_id,t.obligation_id,
      least(t.capacity::numeric,t.available::numeric+coalesce(r.cents,0)) as represented
    from bills b cross join lateral private.card_bill_payment_targets(p_household,b.id) t
    left join reserved r on r.bill_id=b.id and r.item_id=t.item_id where t.obligation_id is not null
  ), excessive as (
    select o.bill_id from owned o group by o.bill_id,o.remaining having sum(o.represented)>o.remaining
  )
  select case when bool_or(o.item_id is null or o.represented is null or o.remaining is null or excessive.bill_id is not null)
    then null else coalesce(sum(o.represented),0) end
  from possible_links x left join owned o on o.bill_id=x.bill_id and o.item_id=x.item_id and o.obligation_id=p_obligation
  left join excessive on excessive.bill_id=x.bill_id;
$$;

create function private.payment_match_targets(p_household uuid,p_period date,p_id uuid)
returns table(id uuid,due_date date,details jsonb)
language sql stable security invoker set search_path='' as $$
  select o.id,o.due_date,jsonb_build_object(
    'id',o.id,'commitmentId',c.id,'version',o.version,'description',c.description,'dueDate',o.due_date,
    'openCents',balance.open::text,'expectedAccountId',r.account_id,
    'reported',case when report.occurrence_id is not null
      then jsonb_build_object('paidOn',report.paid_on,'cents',report.cents::text,'version',report.version) end,
    'status',case when paid.confirmed>0 then 'PARTIAL' when report.occurrence_id is not null or paid.provisional then 'REPORTED' else 'OPEN' end)
  from private.active_obligations o
  join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
  left join private.recurrences r on r.household_id=c.household_id and r.id=c.id
  left join private.recurrence_occurrences occurrence on occurrence.household_id=o.household_id and occurrence.obligation_id=o.id
  left join private.recurrence_payment_reports report on report.household_id=o.household_id and report.occurrence_id=occurrence.id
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
  cross join lateral (select greatest(o.total_cents-paid.confirmed-refunds.cents-bill.cents,0) as open) balance
  where o.household_id=p_household and (p_period is null or o.period=p_period) and (p_id is null or o.id=p_id)
    and c.kind in('ONE_OFF','RECURRENCE') and bill.cents is not null and balance.open>0
    and o.snapshot#>>'{incomeBasis,status}' is distinct from 'projection';
$$;

create function private.payment_statement_row(p_movement private.bank_transactions) returns boolean
language sql stable security invoker set search_path='' as $$
  select case
    when p_movement.source='PLUGGY' then exists(select from private.external_transaction_refs r join private.external_account_refs a
      on a.household_id=r.household_id and a.id=r.account_ref_id and a.account_id=p_movement.account_id
      where r.household_id=p_movement.household_id and r.transaction_id=p_movement.id
        and r.source_missing_at is null and r.pending_revision is null)
    when p_movement.source in('OFX','CSV') then exists(select from private.import_rows r join private.import_batches b
      on b.household_id=r.household_id and b.id=r.batch_id and b.account_id=p_movement.account_id and b.state='COMPLETE'
      where r.household_id=p_movement.household_id and r.transaction_id=p_movement.id and r.pending_revision is null)
    else false
  end;
$$;

create function private.payment_match_available(p_movement private.bank_transactions,p_obligation uuid) returns bigint
language plpgsql stable security invoker set search_path='' as $$
declare
  source_ids uuid[]:=array[p_movement.id];
  has_overlay boolean;
begin
  if p_movement.id is null or p_movement.import_undone_at is not null or p_movement.cents is null or p_movement.cents<=0
    or p_movement.direction<>'OUT' or p_movement.currency<>'BRL' or p_movement.status not in('POSTED','PENDING')
    or p_movement.economic_type not in('UNCLASSIFIED','EXPENSE','FEE')
    or not exists(select from private.accounts a where a.household_id=p_movement.household_id and a.id=p_movement.account_id and a.type='BANK')
    or exists(select from private.transaction_duplicate_merges m where m.household_id=p_movement.household_id
      and m.shadow_id=p_movement.id and m.state='ACTIVE')
  then return null;end if;
  has_overlay:=exists(select from private.transaction_duplicate_merges m where m.household_id=p_movement.household_id
    and m.canonical_id=p_movement.id and m.state='ACTIVE');
  if has_overlay then
    select array_agg(id order by id) into source_ids from private.identity_group(p_movement.household_id,p_movement.id);
  end if;
  if has_overlay or exists(select from private.duplicate_candidates d where d.household_id=p_movement.household_id and d.state='OPEN'
      and (d.first_transaction_id=p_movement.id or d.second_transaction_id=p_movement.id)) then
    if private.classification_origin_pending(p_movement) then return null;end if;
  elsif exists(select from private.external_transaction_refs r where r.household_id=p_movement.household_id
      and r.transaction_id=p_movement.id and (r.source_missing_at is not null or r.pending_revision is not null))
    or exists(select from private.import_rows r where r.household_id=p_movement.household_id
      and r.transaction_id=p_movement.id and r.pending_revision is not null)
  then return null;end if;
  if not private.payment_statement_row(p_movement) then
    if not has_overlay or not exists(select from private.bank_transactions t where t.household_id=p_movement.household_id
      and t.id=any(source_ids) and t.id<>p_movement.id and t.account_id=p_movement.account_id and t.cents=p_movement.cents
      and t.direction=p_movement.direction and t.currency=p_movement.currency and t.import_undone_at is null
      and (t.status=p_movement.status or (p_movement.source='MANUAL' and t.status='POSTED'))
      and private.payment_statement_row(t))
    then return null;end if;
  end if;
  if exists(select from private.transfer_links l where l.household_id=p_movement.household_id and l.state<>'REVERSED'
      and (l.outgoing_transaction_id=any(source_ids) or l.incoming_transaction_id=any(source_ids)))
    or exists(select from private.transaction_obligation_links l join private.active_obligations o
      on o.household_id=l.household_id and o.id=l.obligation_id where l.household_id=p_movement.household_id
      and l.transaction_id=any(source_ids) and l.obligation_id<>p_obligation)
    or exists(select from private.payments p where p.household_id=p_movement.household_id and p.transaction_id=any(source_ids)
      and p.status<>'REVERSED' and (p.status<>'PROVISIONAL' or p.card_bill_id is not null or p.transaction_id<>p_movement.id
        or not exists(select from private.payment_allocations a where a.household_id=p.household_id and a.payment_id=p.id
          and a.payment_version=p.version and a.obligation_id=p_obligation)
        or exists(select from private.payment_allocations a where a.household_id=p.household_id and a.payment_id=p.id
          and a.payment_version=p.version and a.obligation_id<>p_obligation)))
  then return null;end if;
  return p_movement.cents;
end;$$;

create function private.payment_match_posted(p_movement private.bank_transactions) returns boolean
language sql stable security invoker set search_path='' as $$
  select case when p_movement.status='POSTED' then true when p_movement.source='MANUAL' then exists(
    select from private.transaction_duplicate_merges m join private.bank_transactions t
      on t.household_id=m.household_id and t.id=m.shadow_id
    where m.household_id=p_movement.household_id and m.canonical_id=p_movement.id and m.state='ACTIVE'
      and t.account_id=p_movement.account_id and t.cents=p_movement.cents and t.currency=p_movement.currency
      and t.direction=p_movement.direction and t.status='POSTED' and t.import_undone_at is null and private.payment_statement_row(t)
  ) else false end;
$$;

create function private.payment_match_keys(p_movement private.bank_transactions) returns jsonb
language sql stable security invoker set search_path='' as $$
  with reference_keys as (
    select distinct encode(extensions.digest(jsonb_build_array(c.mode,c.connector_id,r.provider_code)::text,'sha256'),'hex') as key
    from private.identity_group(p_movement.household_id,p_movement.id) g
    join private.bank_transactions t on t.household_id=p_movement.household_id and t.id=g.id and t.source='PLUGGY'
      and t.account_id=p_movement.account_id and t.cents=p_movement.cents and t.direction='OUT'
      and t.status='POSTED' and t.import_undone_at is null
    join private.external_transaction_refs r on r.household_id=t.household_id and r.transaction_id=t.id
      and r.provider_code is not null and r.source_missing_at is null and r.pending_revision is null
    join private.external_account_refs a on a.household_id=r.household_id and a.account_id=t.account_id and a.id=r.account_ref_id
    join private.bank_connections c on c.household_id=a.household_id and c.id=a.connection_id
  )
  select jsonb_build_object('REFERENCE',(select case when count(*)=1 then min(key) end from reference_keys),
    'BENEFICIARY',private.effective_counterparty(p_movement.household_id,p_movement.id),
    'ALIAS',case when not private.rule_control_text(p_movement.original_description)
        and length(private.normalized_rule_description(p_movement.original_description)) between 1 and 200
      then private.normalized_rule_description(p_movement.original_description) end);
$$;

create function private.payment_match_candidate(p_movement private.bank_transactions,p_account_name text,p_available bigint,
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
    'blockedReason',case when not posted then 'NOT_POSTED' end);
end;$$;

create function public.list_reconciliation_targets(p_period date,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; data jsonb;
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01'
    or extract(day from p_period)<>1 or p_page is null or p_page not between 1 and 100000
  then return private.sync_error('VALIDATION_ERROR','Informe a competência e a página.');end if;
  with targets as materialized (select * from private.payment_match_targets(actor.household_id,p_period,null)),
  page as (select * from targets order by due_date,id limit 20 offset (p_page-1)*20)
  select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from targets),
    'rows',coalesce(jsonb_agg(p.details order by p.due_date,p.id),'[]')) into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Conciliação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function public.read_payment_candidates(p_obligation_id uuid,p_mode text default 'INITIAL',p_page integer default 1,
  p_from date default null,p_to date default null,p_account_id uuid default null,p_term text default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  target jsonb;
  terms jsonb;
  data jsonb;
  due date;
  first_day date:=p_from;
  last_day date:=p_to;
  search_term text:=private.normalized_rule_description(p_term);
begin
  actor:=private.duplicate_actor();
  if p_obligation_id is null or p_mode is null or p_mode not in('INITIAL','EXPANDED') or p_page is null or p_page not between 1 and 100000
    or (p_mode='INITIAL' and (p_page<>1 or num_nonnulls(p_from,p_to,p_account_id,p_term)>0))
    or p_from not between date '0001-01-01' and date '9999-12-31' or p_to not between date '0001-01-01' and date '9999-12-31'
    or p_from>p_to or (p_term is not null and (length(search_term) not between 1 and 200 or private.rule_control_text(p_term)))
  then return private.sync_error('VALIDATION_ERROR','Revise a busca de pagamentos.');end if;
  if p_account_id is not null and not exists(select from private.accounts a where a.household_id=actor.household_id
    and a.id=p_account_id and a.type='BANK') then raise exception 'Conta indisponível' using errcode='42501';end if;
  select t.details,t.due_date into target,due from private.payment_match_targets(actor.household_id,null,p_obligation_id) t;
  if not found then raise exception 'Obrigação indisponível' using errcode='42501';end if;
  if p_mode='INITIAL' then
    first_day:=greatest(due-7,date '0001-01-01');
    last_day:=least(due+15,date '9999-12-31');
  end if;
  select coalesce(jsonb_object_agg(e.kind,e.evidence_key),'{}') into terms from private.payment_match_evidence e
    where e.household_id=actor.household_id and e.commitment_id=(target->>'commitmentId')::uuid;

  with scope as materialized (
    select t as movement,t.id,t.civil_date,a.name as account_name
    from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id and a.type='BANK'
    where t.household_id=actor.household_id and t.direction='OUT' and t.currency='BRL' and t.cents>0 and t.import_undone_at is null
      and t.economic_type in('UNCLASSIFIED','EXPENSE','FEE')
      and (p_mode='EXPANDED' or t.status='POSTED' or t.source='MANUAL')
      and (first_day is null or (t.period>=date_trunc('month',first_day::timestamp)::date and t.civil_date>=first_day))
      and (last_day is null or (t.period<=date_trunc('month',last_day::timestamp)::date and t.civil_date<=last_day))
      and (p_account_id is null or t.account_id=p_account_id)
      and (search_term is null or position(search_term in private.normalized_rule_description(t.original_description))>0)
  ), available as materialized (
    select s.*,q.cents from scope s cross join lateral (
      select private.payment_match_available(s.movement,p_obligation_id) as cents offset 0
    ) q where q.cents is not null
  ), initial_scored as materialized (
    select a.id,private.payment_match_candidate(a.movement,a.account_name,a.cents,target,terms) as candidate
    from available a where p_mode='INITIAL'
  ), initial_ranked as (
    select s.candidate,row_number() over(order by (s.candidate->>'score')::integer desc,
      (s.candidate->>'dateDistance')::integer,(s.candidate->>'amountDistance')::numeric,s.id) as position,
      count(*) over(partition by s.candidate->>'score')>1 as tied
    from initial_scored s where (s.candidate->>'score')::integer>=30 and s.candidate->>'blockedReason' is null
  ), expanded_page as materialized (
    select * from available a where p_mode='EXPANDED' order by a.civil_date desc,a.id limit 20 offset (p_page-1)*20
  ), page as materialized (
    select i.candidate||jsonb_build_object('tied',i.tied) as candidate,i.position
    from initial_ranked i where i.position<=5
    union all
    select private.payment_match_candidate(e.movement,e.account_name,e.cents,target,terms),
      row_number() over(order by e.civil_date desc,e.id) from expanded_page e
  )
  select jsonb_build_object('obligation',target,'mode',p_mode,'page',p_page,'pageSize',case when p_mode='INITIAL' then 5 else 20 end,
    'total',case when p_mode='INITIAL' then count(*) else (select count(*) from available) end,
    'rows',coalesce(jsonb_agg(p.candidate order by p.position),'[]')) into data from page p;
  return jsonb_build_object('ok',true,'data',data,'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Obrigação ou conta indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function private.payment_match_evidence_plan(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  movement private.bank_transactions;
  target jsonb;
  selected_kind text;
  chosen text;
  proof_stamp text;
  evidence_version integer;
  obligation_id uuid;
  selected_commitment uuid;
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['obligationId','obligationVersion','transactionId','transactionVersion','kind']<>'{}'::jsonb
    or jsonb_typeof(p_payload->'obligationId') is distinct from 'string' or jsonb_typeof(p_payload->'transactionId') is distinct from 'string'
    or jsonb_typeof(p_payload->'obligationVersion') is distinct from 'number' or p_payload->>'obligationVersion' !~ '^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'transactionVersion') is distinct from 'number' or p_payload->>'transactionVersion' !~ '^[1-9][0-9]{0,9}$'
    or coalesce(p_payload->>'kind','') not in('REFERENCE','BENEFICIARY','ALIAS')
  then raise exception 'Evidência inválida' using errcode='22023';end if;
  obligation_id:=(p_payload->>'obligationId')::uuid;
  selected_kind:=p_payload->>'kind';
  select t.details into target from private.payment_match_targets(p_household,null,obligation_id) t;
  if not found then raise exception 'Obrigação indisponível' using errcode='42501';end if;
  select * into movement from private.bank_transactions t where t.household_id=p_household and t.id=(p_payload->>'transactionId')::uuid;
  if not found then raise exception 'Movimento indisponível' using errcode='42501';end if;
  if (p_payload->>'obligationVersion')::integer<>(target->>'version')::integer
    or (p_payload->>'transactionVersion')::integer<>movement.version
  then raise exception 'Dados alterados' using errcode='40001';end if;
  if private.payment_match_available(movement,obligation_id) is null or not private.payment_match_posted(movement)
  then raise exception 'Origem indisponível para evidência' using errcode='22023';end if;
  chosen:=private.payment_match_keys(movement)->>selected_kind;
  if chosen is null then raise exception 'Evidência não identificada na origem' using errcode='22023';end if;
  selected_commitment:=(target->>'commitmentId')::uuid;
  select e.version into evidence_version from private.payment_match_evidence e where e.household_id=p_household
    and e.commitment_id=selected_commitment and e.kind=selected_kind;
  -- A identidade opaca da linha detecta alterações da prova sem depender da versão financeira.
  with origins as materialized (select id from private.identity_group(p_household,movement.id)),
  stamps as (
    select 'MOVEMENT' as category,t.id,t.xmin::text as generation,t.ctid::text as stamp from origins g
      join private.bank_transactions t on t.household_id=p_household and t.id=g.id
    union all
    select 'PROVIDER',r.id,r.xmin::text,r.ctid::text from origins g
      join private.external_transaction_refs r on r.household_id=p_household and r.transaction_id=g.id
    union all
    select 'FILE_ROW',r.id,r.xmin::text,r.ctid::text from origins g
      join private.import_rows r on r.household_id=p_household and r.transaction_id=g.id
    union all
    select 'FILE_BATCH',b.id,b.version::text,b.ctid::text from private.import_batches b
      where b.household_id=p_household and exists(select from origins g
        join private.import_rows r on r.household_id=b.household_id and r.batch_id=b.id and r.transaction_id=g.id)
    union all
    select 'MERGE',m.id,m.version::text,m.ctid::text from private.transaction_duplicate_merges m
      where m.household_id=p_household and m.canonical_id=movement.id and m.state='ACTIVE'
  )
  select encode(extensions.digest(jsonb_agg(jsonb_build_array(s.category,s.id,s.generation,s.stamp) order by s.category,s.id)::text,'sha256'),'hex')
    into proof_stamp from stamps s;
  return jsonb_build_object('secretKey',chosen,'preview',jsonb_build_object('payload',p_payload,'commitmentId',selected_commitment,
    'evidenceVersion',coalesce(evidence_version,0),'proofStamp',proof_stamp,'proofLabel',case selected_kind
      when 'REFERENCE' then 'Referência da origem bancária'
      when 'BENEFICIARY' then 'Beneficiário identificado na origem bancária'
      else 'Descrição normalizada do movimento' end));
end;$$;

create function public.preview_payment_match_evidence(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; plan jsonb;
begin
  actor:=private.duplicate_actor();
  plan:=private.payment_match_evidence_plan(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'data',plan->'preview','version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Obrigação ou movimento indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT','Revise a origem e a obrigação atualizadas.');
  when data_exception then return private.sync_error('VALIDATION_ERROR','Escolha uma evidência disponível em movimento liquidado.');
end;$$;

create function public.approve_payment_match_evidence(p_payload jsonb,p_preview jsonb,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  previous private.payment_match_evidence;
  plan jsonb;
  receipt jsonb;
  evidence_id uuid;
  next_version integer;
  target_commitment uuid;
  target_obligation uuid;
  source_transaction uuid;
  evidence_kind text;
  fingerprint text;
  correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception 'Justificativa ou chave inválida' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id
    and operation='approve_payment_match_evidence' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  plan:=private.payment_match_evidence_plan(actor.household_id,p_payload);
  if plan->'preview' is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001';end if;
  target_commitment:=(p_preview->>'commitmentId')::uuid;
  target_obligation:=(p_payload->>'obligationId')::uuid;
  source_transaction:=(p_payload->>'transactionId')::uuid;
  evidence_kind:=p_payload->>'kind';
  select * into previous from private.payment_match_evidence e where e.household_id=actor.household_id
    and e.commitment_id=target_commitment and e.kind=evidence_kind;
  next_version:=coalesce(previous.version,0)+1;
  insert into private.payment_match_evidence(household_id,commitment_id,approved_obligation_id,kind,evidence_key,source_id,approved_by,version)
    values(actor.household_id,target_commitment,target_obligation,evidence_kind,plan->>'secretKey',source_transaction,actor.id,next_version)
    on conflict(household_id,commitment_id,kind) do update set approved_obligation_id=excluded.approved_obligation_id,
      evidence_key=excluded.evidence_key,source_id=excluded.source_id,approved_by=excluded.approved_by,version=excluded.version,updated_at=now()
    returning id into evidence_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'reconciliation.evidence_approve',evidence_id,jsonb_build_object(
      'before',case when previous.id is not null then jsonb_build_object('obligationId',previous.approved_obligation_id,
        'kind',previous.kind,'version',previous.version,'transactionId',previous.source_id) end,
      'after',jsonb_build_object('obligationId',target_obligation,'kind',evidence_kind,'version',next_version,'transactionId',source_transaction)),
      btrim(p_reason),correlation);
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',evidence_id),'version',next_version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'approve_payment_match_evidence',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Obrigação ou movimento indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT','A evidência mudou. Revise a prévia atualizada.');
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a evidência e a justificativa.');
end;$$;

revoke all on function private.payment_candidate_score(date,bigint,date,bigint,boolean,boolean,boolean,boolean),
  private.payment_match_bill_coverage(uuid,uuid),private.payment_match_targets(uuid,date,uuid),private.payment_statement_row(private.bank_transactions),
  private.payment_match_available(private.bank_transactions,uuid),private.payment_match_posted(private.bank_transactions),
  private.payment_match_keys(private.bank_transactions),
  private.payment_match_candidate(private.bank_transactions,text,bigint,jsonb,jsonb),private.payment_match_evidence_plan(uuid,jsonb),
  public.list_reconciliation_targets(date,integer),public.read_payment_candidates(uuid,text,integer,date,date,uuid,text),
  public.preview_payment_match_evidence(jsonb),public.approve_payment_match_evidence(jsonb,jsonb,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.list_reconciliation_targets(date,integer),public.read_payment_candidates(uuid,text,integer,date,date,uuid,text),
  public.preview_payment_match_evidence(jsonb),public.approve_payment_match_evidence(jsonb,jsonb,uuid,text)
  to authenticated;
