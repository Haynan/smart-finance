-- Identidades físicas e referências de origem permanecem intactas; apenas a projeção ativa é mesclada.
alter table private.duplicate_candidates
  add column version integer not null default 1 check(version>0),
  add column state text not null default 'OPEN' check(state in('OPEN','DISTINCT','MERGED')),
  add column merge_id uuid,add column decided_by uuid,add column decided_at timestamptz,add column decision_reason text,
  add foreign key(household_id,decided_by) references public.household_members(household_id,id);
create table private.transaction_duplicate_merges (
  id uuid primary key default gen_random_uuid(),household_id uuid not null,candidate_id uuid not null,
  canonical_id uuid not null,shadow_id uuid not null,check(canonical_id<>shadow_id),
  state text not null default 'ACTIVE' check(state in('ACTIVE','REVERSED')),version integer not null default 1 check(version>0),
  approved_preview jsonb not null,canonical_basis jsonb not null,shadow_basis jsonb not null,created_by uuid not null,created_at timestamptz not null default clock_timestamp(),reason text not null,
  reversed_by uuid,reversed_at timestamptz,reversal_reason text,
  unique(household_id,id),
  foreign key(household_id,candidate_id) references private.duplicate_candidates(household_id,id),
  foreign key(household_id,canonical_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,shadow_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,created_by) references public.household_members(household_id,id),
  foreign key(household_id,reversed_by) references public.household_members(household_id,id)
);
create unique index duplicate_active_shadow on private.transaction_duplicate_merges(household_id,shadow_id) where state='ACTIVE';
create index duplicate_active_canonical on private.transaction_duplicate_merges(household_id,canonical_id,shadow_id) where state='ACTIVE';
alter table private.duplicate_candidates add foreign key(household_id,merge_id) references private.transaction_duplicate_merges(household_id,id);
alter table private.transaction_duplicate_merges enable row level security;
revoke all on private.transaction_duplicate_merges from public,anon,authenticated,service_role;
grant select on private.transaction_duplicate_merges to authenticated;
create policy duplicate_merge_read on private.transaction_duplicate_merges for select to authenticated using(private.financial_member(household_id));
create view public.transaction_duplicate_merges_read with(security_invoker=true) as
 select id,household_id,candidate_id,canonical_id,shadow_id,state,version,approved_preview,created_by,created_at,reason,reversed_by,reversed_at,reversal_reason from private.transaction_duplicate_merges;
revoke all on public.transaction_duplicate_merges_read from public,anon,authenticated,service_role;
grant select on public.transaction_duplicate_merges_read to authenticated;

create function private.effective_transaction_id(p_household uuid,p_id uuid) returns uuid language sql stable security invoker set search_path='' as $$
 select coalesce((select canonical_id from private.transaction_duplicate_merges where household_id=p_household and shadow_id=p_id and state='ACTIVE'),p_id);$$;
create function private.identity_group(p_household uuid,p_id uuid) returns table(id uuid) language sql stable security invoker set search_path='' as $$
 -- Materializar evita resolver novamente o canônico para cada associação examinada pelo plano.
 with canonical as materialized(select private.effective_transaction_id(p_household,p_id) as id)
 select id from canonical union all
 select m.shadow_id from canonical c join lateral(
 select association.shadow_id from private.transaction_duplicate_merges association
 where association.household_id=p_household and association.canonical_id=c.id and association.state='ACTIVE' offset 0) m on true;$$;
create function private.effective_counterparty(p_household uuid,p_id uuid) returns text language sql stable security invoker set search_path='' as $$
 select case when count(distinct t.counterparty_key)=1 then min(t.counterparty_key) end from private.identity_group(p_household,p_id) g
 join lateral(select source.* from private.bank_transactions source where source.household_id=p_household and source.id=g.id offset 0) t on true where t.import_undone_at is null;$$;
create function private.duplicate_effective_state(p_candidate private.duplicate_candidates) returns text language sql stable security invoker set search_path='' as $$
 with endpoints as materialized(select private.effective_transaction_id(p_candidate.household_id,p_candidate.first_transaction_id) as a,
 private.effective_transaction_id(p_candidate.household_id,p_candidate.second_transaction_id) as b),
 group_a as materialized(select id from private.identity_group(p_candidate.household_id,(select a from endpoints))),
 group_b as materialized(select id from private.identity_group(p_candidate.household_id,(select b from endpoints)))
 select case when a=b then 'MERGED' when p_candidate.state='DISTINCT' then 'DISTINCT'
 when exists(select 1 from group_a ga cross join group_b gb join lateral(
 select d.id from private.duplicate_candidates d where d.household_id=p_candidate.household_id and d.state='DISTINCT'
 and d.first_transaction_id=least(ga.id,gb.id) and d.second_transaction_id=greatest(ga.id,gb.id) offset 0) decision on true) then 'DISTINCT' else 'OPEN' end from endpoints;$$;
create function private.identity_source_pending(p_household uuid,p_id uuid) returns boolean language sql stable security invoker set search_path='' as $$
 select (select count(distinct t.counterparty_key)>1 from private.identity_group(p_household,p_id) g join lateral(select source.* from private.bank_transactions source where source.household_id=p_household and source.id=g.id offset 0) t on true where t.import_undone_at is null) or exists(select 1 from private.identity_group(p_household,p_id) g join lateral(select source.* from private.bank_transactions source where source.household_id=p_household and source.id=g.id offset 0) t on true
 where t.import_undone_at is not null or t.cents is null or t.cents<=0
 or exists(select 1 from private.external_transaction_refs r where r.household_id=p_household and r.transaction_id=t.id and (r.pending_revision is not null or r.source_missing_at is not null))
 or exists(select 1 from private.import_rows r where r.household_id=p_household and r.transaction_id=t.id and r.pending_revision is not null)
 or exists(select 1 from private.transaction_duplicate_merges m where m.household_id=p_household and m.shadow_id=t.id and m.state='ACTIVE'
   and private.transfer_basis(p_household,t.id) is distinct from m.shadow_basis));$$;
create or replace function private.classification_origin_pending(p_movement private.bank_transactions) returns boolean language sql stable security invoker set search_path='' as $$
 with group_ids as materialized(select id from private.identity_group(p_movement.household_id,p_movement.id)),
 related as materialized(select d.* from group_ids g join lateral(
 select candidate.* from private.duplicate_candidates candidate where candidate.household_id=p_movement.household_id
 and (candidate.first_transaction_id=g.id or candidate.second_transaction_id=g.id) offset 0) d on true)
 select private.identity_source_pending(p_movement.household_id,p_movement.id) or exists(
 select 1 from related d join lateral(select source.import_undone_at from private.bank_transactions source where source.household_id=d.household_id and source.id=d.first_transaction_id offset 0) a on true
 join lateral(select source.import_undone_at from private.bank_transactions source where source.household_id=d.household_id and source.id=d.second_transaction_id offset 0) b on true
 where a.import_undone_at is null and b.import_undone_at is null and private.duplicate_effective_state(d)='OPEN');$$;

create function private.guard_duplicate_overlay() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then raise exception 'Histórico de identidades imutável' using errcode='23514';end if;
 if tg_op='UPDATE' then
  if (to_jsonb(new)-array['state','version','reversed_by','reversed_at','reversal_reason']) is distinct from (to_jsonb(old)-array['state','version','reversed_by','reversed_at','reversal_reason'])
   or old.state<>'ACTIVE' or new.state<>'REVERSED' or new.version<>old.version+1 then raise exception 'Associação imutável' using errcode='23514';end if;
 elsif new.state='ACTIVE' and exists(select 1 from private.transaction_duplicate_merges m where m.household_id=new.household_id and m.state='ACTIVE'
   and (m.shadow_id=new.canonical_id or m.canonical_id=new.shadow_id or m.shadow_id=new.shadow_id)) then
  raise exception 'Cadeia ou ciclo de identidades' using errcode='23514';end if;
 return new;
end;$$;
create trigger duplicate_overlay_guard before insert or update or delete on private.transaction_duplicate_merges for each row execute function private.guard_duplicate_overlay();

create view public.transaction_obligation_links_history_read with(security_invoker=true) as
 select household_id,transaction_id,obligation_id,cents::text as cents,created_at from private.transaction_obligation_links;
revoke all on public.transaction_obligation_links_history_read from public,anon,authenticated,service_role;
grant select on public.transaction_obligation_links_history_read to authenticated;
create or replace view private.active_transaction_obligation_links with(security_invoker=true) as
 select l.* from private.transaction_obligation_links l where private.effective_transaction_id(l.household_id,l.transaction_id)=l.transaction_id
 and not exists(select 1 from private.classification_rule_applications a where a.household_id=l.household_id and a.generated_obligation_id=l.obligation_id and a.state='UNDONE');

create view public.review_transactions_history_read with(security_invoker=true) as
 select t.id,t.household_id,t.account_id,t.source,t.source_date_raw,t.date_semantic,t.civil_date,t.period,t.original_description as description,
 t.cents::text as cents,t.direction,t.currency,t.economic_type,t.status,t.category_id,t.payer_id,t.operational_member_id,t.reported_by,t.confirmed_by,t.confirmed_at,
 t.version,t.created_at,t.updated_at,t.import_undone_at,t.original_cents::text as original_cents,t.original_currency,
 to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as source_instant,
 t.review_state,t.reviewed_by,t.reviewed_at,a.name as account_name,a.type as account_type,a.ownership,a.owner_id,
 private.classification_origin_pending(t) as needs_review,links.total>0 as has_obligation,case when links.total=1 then links.id end as obligation_id,
 case when links.total=1 then links.version end as obligation_version,coalesce(responsibility.value,'UNASSIGNED') as responsibility,
 private.effective_counterparty(t.household_id,t.id) is not null as has_counterparty,
 private.effective_transaction_id(t.household_id,t.id) as canonical_id,m.id as merge_id,m.version as merge_version
 from private.bank_transactions t join private.accounts a on a.id=t.account_id
 left join private.transaction_duplicate_merges m on m.household_id=t.household_id and m.shadow_id=t.id and m.state='ACTIVE'
 left join lateral(select count(*) as total,min(l.obligation_id::text)::uuid as id,min(o.version) as version from private.active_transaction_obligation_links l
   join private.obligations o on o.id=l.obligation_id and o.household_id=t.household_id where l.household_id=t.household_id and l.transaction_id=t.id) links on true
 left join lateral(select case when count(distinct mode)>1 then 'MIXED' else min(mode) end as value from(
  select case when c.snapshot->'snapshot'->'weights'->>1='0' then 'PERSONAL_A' when c.snapshot->'snapshot'->'weights'->>0='0' then 'PERSONAL_B' else 'SHARED' end as mode
  from private.active_transaction_obligation_links l join private.obligation_components c on c.household_id=t.household_id and c.obligation_id=l.obligation_id
  where l.household_id=t.household_id and l.transaction_id=t.id and c.kind<>'DISCOUNT') policies) responsibility on true;
revoke all on public.review_transactions_history_read from public,anon,authenticated,service_role;
grant select on public.review_transactions_history_read to authenticated;
create or replace view public.review_transactions_read with(security_invoker=true) as select * from public.review_transactions_history_read where id=canonical_id;

create view public.transfer_transactions_history_read with(security_invoker=true) as
 select r.*,exists(select 1 from private.payments p where p.household_id=r.household_id and p.transaction_id=r.id and p.status<>'REVERSED') as has_payment,
 exists(select 1 from public.period_closures c where c.household_id=r.household_id and c.period=r.period and c.reopened_at is null) as period_closed,
 private.active_transfer_id(r.household_id,r.id) as active_transfer_id,r.needs_review as transfer_needs_review from public.review_transactions_history_read r;
revoke all on public.transfer_transactions_history_read from public,anon,authenticated,service_role;
grant select on public.transfer_transactions_history_read to authenticated;
-- Preserve the existing column order; new identity columns are appended after the 019 fields.
create or replace view public.transfer_transactions_read with(security_invoker=true) as
 select r.id,r.household_id,r.account_id,r.source,r.source_date_raw,r.date_semantic,r.civil_date,r.period,r.description,r.cents,r.direction,r.currency,r.economic_type,r.status,
 r.category_id,r.payer_id,r.operational_member_id,r.reported_by,r.confirmed_by,r.confirmed_at,r.version,r.created_at,r.updated_at,r.import_undone_at,r.original_cents,r.original_currency,
 r.source_instant,r.review_state,r.reviewed_by,r.reviewed_at,r.account_name,r.account_type,r.ownership,r.owner_id,r.needs_review,r.has_obligation,r.obligation_id,r.obligation_version,
 r.responsibility,r.has_counterparty,r.has_payment,r.period_closed,r.active_transfer_id,r.transfer_needs_review,r.canonical_id,r.merge_id,r.merge_version
 from public.transfer_transactions_history_read r where r.id=r.canonical_id;

create function private.review_transaction_json(p_household uuid,p_id uuid) returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('id',r.id,'accountId',r.account_id,'source',r.source,'sourceDateRaw',r.source_date_raw,'dateSemantic',r.date_semantic,'sourceInstant',r.source_instant,
 'date',r.civil_date,'period',r.period,'description',r.description,'cents',r.cents,'originalCents',r.original_cents,'originalCurrency',r.original_currency,
 'direction',r.direction,'status',r.status,'economicType',r.economic_type,'categoryId',r.category_id,'payerId',r.payer_id,'operatorId',r.operational_member_id,
 'reviewState',r.review_state,'needsReview',r.needs_review,'responsibility',r.responsibility,'version',r.version,'accountName',r.account_name,'accountType',r.account_type,
 'ownership',r.ownership,'ownerId',r.owner_id,'hasObligation',r.has_obligation,'hasCounterparty',r.has_counterparty,'obligationId',r.obligation_id,'obligationVersion',r.obligation_version,
 'importUndoneAt',r.import_undone_at,'reviewedBy',r.reviewed_by,'reviewedAt',r.reviewed_at)
 from public.review_transactions_history_read r where r.household_id=p_household and r.id=p_id;$$;
-- This graph deliberately ignores the overlay, so a prospective shadow cannot hide incompatible financial evidence.
create function private.physical_obligation_graph(p_household uuid,p_id uuid) returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'version',o.version,'cents',l.cents::text) order by o.id),'[]')
 from private.transaction_obligation_links l join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id
 where l.household_id=p_household and l.transaction_id=p_id and not exists(select 1 from private.classification_rule_applications a
 where a.household_id=l.household_id and a.generated_obligation_id=l.obligation_id and a.state='UNDONE');$$;
create function private.duplicate_side(p_household uuid,p_id uuid) returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('transaction',private.review_transaction_json(p_household,t.id),
 'identity',jsonb_build_object('transactionId',t.id,'canonicalId',private.effective_transaction_id(p_household,t.id),'shadowMergeId',m.id,'shadowMergeVersion',m.version),
 'effectiveTransaction',case when m.id is not null then private.review_transaction_json(p_household,m.canonical_id) end,
 'source',jsonb_build_object('externalRefCount',(select count(*) from private.external_transaction_refs r where r.household_id=p_household and r.transaction_id in(select id from private.identity_group(p_household,t.id))),
 'importRowCount',(select count(*) from private.import_rows r where r.household_id=p_household and r.transaction_id in(select id from private.identity_group(p_household,t.id))),
 'pendingRevision',exists(select 1 from private.external_transaction_refs r where r.household_id=p_household and r.transaction_id in(select id from private.identity_group(p_household,t.id)) and r.pending_revision is not null)
 or exists(select 1 from private.import_rows r where r.household_id=p_household and r.transaction_id in(select id from private.identity_group(p_household,t.id)) and r.pending_revision is not null),
 'sourceMissing',exists(select 1 from private.external_transaction_refs r where r.household_id=p_household and r.transaction_id in(select id from private.identity_group(p_household,t.id)) and r.source_missing_at is not null)),
 'financial',jsonb_build_object('obligations',private.physical_obligation_graph(p_household,private.effective_transaction_id(p_household,t.id)),
 'payment',(select jsonb_build_object('id',p.id,'version',p.version,'status',p.status) from private.payments p where p.household_id=p_household and p.transaction_id=private.effective_transaction_id(p_household,t.id) and p.status<>'REVERSED'),
 'transfer',(select jsonb_build_object('id',l.id,'version',l.version,'state',l.state) from private.transfer_links l where l.household_id=p_household and l.state<>'REVERSED' and private.effective_transaction_id(p_household,t.id) in(l.outgoing_transaction_id,l.incoming_transaction_id)),
 'periodClosed',exists(select 1 from public.period_closures c join private.bank_transactions b on b.household_id=c.household_id and b.period=c.period
 where c.household_id=p_household and c.reopened_at is null and b.id in(select id from private.identity_group(p_household,t.id)))))
 from private.bank_transactions t left join private.transaction_duplicate_merges m on m.household_id=t.household_id and m.shadow_id=t.id and m.state='ACTIVE'
 where t.household_id=p_household and t.id=p_id;$$;

create or replace view public.duplicate_candidates_read with(security_invoker=true) as
 select c.id,c.household_id,c.account_id,c.first_transaction_id,c.second_transaction_id,c.match_kind,c.matched_value,c.created_at,
 jsonb_build_object('id',a.id,'description',a.original_description,'date',a.civil_date,'direction',a.direction,'source',a.source,'cents',a.cents::text,'originalCents',a.original_cents::text,'originalCurrency',coalesce(a.original_currency,a.currency)) as first_record,
 jsonb_build_object('id',b.id,'description',b.original_description,'date',b.civil_date,'direction',b.direction,'source',b.source,'cents',b.cents::text,'originalCents',b.original_cents::text,'originalCurrency',coalesce(b.original_currency,b.currency)) as second_record,
 c.version,c.state,private.duplicate_effective_state(c) as effective_state,c.merge_id,c.decided_by,c.decided_at,c.decision_reason,
 private.duplicate_side(c.household_id,c.first_transaction_id) as first_side,private.duplicate_side(c.household_id,c.second_transaction_id) as second_side,
 private.effective_transaction_id(c.household_id,c.first_transaction_id) as first_canonical_id,private.effective_transaction_id(c.household_id,c.second_transaction_id) as second_canonical_id
 from private.duplicate_candidates c join private.bank_transactions a on a.household_id=c.household_id and a.id=c.first_transaction_id
 join private.bank_transactions b on b.household_id=c.household_id and b.id=c.second_transaction_id;

create function private.plan_duplicate_pair(p_household uuid,p_payload jsonb) returns private.duplicate_candidates language plpgsql stable security invoker set search_path='' as $$
declare candidate private.duplicate_candidates;field text;pointer jsonb;physical uuid;expected uuid;actual integer;
begin
 if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or p_payload-array['candidateId','first','second','effectiveFirst','effectiveSecond','canonicalId']<>'{}'
 or jsonb_typeof(p_payload->'candidateId') is distinct from 'string' then raise exception 'Seleção inválida' using errcode='22023';end if;
 select * into candidate from private.duplicate_candidates where household_id=p_household and id=(p_payload->>'candidateId')::uuid;
 if not found then raise exception 'Candidatura indisponível' using errcode='42501';end if;
 foreach field in array array['first','second','effectiveFirst','effectiveSecond'] loop
  pointer:=p_payload->field;
  if jsonb_typeof(pointer) is distinct from 'object' or pointer-array['id','version']<>'{}' or jsonb_typeof(pointer->'id') is distinct from 'string'
   or jsonb_typeof(pointer->'version') is distinct from 'number' or coalesce(pointer->>'version','')!~'^[1-9][0-9]{0,9}$' then raise exception 'Versão inválida' using errcode='22023';end if;
  physical:=case when field in('first','effectiveFirst') then candidate.first_transaction_id else candidate.second_transaction_id end;
  expected:=case when field in('first','second') then physical else private.effective_transaction_id(p_household,physical) end;
  select version into actual from private.bank_transactions where household_id=p_household and id=expected;
  if expected::text is distinct from pointer->>'id' or actual::text is distinct from pointer->>'version' then raise exception 'Identidade alterada' using errcode='40001';end if;
 end loop;
 if private.effective_transaction_id(p_household,candidate.first_transaction_id)=private.effective_transaction_id(p_household,candidate.second_transaction_id) then raise exception 'Candidatura resolvida' using errcode='40001';end if;
 return candidate;
end;$$;

create function private.duplicate_block(p_household uuid,p_canonical uuid,p_shadow uuid,p_reversal boolean default false) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare a private.bank_transactions;b private.bank_transactions;graph_a jsonb;graph_b jsonb;
begin
 select * into a from private.bank_transactions where household_id=p_household and id=p_canonical;
 select * into b from private.bank_transactions where household_id=p_household and id=p_shadow;
 if exists(select 1 from public.period_closures c where c.household_id=p_household and c.reopened_at is null and (c.period in(a.period,b.period)
 or exists(select 1 from private.transaction_obligation_links l join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id where l.household_id=p_household and l.transaction_id in(a.id,b.id) and o.period=c.period))) then
  return jsonb_build_object('code','PERIOD_CLOSED','reason','Reabra as competências de caixa e consumo afetadas.');end if;
 if not p_reversal and ((a.account_id,a.direction,a.cents,a.currency) is distinct from (b.account_id,b.direction,b.cents,b.currency)
 or a.cents is null or a.cents<=0 or a.import_undone_at is not null or b.import_undone_at is not null or private.identity_source_pending(p_household,a.id) or private.identity_source_pending(p_household,b.id)) then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Conta, direção e valor BRL devem coincidir; resolva as pendências da origem.');end if;
 if not p_reversal and b.source='MANUAL' and (b.review_state='CONFIRMED' or b.economic_type<>'UNCLASSIFIED' or b.category_id is not null or b.operational_member_id is not null)
 and ((b.economic_type,b.category_id,b.operational_member_id) is distinct from (a.economic_type,a.category_id,a.operational_member_id)
 or (b.review_state='CONFIRMED' and a.review_state<>'CONFIRMED')) then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Preserve a classificação manual: escolha o manual como canônico ou confirme antes a mesma classificação, categoria e responsável operacional, inclusive campos vazios.');end if;
 graph_a:=private.physical_obligation_graph(p_household,a.id);graph_b:=private.physical_obligation_graph(p_household,b.id);
 if (graph_b<>'[]' and graph_b is distinct from graph_a)
 or exists(select 1 from private.payments p where p.household_id=p_household and p.transaction_id=b.id and p.status<>'REVERSED')
 or private.active_transfer_id(p_household,b.id) is not null then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Escolha o detentor do único grafo financeiro como canônico; grafos diferentes exigem correção prévia.');end if;
 if p_reversal and exists(select 1 from private.payments p where p.household_id=p_household and p.transaction_id=a.id and p.status='CONFIRMED') then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Pagamento confirmado impede separar esta identidade.');end if;
 return null;
end;$$;

create function private.plan_duplicate_merge(p_household uuid,p_payload jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare c private.duplicate_candidates;canonical uuid;shadow uuid;a jsonb;b jsonb;warnings text[]:='{}';affected jsonb;
begin
 c:=private.plan_duplicate_pair(p_household,p_payload);
 canonical:=(p_payload->>'canonicalId')::uuid;
 if canonical is null or canonical not in(private.effective_transaction_id(p_household,c.first_transaction_id),private.effective_transaction_id(p_household,c.second_transaction_id)) then raise exception 'Canônico inválido' using errcode='22023';end if;
 shadow:=case when canonical=private.effective_transaction_id(p_household,c.first_transaction_id) then private.effective_transaction_id(p_household,c.second_transaction_id) else private.effective_transaction_id(p_household,c.first_transaction_id) end;
 if exists(select 1 from private.transaction_duplicate_merges m where m.household_id=p_household and m.canonical_id=shadow and m.state='ACTIVE') then raise exception 'Canônico com origens não pode virar alias' using errcode='22023';end if;
 a:=private.review_transaction_json(p_household,canonical);b:=private.review_transaction_json(p_household,shadow);
 if a->>'date' is distinct from b->>'date' then warnings:=array_append(warnings,'ORIGIN_DATES_DIFFER');end if;
 if a->>'description' is distinct from b->>'description' then warnings:=array_append(warnings,'ORIGIN_DESCRIPTIONS_DIFFER');end if;
 if a->>'status'='PENDING' or b->>'status'='PENDING' then warnings:=array_append(warnings,'BANK_PENDING');end if;
 if private.identity_source_pending(p_household,canonical) or private.identity_source_pending(p_household,shadow) then warnings:=array_append(warnings,'SOURCE_REVIEW');end if;
 if a->>'source'='MANUAL' then warnings:=array_append(warnings,'CANONICAL_MANUAL');end if;
 if private.physical_obligation_graph(p_household,canonical)<>'[]' or private.active_transfer_id(p_household,canonical) is not null
 or exists(select 1 from private.payments where household_id=p_household and transaction_id=canonical and status<>'REVERSED') then warnings:=array_append(warnings,'FINANCIAL_AUTHORITY_PRESERVED');end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'version',d.version,'state',d.state) order by d.id),'[]') into affected from private.duplicate_candidates d where d.household_id=p_household
 and least(private.effective_transaction_id(p_household,d.first_transaction_id),private.effective_transaction_id(p_household,d.second_transaction_id))=least(canonical,shadow)
 and greatest(private.effective_transaction_id(p_household,d.first_transaction_id),private.effective_transaction_id(p_household,d.second_transaction_id))=greatest(canonical,shadow);
 if jsonb_array_length(affected)>1000 or jsonb_array_length(private.physical_obligation_graph(p_household,canonical))>100 or jsonb_array_length(private.physical_obligation_graph(p_household,shadow))>100 then raise exception 'Limite de revisão excedido' using errcode='22023';end if;
 if exists(select 1 from jsonb_array_elements(affected) d where d->>'state'='DISTINCT') then warnings:=array_append(warnings,'PREVIOUS_DISTINCT');end if;
 return jsonb_build_object('candidateId',c.id,'version',c.version,'canonicalId',canonical,'shadowId',shadow,'first',private.duplicate_side(p_household,c.first_transaction_id),
 'second',private.duplicate_side(p_household,c.second_transaction_id),'affectedCandidates',affected,'activeCountBefore',2,'activeCountAfter',1,
 'hiddenCash',case when b->>'accountType' in('BANK','CASH') then jsonb_build_object('transactionId',shadow,'accountId',b->'accountId','status',b->'status','centsSigned',
 (case when b->>'direction'='OUT' then -(b->>'cents')::bigint else (b->>'cents')::bigint end)::text) end,'warnings',to_jsonb(warnings),'blocked',private.duplicate_block(p_household,canonical,shadow));
end;$$;

create function private.plan_duplicate_reversal(p_household uuid,p_id uuid,p_version integer) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare m private.transaction_duplicate_merges;dependencies jsonb;
begin
 select * into m from private.transaction_duplicate_merges where household_id=p_household and id=p_id;
 if not found then raise exception 'Associação indisponível' using errcode='42501';end if;
 if m.state<>'ACTIVE' or m.version is distinct from p_version then raise exception 'Associação alterada' using errcode='40001';end if;
 select coalesce(jsonb_agg(x.value order by x.value->>'kind',x.value->>'id'),'[]') into dependencies from(
 select distinct jsonb_build_object('kind','OBLIGATION','id',o.id,'version',o.version) as value from private.transaction_obligation_links l join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id where l.household_id=p_household and l.transaction_id in(m.canonical_id,m.shadow_id)
 union all select jsonb_build_object('kind','PAYMENT','id',p.id,'version',p.version) from private.payments p where p.household_id=p_household and p.transaction_id in(m.canonical_id,m.shadow_id) and p.status<>'REVERSED'
 union all select jsonb_build_object('kind','TRANSFER','id',l.id,'version',l.version) from private.transfer_links l where l.household_id=p_household and l.state<>'REVERSED' and (l.outgoing_transaction_id in(m.canonical_id,m.shadow_id) or l.incoming_transaction_id in(m.canonical_id,m.shadow_id))) x;
 if jsonb_array_length(dependencies)>1000 then raise exception 'Limite de dependências excedido' using errcode='22023';end if;
 return jsonb_build_object('id',m.id,'version',m.version,'canonical',private.duplicate_side(p_household,m.canonical_id),'shadow',private.duplicate_side(p_household,m.shadow_id),
 'activeCountBefore',1,'activeCountAfter',2,'dependencies',dependencies,'blocked',private.duplicate_block(p_household,m.canonical_id,m.shadow_id,true),'warnings',jsonb_build_array('RESTORES_ACTIVE_SOURCE'));
end;$$;


-- Guardas e ingresso existentes, substituídos em lugar para preservar chamadas já compiladas.

create function private.duplicate_reason(p_reason text) returns text language sql immutable security invoker set search_path='' as $$
 select btrim(p_reason,chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(32)||chr(160)||chr(5760)||chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279));$$;
revoke all on function private.duplicate_reason(text) from public,anon,authenticated,service_role;

create function private.duplicate_actor() returns public.household_members language plpgsql stable security invoker set search_path='' as $$
declare actor public.household_members;
begin
 select * into actor from public.household_members where user_id=(select auth.uid()) and active;
 if not found or not private.is_member(actor.household_id,false) then raise exception 'Família indisponível' using errcode='42501';end if;
 if (select auth.jwt()->>'aal') is distinct from 'aal2' then raise exception 'MFA obrigatório' using errcode='28000';end if;
 if not private.financial_member(actor.household_id) then raise exception 'Aceite indisponível' using errcode='42501';end if;
 return actor;
end;$$;
create function public.preview_duplicate_merge(p_payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;failure text;
begin
 actor:=private.duplicate_actor();
 return jsonb_build_object('ok',true,'data',private.plan_duplicate_merge(actor.household_id,p_payload),'version',1,'correlationId',gen_random_uuid());
exception when insufficient_privilege or invalid_authorization_specification or serialization_failure or no_data_found or data_exception or check_violation then
 failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='28000' then 'MFA_REQUIRED' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
 return private.sync_error(failure,'Revise as identidades, as origens e as versões antes de confirmar.');
end;$$;
create function public.preview_duplicate_merge_reversal(p_id uuid,p_version integer) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;failure text;
begin
 actor:=private.duplicate_actor();
 return jsonb_build_object('ok',true,'data',private.plan_duplicate_reversal(actor.household_id,p_id,p_version),'version',p_version,'correlationId',gen_random_uuid());
exception when insufficient_privilege or invalid_authorization_specification or serialization_failure or no_data_found or data_exception or check_violation then
 failure:=case when sqlstate='42501' then 'FORBIDDEN' when sqlstate='28000' then 'MFA_REQUIRED' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' else 'VALIDATION_ERROR' end;
 return private.sync_error(failure,'Revise o estado atual e as dependências da associação.');
end;$$;

-- One persistence boundary for the three identity decisions; every branch holds the household lock.
create function private.execute_duplicate_command(p_operation text,p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text,p_id uuid default null) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;c private.duplicate_candidates;m private.transaction_duplicate_merges;approved jsonb;before_data jsonb;result jsonb;
 fingerprint text;created uuid;correlation uuid:=gen_random_uuid();failure text;
begin
 actor:=private.duplicate_actor();p_reason:=private.duplicate_reason(p_reason);
 if p_operation not in('merge_duplicate_transactions','mark_duplicate_distinct','reverse_duplicate_merge') or p_key is null or p_version is null or p_version<1
 or p_reason is null or private.rule_text_length(p_reason) not between 3 and 500
 or (p_operation<>'mark_duplicate_distinct' and jsonb_typeof(p_preview) is distinct from 'object') then raise exception 'Decisão inválida' using errcode='22023';end if;
 perform 1 from public.households where id=actor.household_id for update;
 if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
 fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
 select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation=p_operation and key=p_key;
 if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
 if p_operation='reverse_duplicate_merge' then
  approved:=private.plan_duplicate_reversal(actor.household_id,p_id,p_version);
  if approved is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001';end if;
 else
  c:=private.plan_duplicate_pair(actor.household_id,p_payload);
  if c.version<>p_version then raise exception 'Candidatura alterada' using errcode='40001';end if;
  if p_operation='merge_duplicate_transactions' then
   approved:=private.plan_duplicate_merge(actor.household_id,p_payload);
   if approved is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001';end if;
  else
   if c.state='DISTINCT' then raise exception 'Decisão já registrada' using errcode='40001';end if;
   if p_payload ? 'canonicalId' then raise exception 'Campo não contratado' using errcode='22023';end if;
   approved:=jsonb_build_object('candidateId',c.id,'version',c.version,'first',private.duplicate_side(actor.household_id,c.first_transaction_id),'second',private.duplicate_side(actor.household_id,c.second_transaction_id),'state','DISTINCT');
  end if;
 end if;
 if approved->'blocked' is not null and approved->'blocked'<>'null' then
  if approved->'blocked'->>'code'='PERIOD_CLOSED' then raise exception 'Competência fechada' using errcode='P0002';end if;
  raise exception 'Separação ou associação incompatível' using errcode='22023';end if;
 if p_operation='merge_duplicate_transactions' then
  created:=gen_random_uuid();
  insert into private.transaction_duplicate_merges(id,household_id,candidate_id,canonical_id,shadow_id,approved_preview,canonical_basis,shadow_basis,created_by,reason)
   values(created,actor.household_id,c.id,(approved->>'canonicalId')::uuid,(approved->>'shadowId')::uuid,approved,
   private.transfer_basis(actor.household_id,(approved->>'canonicalId')::uuid),private.transfer_basis(actor.household_id,(approved->>'shadowId')::uuid),actor.id,btrim(p_reason));
  update private.duplicate_candidates set state=case when state='DISTINCT' then state else 'MERGED' end,merge_id=created,version=version+1,decided_by=case when state='DISTINCT' then decided_by else actor.id end,decided_at=case when state='DISTINCT' then decided_at else clock_timestamp() end,decision_reason=case when state='DISTINCT' then decision_reason else btrim(p_reason) end where id=c.id;
  update private.bank_transactions set version=version+1,updated_at=clock_timestamp() where household_id=actor.household_id and id in((approved->>'canonicalId')::uuid,(approved->>'shadowId')::uuid);
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'transaction.merge',created,jsonb_build_object('before',null,'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',1,'correlationId',correlation);
 elsif p_operation='mark_duplicate_distinct' then
  update private.duplicate_candidates set state='DISTINCT',version=version+1,decided_by=actor.id,decided_at=clock_timestamp(),decision_reason=btrim(p_reason) where id=c.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'transaction.duplicate_distinct',c.id,jsonb_build_object('before',jsonb_build_object('state',c.state,'version',c.version),'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',c.id),'version',c.version+1,'correlationId',correlation);
 else
  select * into m from private.transaction_duplicate_merges where id=p_id and household_id=actor.household_id;
  update private.transaction_duplicate_merges set state='REVERSED',version=version+1,reversed_by=actor.id,reversed_at=clock_timestamp(),reversal_reason=btrim(p_reason) where id=m.id;
  update private.duplicate_candidates set state=case when state='MERGED' then 'OPEN' else state end,merge_id=null,version=version+1,decided_by=case when state='DISTINCT' then decided_by end,decided_at=case when state='DISTINCT' then decided_at end,decision_reason=case when state='DISTINCT' then decision_reason end where id=m.candidate_id and merge_id=m.id;
  update private.bank_transactions set version=version+1,updated_at=clock_timestamp() where household_id=actor.household_id and id in(m.canonical_id,m.shadow_id);
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'transaction.merge_reverse',m.id,jsonb_build_object('before',m.approved_preview,'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',m.id),'version',m.version+1,'correlationId',correlation);
 end if;
 insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,p_operation,p_key,fingerprint,result);
 return result;
exception when insufficient_privilege or invalid_authorization_specification or foreign_key_violation or serialization_failure or no_data_found or assert_failure or data_exception or check_violation or not_null_violation or unique_violation then
 failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate='28000' then 'MFA_REQUIRED' when sqlstate in('40001','23505') then 'VERSION_CONFLICT' when sqlstate='P0002' then 'PERIOD_CLOSED' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
 return private.sync_error(failure,'A decisão ou suas dependências mudaram. Revise novamente antes de confirmar.');
end;$$;
create function public.merge_duplicate_transactions(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb language sql security definer set search_path='' as $$
 select private.execute_duplicate_command('merge_duplicate_transactions',p_payload,p_preview,p_version,p_key,p_reason);$$;
create function public.mark_duplicate_distinct(p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb language sql security definer set search_path='' as $$
 select private.execute_duplicate_command('mark_duplicate_distinct',p_payload,null,p_version,p_key,p_reason);$$;
create function public.reverse_duplicate_merge(p_id uuid,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb language sql security definer set search_path='' as $$
 select private.execute_duplicate_command('reverse_duplicate_merge',null,p_preview,p_version,p_key,p_reason,p_id);$$;
create or replace function private.transfer_leg(p_household uuid,p_transaction uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select jsonb_build_object('id',r.id,'version',r.version,'description',r.description,'date',r.civil_date,'cents',r.cents,
  'accountId',r.account_id,'accountName',r.account_name,'accountType',r.account_type,'ownership',r.ownership,'ownerId',r.owner_id,'direction',r.direction,'status',r.status,'source',r.source,
  'economicType',r.economic_type,'reviewState',r.review_state,'needsReview',r.transfer_needs_review,
  'importUndoneAt',r.import_undone_at,'hasObligation',r.has_obligation,'hasPayment',r.has_payment,'periodClosed',r.period_closed,'activeTransferId',r.active_transfer_id)
  from public.transfer_transactions_history_read r where r.household_id=p_household and r.id=p_transaction;$$;

create or replace function private.plan_transfer_link(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare proposed private.transfer_links;previous private.transfer_links;selection jsonb;leg jsonb;outgoing jsonb;incoming jsonb;field text;side text;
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
      if leg->>'periodClosed'='true' then raise exception 'Competência fechada' using errcode='P0002';end if;
      if leg->>'cents' is null or leg->>'cents'!~'^[1-9][0-9]{0,14}$' or leg->>'hasObligation'='true' or leg->>'hasPayment'='true' or leg->>'needsReview'='true'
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
  elsif proposed.from_member_id is not null or proposed.to_member_id is not null then raise exception 'Este propósito não atribui integrantes' using errcode='22023';end if;
  proposed.cents:=coalesce((outgoing->>'cents')::bigint,(incoming->>'cents')::bigint);
  proposed.state:=case when outgoing is not null and incoming is not null then 'LINKED' else 'PENDING_COUNTERPART' end;
  return private.transfer_preview(proposed);
end;
$$;

create or replace function private.plan_transaction_classification(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare item jsonb;movement private.bank_transactions;account private.accounts;obligation private.obligations;approved jsonb;comp jsonb;components jsonb;
  records jsonb:='[]';category uuid;operator_id uuid;component_category uuid;link_count integer;linked_id uuid;linked_version integer;purchase jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'records') is distinct from 'array'
    or coalesce(p_payload->>'economicType','') not in('INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE')
    or jsonb_typeof(p_payload->'categoryId') is null or jsonb_typeof(p_payload->'categoryId') not in('string','null')
    or jsonb_typeof(p_payload->'operatorId') is null or jsonb_typeof(p_payload->'operatorId') not in('string','null') then
    raise exception 'Classificação inválida' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'records') not between 1 and 50 or
    (select count(distinct value->>'id') from jsonb_array_elements(p_payload->'records'))<>jsonb_array_length(p_payload->'records') then
    raise exception 'Selecione de um a cinquenta movimentos distintos' using errcode='22023';end if;
  category:=(p_payload->>'categoryId')::uuid;operator_id:=(p_payload->>'operatorId')::uuid;
  if category is not null then
    if not exists(select 1 from private.categories where household_id=p_household and id=category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
    if exists(select 1 from private.categories where id=category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
  end if;
  if operator_id is not null and not exists(select 1 from public.household_members where household_id=p_household and id=operator_id and active) then
    raise exception 'Responsável indisponível' using errcode='42501';end if;
  for item in select value from jsonb_array_elements(p_payload->'records') loop
    if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'id') is distinct from 'string'
      or jsonb_typeof(item->'version') is distinct from 'number' or coalesce(item->>'version','')!~'^[1-9][0-9]{0,9}$'
      or jsonb_typeof(item->'purchase') is null or jsonb_typeof(item->'purchase') not in('object','null')
      or jsonb_typeof(item->'obligationId') is null or jsonb_typeof(item->'obligationId') not in('string','null')
      or jsonb_typeof(item->'obligationVersion') is null or jsonb_typeof(item->'obligationVersion') not in('number','null') then
      raise exception 'Seleção inválida' using errcode='22023';end if;
    select * into movement from private.bank_transactions where household_id=p_household and id=(item->>'id')::uuid;
    if not found or movement.import_undone_at is not null then raise exception 'Movimento indisponível' using errcode='42501';end if;
    if private.effective_transaction_id(p_household,movement.id)<>movement.id then raise exception 'Classifique a identidade canônica' using errcode='22023';end if;
    if movement.version<>(item->>'version')::integer then raise exception 'Movimento alterado' using errcode='40001';end if;
    if exists(select 1 from private.transfer_links l where l.household_id=p_household and l.state<>'REVERSED' and (l.outgoing_transaction_id=movement.id or l.incoming_transaction_id=movement.id) and l.kind is distinct from p_payload->>'economicType') then
      raise exception 'Reverta a transferência antes de alterar seu propósito' using errcode='22023';end if;
    if movement.cents is null or movement.cents<=0 then raise exception 'Valor BRL precisa de confirmação' using errcode='22023';end if;
    if exists(select 1 from public.period_closures where household_id=p_household and period=movement.period and reopened_at is null) then
      raise exception 'Competência de caixa fechada' using errcode='P0002';end if;
    select * into account from private.accounts where id=movement.account_id;
    if (account.type='CREDIT_CARD' and p_payload->>'economicType' in('INCOME','LOAN_RECEIPT','LOAN_REPAYMENT','COUPLE_SETTLEMENT'))
      or (p_payload->>'economicType' in('INCOME','LOAN_RECEIPT','REFUND') and movement.direction<>'IN')
      or (p_payload->>'economicType' in('EXPENSE','FEE','LOAN_REPAYMENT') and movement.direction<>'OUT')
      or (p_payload->>'economicType'='CARD_PAYMENT' and movement.direction<>case when account.type='CREDIT_CARD' then 'IN' else 'OUT' end) then
      raise exception 'Tipo econômico incompatível com conta e direção' using errcode='22023';end if;
    approved:=null;linked_id:=null;linked_version:=null;
    select count(*) into link_count from private.active_transaction_obligation_links where transaction_id=movement.id;
    if link_count>0 then
      if item->>'purchase' is not null or item->>'obligationId' is not null or item->>'obligationVersion' is not null
        or p_payload->>'economicType' not in('EXPENSE','FEE')
        or (movement.economic_type<>'UNCLASSIFIED' and movement.economic_type is distinct from p_payload->>'economicType')
        or (movement.category_id is not null and movement.category_id is distinct from category) then
        raise exception 'Preserve a base financeira aprovada' using errcode='22023';end if;
      if exists(select 1 from private.active_transaction_obligation_links l join private.obligations o on o.id=l.obligation_id
        join public.period_closures c on c.household_id=o.household_id and c.period=o.period and c.reopened_at is null where l.transaction_id=movement.id) then
        raise exception 'Competência vinculada fechada' using errcode='P0002';end if;
      if link_count=1 then
        select o.* into obligation from private.active_transaction_obligation_links l join private.obligations o on o.id=l.obligation_id where l.transaction_id=movement.id;
        approved:=obligation.snapshot;linked_id:=obligation.id;linked_version:=obligation.version;
      end if;
    elsif p_payload->>'economicType' in('EXPENSE','FEE') then
      if exists(select 1 from private.payments where transaction_id=movement.id and status<>'REVERSED') then
        raise exception 'Pagamento existente deve ser preservado' using errcode='22023';end if;
      if item->>'obligationId' is not null then
        if item->>'purchase' is not null or jsonb_typeof(item->'obligationVersion') is distinct from 'number'
          or coalesce(item->>'obligationVersion','')!~'^[1-9][0-9]{0,9}$' then raise exception 'Vínculo inválido' using errcode='22023';end if;
        select * into obligation from private.obligations o where household_id=p_household and id=(item->>'obligationId')::uuid and not exists(select 1 from private.classification_rule_applications a where a.generated_obligation_id=o.id and a.state='UNDONE');
        if not found then raise exception 'Obrigação indisponível' using errcode='42501';end if;
        if obligation.version<>(item->>'obligationVersion')::integer then raise exception 'Obrigação alterada' using errcode='40001';end if;
        if exists(select 1 from public.period_closures where household_id=p_household and period=obligation.period and reopened_at is null) then
          raise exception 'Competência vinculada fechada' using errcode='P0002';end if;
        if movement.cents>obligation.total_cents then raise exception 'Vínculo excede obrigação' using errcode='22023';end if;
        approved:=obligation.snapshot;linked_id:=obligation.id;linked_version:=obligation.version;
      else
        if item->>'purchase' is null or item->>'obligationVersion' is not null then raise exception 'Informe componentes ou obrigação existente' using errcode='22023';end if;
        purchase:=item->'purchase';approved:=private.approve_purchase(p_household,purchase);
        if (approved->>'total')::bigint<>movement.cents then raise exception 'Componentes devem somar movimento' using errcode='22023';end if;
        if exists(select 1 from public.period_closures where household_id=p_household and period=(approved->>'period')::date and reopened_at is null) then
          raise exception 'Competência de consumo fechada' using errcode='P0002';end if;
        components:='[]';
        for comp in select value from jsonb_array_elements(purchase->'components') with ordinality c(value,position) order by position loop
          if comp ? 'categoryId' and jsonb_typeof(comp->'categoryId') not in('string','null') then raise exception 'Categoria inválida' using errcode='22023';end if;
          component_category:=coalesce((comp->>'categoryId')::uuid,category);
          if component_category is not null then
            if not exists(select 1 from private.categories where household_id=p_household and id=component_category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
            if exists(select 1 from private.categories where id=component_category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
          end if;
          components:=components||jsonb_build_array((approved->'components'->jsonb_array_length(components))||jsonb_build_object('categoryId',component_category));
        end loop;
        approved:=jsonb_set(approved,'{components}',components);
      end if;
    elsif item->>'purchase' is not null or item->>'obligationId' is not null or item->>'obligationVersion' is not null then
      raise exception 'Movimento não representa novo consumo' using errcode='22023';
    end if;
    records:=records||jsonb_build_array(jsonb_build_object('id',movement.id,'version',movement.version,'description',movement.original_description,'cents',movement.cents::text,
      'direction',movement.direction,'source',movement.source,'status',movement.status,
      'before',jsonb_build_object('economicType',movement.economic_type,'categoryId',movement.category_id,'operatorId',movement.operational_member_id,'reviewState',movement.review_state),
      'after',jsonb_build_object('economicType',p_payload->>'economicType','categoryId',category,'operatorId',operator_id,'reviewState','CONFIRMED'),
      'purchase',approved,'obligationId',linked_id,'obligationVersion',linked_version));
  end loop;
  return jsonb_build_object('records',records,'count',jsonb_array_length(records));
end;
$$;

create or replace function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare application private.classification_rule_applications;movement private.bank_transactions;obligation private.obligations;
begin
  select * into application from private.classification_rule_applications where household_id=p_household and id=p_id;
  if not found then raise exception 'Aplicação indisponível' using errcode='42501';end if;
  if application.state<>'APPLIED' then raise exception 'Aplicação já mudou' using errcode='40001';end if;
  if private.effective_transaction_id(p_household,application.transaction_id)<>application.transaction_id then raise exception 'Desfaça a associação antes da regra' using errcode='22023';end if;
  if private.active_transfer_id(p_household,application.transaction_id) is not null then raise exception 'Reverta a transferência antes de desfazer a regra' using errcode='22023';end if;
  select * into movement from private.bank_transactions where household_id=p_household and id=application.transaction_id;
  if private.classification_metadata(movement) is distinct from application.after_data or private.classification_basis(movement) is distinct from application.basis
    or private.classification_origin_pending(movement) then raise exception 'A origem foi editada ou exige revisão' using errcode='40001';end if;
  if exists(select 1 from public.period_closures where household_id=p_household and period=movement.period and reopened_at is null) then raise exception 'Caixa fechado' using errcode='P0002';end if;
  if exists(select 1 from private.payments where household_id=p_household and transaction_id=movement.id and status<>'REVERSED') then raise exception 'Pagamento ativo' using errcode='22023';end if;
  if application.generated_obligation_id is not null then
    if exists(select 1 from private.transaction_duplicate_merges m where m.household_id=p_household and m.state='ACTIVE' and movement.id in(m.canonical_id,m.shadow_id))
      or exists(select 1 from private.transaction_obligation_links l where l.household_id=p_household and l.obligation_id=application.generated_obligation_id and l.transaction_id<>movement.id) then
      raise exception 'Desfaça a associação e revise as dependências físicas antes de cancelar a obrigação' using errcode='22023';end if;
    select * into obligation from private.obligations where household_id=p_household and id=application.generated_obligation_id;
    if obligation.version<>1 or obligation.snapshot is distinct from application.purchase
      or exists(select 1 from private.active_transaction_obligation_links where obligation_id=obligation.id and transaction_id<>movement.id)
      or exists(select 1 from private.payment_allocations a join private.payments p on p.id=a.payment_id and p.version=a.payment_version where a.household_id=p_household and a.obligation_id=obligation.id and p.status<>'REVERSED') then
      raise exception 'Base já utilizada ou editada' using errcode='22023';end if;
    if exists(select 1 from public.period_closures where household_id=p_household and period=obligation.period and reopened_at is null) then raise exception 'Consumo fechado' using errcode='P0002';end if;
  end if;
  return jsonb_build_object('id',application.id,'version',application.version,'transactionId',movement.id,'transactionVersion',movement.version,
    'description',movement.original_description,'cents',movement.cents::text,'before',private.classification_metadata(movement),'after',application.before_data,
    'generatedObligationId',application.generated_obligation_id,'purchase',application.purchase);
end;
$$;

create or replace function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare b private.import_batches;ids uuid[];versions integer[];blocked jsonb;
begin
  select * into b from private.import_batches where id=p_batch and household_id=p_household;
  if not found then raise exception 'Lote indisponível' using errcode='42501';end if;
  select coalesce(array_agg(t.id order by t.id),'{}'),coalesce(array_agg(t.version order by t.id),'{}') into ids,versions from private.bank_transactions t
    where t.household_id=p_household and t.import_batch_id=b.id and t.import_undone_at is null;
  if exists(select 1 from private.bank_transactions t join public.period_closures c on c.household_id=t.household_id and c.period=t.period and c.reopened_at is null where t.household_id=p_household and t.id=any(ids)) then
    blocked:=jsonb_build_object('code','PERIOD_CLOSED','reason','Reabra a competência antes de desfazer a importação.');
  elsif exists(select 1 from private.transaction_duplicate_merges m where m.household_id=p_household and m.state='ACTIVE' and (m.canonical_id=any(ids) or m.shadow_id=any(ids)))
    or exists(select 1 from private.transfer_links l where l.household_id=p_household and l.state<>'REVERSED' and (l.outgoing_transaction_id=any(ids) or l.incoming_transaction_id=any(ids)))
    or exists(select 1 from private.active_transaction_obligation_links where household_id=p_household and transaction_id=any(ids))
    or exists(select 1 from private.payments where household_id=p_household and transaction_id=any(ids) and status<>'REVERSED')
    or exists(select 1 from private.import_rows r join private.import_batches other on other.household_id=r.household_id and other.id=r.batch_id where r.household_id=p_household and r.transaction_id=any(ids) and other.id<>b.id and other.state<>'UNDONE') then
    blocked:=jsonb_build_object('code','VALIDATION_ERROR','reason','Desfaça primeiro os vínculos, pagamentos e outros lotes que usam esta origem.');end if;
  return jsonb_build_object('approval',jsonb_build_object('batchId',b.id,'version',b.version,'transactionIds',to_jsonb(ids),'transactionVersions',to_jsonb(versions)),'rows',cardinality(ids),'blocked',blocked);
end;
$$;

create or replace function private.guard_undone_file_link() returns trigger language plpgsql security definer set search_path='' as $$
declare undone timestamptz;
begin
  if private.effective_transaction_id(new.household_id,new.transaction_id)<>new.transaction_id then raise exception 'Alias ativo não admite consumo' using errcode='23514';end if;
  if private.active_transfer_id(new.household_id,new.transaction_id) is not null then raise exception 'Transferência ativa não pode vincular consumo' using errcode='23514';end if;
  select import_undone_at into undone from private.bank_transactions where household_id=new.household_id and id=new.transaction_id for update;
  if undone is not null then raise exception 'Origem desfeita não admite novo vínculo' using errcode='23514';end if;
  return new;
end;
$$;

create or replace function private.plan_payment(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare movement private.bank_transactions;account private.accounts;payment private.payments;people uuid[];posting date;confirmed boolean;paid_a bigint;paid_b bigint;
  link record;used_a bigint;used_b bigint;pending_cents bigint;reserved bigint[];financed bigint[];total_a bigint:=0;total_b bigint:=0;total numeric:=0;number integer:=0;credit bigint[];allocations jsonb:='[]';
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'transactionId') is distinct from 'string'
    or jsonb_typeof(p_payload->'date') is distinct from 'string' or p_payload->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'confirmed') is distinct from 'boolean' or jsonb_typeof(p_payload->'contributions') is distinct from 'array' then raise exception 'Pagamento inválido' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'contributions')<>2 then raise exception 'Informe duas contribuições' using errcode='22023';end if;
  for number in 0..1 loop
    if jsonb_typeof(p_payload->'contributions'->number) is distinct from 'string' or p_payload->'contributions'->>number !~ '^(0|[1-9][0-9]{0,14})$' then raise exception 'Contribuição inválida' using errcode='22023';end if;
  end loop;
  number:=0;posting:=(p_payload->>'date')::date;confirmed:=(p_payload->>'confirmed')::boolean;
  if posting not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023';end if;
  if exists(select 1 from public.period_closures c where c.household_id=p_household and c.period=make_date(extract(year from posting)::int,extract(month from posting)::int,1) and c.reopened_at is null) then raise exception 'Competência fechada' using errcode='P0002';end if;
  select * into movement from private.bank_transactions t where t.household_id=p_household and t.id=(p_payload->>'transactionId')::uuid;
  if not found or movement.import_undone_at is not null then raise exception 'Movimento indisponível' using errcode='42501';end if;
  if private.effective_transaction_id(p_household,movement.id)<>movement.id then raise exception 'Alias ativo não admite pagamento' using errcode='22023';end if;
  select * into account from private.accounts a where a.household_id=p_household and a.id=movement.account_id;
  if account.type not in('BANK','CASH') or movement.direction<>'OUT' or movement.economic_type not in('EXPENSE','FEE') or movement.source<>'MANUAL' then
    raise exception 'A origem não comprova pagamento elegível' using errcode='22023';end if;
  if confirmed and account.type<>'CASH' then raise exception 'Banco informado permanece provisório até evidência bancária' using errcode='22023';end if;
  select * into payment from private.payments p where p.household_id=p_household and p.transaction_id=movement.id;
  if payment.status='CONFIRMED' then raise exception 'Reverta antes de reaplicar' using errcode='22023';end if;
  select array_agg(m.id order by m.member_order) into people from public.household_members m where m.household_id=p_household and m.active;
  if cardinality(people) is distinct from 2 then raise exception 'Integrantes indisponíveis' using errcode='22023';end if;
  if payment.id is not null and (payment.member_a<>people[1] or payment.member_b<>people[2]) then raise exception 'Integrantes alterados' using errcode='22023';end if;
  paid_a:=(p_payload->'contributions'->>0)::bigint;paid_b:=(p_payload->'contributions'->>1)::bigint;
  if paid_a+paid_b<>movement.cents then raise exception 'Contribuições precisam fechar o movimento' using errcode='22023';end if;
  for link in select l.obligation_id,l.cents,o.total_cents,o.snapshot,c.kind,c.description from private.active_transaction_obligation_links l
    join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    where l.household_id=p_household and l.transaction_id=movement.id order by l.obligation_id loop
    number:=number+1;
    -- shortcut: até 100 alocações por movimento; ampliar somente com um fluxo de conciliação em lote.
    if number>100 or link.kind<>'ONE_OFF' or link.snapshot->'members' is distinct from to_jsonb(people) then raise exception 'Base de responsabilidade indisponível' using errcode='22023';end if;
    select coalesce(sum(a.financed_a_cents) filter(where p.status='CONFIRMED'),0)::bigint,
      coalesce(sum(a.financed_b_cents) filter(where p.status='CONFIRMED'),0)::bigint,
      coalesce(sum(a.cents) filter(where p.status='PROVISIONAL'),0)::bigint into used_a,used_b,pending_cents
      from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      where a.household_id=p_household and a.obligation_id=link.obligation_id and p.status in('CONFIRMED','PROVISIONAL') and p.id is distinct from payment.id;
    if link.cents>link.total_cents-used_a-used_b-pending_cents then raise exception 'Alocação excede o saldo do conjunto ativo' using errcode='P0003';end if;
    if not confirmed and pending_cents>0 then
      reserved:=private.funded_responsibility(pending_cents,(link.snapshot->'shares'->>0)::bigint,(link.snapshot->'shares'->>1)::bigint,used_a,used_b);
      used_a:=used_a+reserved[1];used_b:=used_b+reserved[2];
    end if;
    financed:=private.funded_responsibility(link.cents,(link.snapshot->'shares'->>0)::bigint,(link.snapshot->'shares'->>1)::bigint,used_a,used_b);
    total:=total+link.cents;total_a:=total_a+financed[1];total_b:=total_b+financed[2];
    allocations:=allocations||jsonb_build_array(jsonb_build_object('obligationId',link.obligation_id,'description',link.description,'cents',link.cents::text,
      'approved',link.snapshot->'shares','fundedBefore',jsonb_build_array(used_a::text,used_b::text),'financed',jsonb_build_array(financed[1]::text,financed[2]::text),'basis','CASH_PURCHASE'));
  end loop;
  if total<>movement.cents or number=0 then raise exception 'Vincule todo o valor a obrigações existentes antes de confirmar' using errcode='22023';end if;
  credit:=private.contribution_credits(paid_a,paid_b,total_a,total_b);
  return jsonb_build_object('transactionId',movement.id,'transactionVersion',movement.version,'paymentId',payment.id,'paymentVersion',coalesce(payment.version,0),
    'paidOn',movement.civil_date,'date',posting,'amount',movement.cents::text,'accountType',account.type,'members',to_jsonb(people),'contributions',jsonb_build_array(paid_a::text,paid_b::text),
    'confirmed',confirmed,'allocations',allocations,'credits',jsonb_build_array(credit[1]::text,credit[2]::text));
end;
$$;

create or replace function private.classification_rule_payload(p_household uuid,p_rule private.classification_rules,p_records jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare item jsonb;movement private.bank_transactions;records jsonb:='[]';purchase jsonb;candidates jsonb;description text;basis jsonb;
begin
  if p_records is null or jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records) not between 1 and 50 then raise exception 'Seleção inválida' using errcode='22023';end if;
  for item in select value from jsonb_array_elements(p_records) loop
    if jsonb_typeof(item->'id') is distinct from 'string' or jsonb_typeof(item->'version') is distinct from 'number' then raise exception 'Seleção inválida' using errcode='22023';end if;
    select * into movement from private.bank_transactions where household_id=p_household and id=(item->>'id')::uuid;
    if not found then raise exception 'Movimento indisponível' using errcode='42501';end if;
    if private.effective_transaction_id(p_household,movement.id)<>movement.id then raise exception 'Alias ativo não admite regra financeira' using errcode='22023';end if;
    if movement.version is distinct from (item->>'version')::integer then raise exception 'Movimento alterado' using errcode='40001';end if;
    if movement.review_state<>'UNREVIEWED' or movement.economic_type<>'UNCLASSIFIED' or private.classification_origin_pending(movement)
      or exists(select 1 from private.active_transaction_obligation_links where transaction_id=movement.id) then raise exception 'Revise a origem manualmente' using errcode='22023';end if;
    candidates:=private.classification_rule_candidates(p_household,movement);
    if jsonb_array_length(candidates)<>1 or candidates->0->>'id' is distinct from p_rule.id::text then raise exception 'Escolha a regra após revisar prioridades e empates' using errcode='22023';end if;
    purchase:=null;
    if p_rule.classification->>'economicType' in('EXPENSE','FEE') then
      if p_rule.classification->'policy' is null or p_rule.classification->'policy'='null'::jsonb then raise exception 'Defina a responsabilidade' using errcode='22023';end if;
      if p_rule.classification->'policy'->>'mode'='INCOME_RATIO' then
        basis:=private.income_basis(p_household,movement.period,false);
        if basis->>'status' is distinct from 'confirmed' then raise exception 'Renda confirmada ausente' using errcode='P0010';end if;
      end if;
      description:=left(p_rule.name||': '||movement.original_description,200);
      purchase:=jsonb_build_object('description',description,'period',movement.period,'dueDate',movement.civil_date,'total',movement.cents::text,
        'components',jsonb_build_array(jsonb_build_object('description',description,'kind','BASE','cents',movement.cents::text,'policy',p_rule.classification->'policy')));
    end if;
    records:=records||jsonb_build_array(jsonb_build_object('id',movement.id,'version',movement.version,'purchase',purchase,'obligationId',null,'obligationVersion',null));
  end loop;
  return jsonb_build_object('records',records,'economicType',p_rule.classification->>'economicType','categoryId',p_rule.classification->'categoryId','operatorId',p_rule.classification->'operatorId');
end;
$$;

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

create or replace function private.validate_classification_rule(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare criteria jsonb;classification jsonb;description text;category uuid;operator_id uuid;counterparty uuid;account uuid;mode text;policy jsonb;field text;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'name') is distinct from 'string'
    or private.rule_text_length(btrim(p_payload->>'name')) not between 1 and 100
    or private.normalized_rule_description(p_payload->>'name')='' or private.rule_control_text(p_payload->>'name')
    or jsonb_typeof(p_payload->'priority') is distinct from 'number' or coalesce(p_payload->>'priority','')!~'^(0|[1-9][0-9]{0,6})$'
    or (p_payload->>'priority')::integer>1000000 or jsonb_typeof(p_payload->'criteria') is distinct from 'object'
    or jsonb_typeof(p_payload->'classification') is distinct from 'object' or jsonb_typeof(p_payload->'dateBasisConfirmed') is distinct from 'boolean' then
    raise exception 'Regra inválida' using errcode='22023';end if;
  mode:=coalesce(p_payload->>'mode','SUGGESTION');criteria:=p_payload->'criteria';classification:=p_payload->'classification';
  if p_payload-array['name','priority','mode','dateBasisConfirmed','criteria','classification']<>'{}'::jsonb
    or criteria-array['description','accountId','counterpartyTransactionId','minCents','maxCents']<>'{}'::jsonb
    or classification-array['economicType','categoryId','operatorId','policy']<>'{}'::jsonb then raise exception 'Campo não contratado' using errcode='22023';end if;
  if mode not in('SUGGESTION','AUTO') then raise exception 'Modo inválido' using errcode='22023';end if;
  foreach field in array array['description','accountId','counterpartyTransactionId','minCents','maxCents'] loop
    if jsonb_typeof(criteria->field) is null or jsonb_typeof(criteria->field) not in('string','null') then raise exception 'Critério inválido' using errcode='22023';end if;
  end loop;
  description:=private.normalized_rule_description(criteria->>'description');
  if description is not null and (private.rule_text_length(description) not between 1 and 200 or private.rule_control_text(criteria->>'description')) then raise exception 'Descrição inválida' using errcode='22023';end if;
  if (criteria->>'minCents' is not null and criteria->>'minCents'!~'^(0|[1-9][0-9]{0,14})$')
    or (criteria->>'maxCents' is not null and criteria->>'maxCents'!~'^(0|[1-9][0-9]{0,14})$')
    or (criteria->>'minCents')::bigint>(criteria->>'maxCents')::bigint then raise exception 'Faixa inválida' using errcode='22023';end if;
  if description is null and criteria->>'accountId' is null and criteria->>'counterpartyTransactionId' is null and criteria->>'minCents' is null and criteria->>'maxCents' is null then
    raise exception 'Informe pelo menos um critério' using errcode='22023';end if;
  account:=(criteria->>'accountId')::uuid;counterparty:=(criteria->>'counterpartyTransactionId')::uuid;
  if account is not null and not exists(select 1 from private.accounts where household_id=p_household and id=account) then raise exception 'Conta indisponível' using errcode='42501';end if;
  if counterparty is not null and private.effective_counterparty(p_household,counterparty) is null then
    raise exception 'Contraparte não identificada' using errcode='22023';end if;
  if coalesce(classification->>'economicType','') not in('INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE') then
    raise exception 'Ação inválida' using errcode='22023';end if;
  foreach field in array array['categoryId','operatorId'] loop
    if jsonb_typeof(classification->field) is null or jsonb_typeof(classification->field) not in('string','null') then raise exception 'Atribuição inválida' using errcode='22023';end if;
  end loop;
  if jsonb_typeof(classification->'policy') is null or jsonb_typeof(classification->'policy') not in('object','null') then raise exception 'Política inválida' using errcode='22023';end if;
  category:=(classification->>'categoryId')::uuid;operator_id:=(classification->>'operatorId')::uuid;policy:=classification->'policy';
  if jsonb_typeof(policy)='object' and policy-(case policy->>'mode' when 'CUSTOM_PERCENT' then array['mode','points'] when 'CUSTOM_AMOUNT' then array['mode','amounts'] else array['mode'] end)<>'{}'::jsonb then
    raise exception 'Campo de política não contratado' using errcode='22023';end if;
  if category is not null then
    if not exists(select 1 from private.categories where household_id=p_household and id=category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
    if exists(select 1 from private.categories where id=category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
  end if;
  if operator_id is not null and not exists(select 1 from public.household_members where household_id=p_household and id=operator_id and active) then raise exception 'Integrante indisponível' using errcode='42501';end if;
  if classification->>'economicType' in('EXPENSE','FEE') then
    if policy='null'::jsonb then raise exception 'Consumo exige política explícita' using errcode='22023';end if;
    if policy is distinct from 'null'::jsonb and coalesce(policy->>'mode','') not in('PERSONAL_A','PERSONAL_B','HALF','INCOME_RATIO','CUSTOM_PERCENT','CUSTOM_AMOUNT') then raise exception 'Política inválida' using errcode='22023';end if;
    if mode='AUTO' and (policy='null'::jsonb or (p_payload->>'dateBasisConfirmed')::boolean is not true) then raise exception 'AUTO exige política e datas confirmadas' using errcode='22023';end if;
    if policy->>'mode'='CUSTOM_PERCENT' and (jsonb_typeof(policy->'points') is distinct from 'array' or jsonb_array_length(policy->'points')<>2
      or jsonb_typeof(policy->'points'->0) is distinct from 'string' or jsonb_typeof(policy->'points'->1) is distinct from 'string'
      or coalesce(policy->'points'->>0,'')!~'^(0|[1-9][0-9]{0,3}|10000)$' or coalesce(policy->'points'->>1,'')!~'^(0|[1-9][0-9]{0,3}|10000)$'
      or (policy->'points'->>0)::integer+(policy->'points'->>1)::integer<>10000) then raise exception 'Percentuais inválidos' using errcode='22023';end if;
    if policy->>'mode'='CUSTOM_AMOUNT' and (jsonb_typeof(policy->'amounts') is distinct from 'array' or jsonb_array_length(policy->'amounts')<>2
      or jsonb_typeof(policy->'amounts'->0) is distinct from 'string' or jsonb_typeof(policy->'amounts'->1) is distinct from 'string'
      or coalesce(policy->'amounts'->>0,'')!~'^(0|[1-9][0-9]{0,14})$' or coalesce(policy->'amounts'->>1,'')!~'^(0|[1-9][0-9]{0,14})$'
      or (policy->'amounts'->>0)::bigint+(policy->'amounts'->>1)::bigint not between 1 and 999999999999999) then raise exception 'Valores inválidos' using errcode='22023';end if;
  elsif policy is distinct from 'null'::jsonb then raise exception 'Somente consumo recebe rateio' using errcode='22023';end if;
  return jsonb_build_object('name',btrim(p_payload->>'name'),'priority',(p_payload->>'priority')::integer,'mode',mode,
    'dateBasisConfirmed',(p_payload->>'dateBasisConfirmed')::boolean,'criteria',jsonb_set(criteria,'{description}',coalesce(to_jsonb(description),'null'::jsonb)),'classification',classification);
end;
$$;

create or replace function public.save_classification_rule(p_payload jsonb,p_version integer,p_key uuid,p_reason text,p_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;rule private.classification_rules;saved private.operation_keys;approved jsonb;fingerprint text;result jsonb;created uuid:=coalesce(p_id,gen_random_uuid());correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='save_classification_rule' and key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
  if p_id is null then if p_version<>0 then raise exception 'Versão inválida' using errcode='40001';end if;
  else select * into rule from private.classification_rules where household_id=actor.household_id and id=p_id;
    if not found then raise exception 'Regra indisponível' using errcode='42501';end if;
    if rule.version<>p_version then raise exception 'Regra alterada' using errcode='40001';end if;end if;
  approved:=private.validate_classification_rule(actor.household_id,p_payload);
  if p_id is null then
    insert into private.classification_rules(id,household_id,name,priority,mode,criteria,classification,counterparty_key,date_basis_confirmed,created_by)
      values(created,actor.household_id,approved->>'name',(approved->>'priority')::integer,approved->>'mode',approved->'criteria',approved->'classification',
        private.effective_counterparty(actor.household_id,(approved->'criteria'->>'counterpartyTransactionId')::uuid),(approved->>'dateBasisConfirmed')::boolean,actor.id);
  else update private.classification_rules set name=approved->>'name',priority=(approved->>'priority')::integer,mode=approved->>'mode',criteria=approved->'criteria',classification=approved->'classification',
    counterparty_key=private.effective_counterparty(actor.household_id,(approved->'criteria'->>'counterpartyTransactionId')::uuid),
    date_basis_confirmed=(approved->>'dateBasisConfirmed')::boolean,created_by=actor.id,auto_since=now(),version=version+1,updated_at=now() where id=p_id;end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'classification_rule.save',created,jsonb_build_object('before',case when p_id is null then null else to_jsonb(rule)-'counterparty_key' end,'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',coalesce(rule.version,0)+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'save_classification_rule',p_key,fingerprint,result);return result;
exception when insufficient_privilege or foreign_key_violation or serialization_failure or assert_failure or data_exception or check_violation or not_null_violation then
  failure:=case when sqlstate in('42501','23503') then 'FORBIDDEN' when sqlstate='40001' then 'VERSION_CONFLICT' when sqlstate='P0004' then 'IDEMPOTENCY_CONFLICT' else 'VALIDATION_ERROR' end;
  return jsonb_build_object('ok',false,'code',failure,'message','Revise a regra e atualize os dados antes de confirmar.','correlationId',correlation);
end;
$$;

create or replace function private.classification_rule_candidates(p_household uuid,p_movement private.bank_transactions) returns jsonb
language sql stable security invoker set search_path='' as $$
  with matching as materialized(select r.* from private.classification_rules r where r.household_id=p_household and r.active
    and (r.criteria->>'description' is null or position(r.criteria->>'description' in private.normalized_rule_description(p_movement.original_description))>0)
    and (r.criteria->>'accountId' is null or r.criteria->>'accountId'=p_movement.account_id::text)
    and (r.counterparty_key is null or r.counterparty_key=private.effective_counterparty(p_household,p_movement.id))
    and (r.criteria->>'minCents' is null or p_movement.cents>=(r.criteria->>'minCents')::bigint)
    and (r.criteria->>'maxCents' is null or p_movement.cents<=(r.criteria->>'maxCents')::bigint))
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'priority',priority,'mode',mode) order by id),'[]'::jsonb)
    from matching where priority=(select max(priority) from matching);
$$;

create or replace function private.import_connection_batch_data_core(p_actor public.household_members,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare actor public.household_members;connection private.bank_connections;alias private.external_account_refs;account private.accounts;
  previous private.external_transaction_refs;movement private.bank_transactions;saved private.operation_keys;
  snapshot jsonb;entry jsonb;result jsonb;fingerprint text;correlation uuid:=gen_random_uuid();created uuid;
  inserted integer:=0;unchanged integer:=0;review integer:=0;bills integer:=0;financial_change boolean;matched uuid[];watermark timestamptz;new_ref uuid;
begin
  actor:=p_actor;
  if p_key is null or p_version is null or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or jsonb_typeof(p_payload->'isSandbox') is distinct from 'boolean'
    or jsonb_typeof(p_payload->'account') is distinct from 'object'
    or jsonb_typeof(p_payload->'transactions') is distinct from 'array' or jsonb_typeof(p_payload->'bills') is distinct from 'array' then
    raise exception 'Lote inválido' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'transactions')+jsonb_array_length(p_payload->'bills')>500 then raise exception 'Lote excede limite' using errcode='22023';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='import_connection_batch' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);end if;
  select * into connection from private.bank_connections where id=(p_payload->>'connectionId')::uuid and household_id=actor.household_id and owner_id=actor.id and status='ACTIVE';
  if not found then raise exception 'Conexão indisponível' using errcode='42501';end if;
  if connection.version<>p_version then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A configuração mudou. Recarregue antes de buscar.','correlationId',correlation);end if;
  if connection.mode is distinct from p_payload->>'mode' or connection.item_id is distinct from p_payload->>'itemId'
    or connection.connector_id is distinct from (p_payload->>'connectorId')::integer
    or connection.is_sandbox is distinct from (p_payload->>'isSandbox')::boolean then raise exception 'Prova externa divergente' using errcode='22023';end if;
  if connection.mode='personal' and exists(select 1 from private.bank_connections c where c.household_id=actor.household_id and c.owner_id<>actor.id and c.mode='personal')
    and (select pluggy_family_status from public.households where id=actor.household_id)<>'APPROVED' then raise exception 'Uso familiar não confirmado' using errcode='42501';end if;
  if connection.consent_expires_at<=now() then return jsonb_build_object('ok',false,'code','CONSENT_EXPIRED','message','Autorização vencida. Histórico preservado.','correlationId',correlation);end if;
  select * into alias from private.external_account_refs where id=(p_payload->>'aliasId')::uuid and household_id=actor.household_id and connection_id=connection.id and valid_until is null;
  if not found then raise exception 'Correspondência indisponível' using errcode='42501';end if;
  if alias.version is distinct from (p_payload->>'aliasVersion')::integer then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A correspondência mudou. Recarregue antes de buscar.','correlationId',correlation);end if;
  select * into account from private.accounts where household_id=actor.household_id and id=alias.account_id and (ownership='JOINT' or owner_id=actor.id);
  if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
  snapshot:=p_payload->'account';
  if snapshot->>'externalId' is distinct from alias.external_account_id or snapshot->>'itemId' is distinct from connection.item_id
    or snapshot->>'type' is distinct from account.type or snapshot->>'currency' is distinct from account.currency
    or jsonb_typeof(snapshot->'balanceCents') is null or jsonb_typeof(snapshot->'balanceDate') is null
    or (snapshot->>'balanceCents' is null) is distinct from (snapshot->>'balanceDate' is null)
    or (snapshot->>'balanceCents' is not null and (coalesce(snapshot->>'balanceCents','')!~'^(0|-?[1-9][0-9]{0,14})$' or account.type<>'BANK')) then
    raise exception 'Saldo ou conta incompatíveis' using errcode='22023';end if;
  select max(a.provider_updated_at) into watermark from private.external_account_refs a
    join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id
    where a.household_id=actor.household_id and a.account_id=account.id and c.mode=connection.mode;
  if alias.provider_updated_at is null or (snapshot->>'providerUpdatedAt')::timestamptz>=alias.provider_updated_at then
    update private.external_account_refs set provider_snapshot=snapshot,provider_updated_at=(snapshot->>'providerUpdatedAt')::timestamptz,updated_at=now() where id=alias.id;
    if snapshot->>'balanceCents' is not null and (watermark is null or (snapshot->>'providerUpdatedAt')::timestamptz>=watermark) then
      update private.accounts set balance_cents=(snapshot->>'balanceCents')::bigint,balance_date=(snapshot->>'balanceDate')::date,updated_at=now() where id=account.id;end if;
  end if;
  for entry in select value from jsonb_array_elements(p_payload->'transactions') loop
    if jsonb_typeof(entry) is distinct from 'object' or length(coalesce(entry->>'externalId','')) not between 1 and 200
      or entry->>'externalAccountId' is distinct from alias.external_account_id or entry->>'accountType' is distinct from account.type
      or coalesce(entry->>'economicType','')<>'UNCLASSIFIED' or coalesce(entry->>'direction','') not in('IN','OUT') or coalesce(entry->>'status','') not in('PENDING','POSTED')
      or coalesce(entry->>'dateSemantic','') not in('CIVIL','INSTANT') or coalesce(entry->>'civilDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or length(coalesce(entry->>'description','')) not between 1 and 1000 or length(coalesce(entry->>'sourceDateRaw','')) not between 1 and 100
      or jsonb_typeof(entry->'cents') is null or jsonb_typeof(entry->'cents') not in('string','null')
      or (entry->>'cents' is not null and entry->>'cents'!~'^(0|[1-9][0-9]{0,14})$')
      or jsonb_typeof(entry->'originalCents') is distinct from 'string' or coalesce(entry->>'originalCents','')!~'^(0|-?[1-9][0-9]{0,14})$'
      or coalesce(entry->>'originalCurrency','')!~'^[A-Z]{3}$' then raise exception 'Movimento inválido' using errcode='22023';end if;
    if (entry->>'cents' is null and entry->>'originalCurrency'='BRL') or
      (entry->>'dateSemantic'='CIVIL' and (entry->>'sourceDateRaw' is distinct from entry->>'civilDate' or entry->>'instant' is not null)) or
      (entry->>'dateSemantic'='INSTANT' and ((entry->>'instant')::timestamptz is distinct from (entry->>'sourceDateRaw')::timestamptz or
        ((entry->>'instant')::timestamptz at time zone 'America/Fortaleza')::date is distinct from (entry->>'civilDate')::date)) then
      raise exception 'Data ou moeda incoerentes' using errcode='22023';end if;
    select * into previous from private.external_transaction_refs where account_ref_id=alias.id and external_id=entry->>'externalId';
    if previous.id is null and entry->>'providerId' is not null then
      select array_agg(distinct private.effective_transaction_id(r.household_id,r.transaction_id)) into matched from private.transaction_identity_aliases i
        join private.external_transaction_refs r on r.id=i.ref_id and r.household_id=i.household_id
        join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
        join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id
        where r.household_id=actor.household_id and a.account_id=account.id and c.slot=connection.slot and c.mode=connection.mode
          and c.owner_id=actor.id and i.kind='PROVIDER_ID' and i.value=entry->>'providerId';
      if cardinality(matched)=1 then
        insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,provider_code,data,provider_updated_at)
          values(actor.household_id,alias.id,entry->>'externalId',(select r.transaction_id from private.transaction_identity_aliases i join private.external_transaction_refs r on r.household_id=i.household_id and r.id=i.ref_id join private.external_account_refs a on a.household_id=r.household_id and a.id=r.account_ref_id join private.bank_connections c on c.household_id=a.household_id and c.id=a.connection_id join private.bank_transactions t on t.household_id=r.household_id and t.id=r.transaction_id where r.household_id=actor.household_id and a.account_id=account.id and c.slot=connection.slot and c.mode=connection.mode and c.owner_id=actor.id and i.kind='PROVIDER_ID' and i.value=entry->>'providerId' and t.source='PLUGGY' and private.effective_transaction_id(r.household_id,r.transaction_id)=matched[1] order by (r.account_ref_id=alias.id) desc,r.id limit 1),entry->>'providerId',entry->>'providerCode',entry,(entry->>'providerUpdatedAt')::timestamptz)
          returning * into previous;
      end if;
    end if;
    if previous.id is not null then
      select * into movement from private.bank_transactions where id=previous.transaction_id and household_id=actor.household_id;
      created:=movement.id;
      perform private.remember_transaction_identifiers(previous.id,entry->>'providerId',entry->>'providerCode');
      select max(r.provider_updated_at) into watermark from private.external_transaction_refs r where r.household_id=actor.household_id and r.transaction_id=previous.transaction_id;
      if watermark is not null and (entry->>'providerUpdatedAt' is null or (entry->>'providerUpdatedAt')::timestamptz<watermark) then unchanged:=unchanged+1;continue;end if;
      financial_change:=(movement.cents,movement.direction,movement.civil_date,movement.original_cents::text,movement.original_currency) is distinct from
        ((entry->>'cents')::bigint,entry->>'direction',(entry->>'civilDate')::date,entry->>'originalCents',entry->>'originalCurrency') or (movement.status='POSTED' and entry->>'status'='PENDING');
      if financial_change then
        if previous.pending_revision is distinct from entry then update private.bank_transactions set version=version+1,updated_at=now() where id=movement.id;end if;
        update private.external_transaction_refs set pending_revision=entry,data=entry,provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;review:=review+1;
      else
        update private.bank_transactions set original_description=entry->>'description',status=entry->>'status',source_date_raw=entry->>'sourceDateRaw',date_semantic=entry->>'dateSemantic',source_instant=(entry->>'instant')::timestamptz,version=version+1,updated_at=now() where id=movement.id
          and (original_description,status,source_date_raw,date_semantic,source_instant) is distinct from (entry->>'description',entry->>'status',entry->>'sourceDateRaw',entry->>'dateSemantic',(entry->>'instant')::timestamptz);
        update private.external_transaction_refs set data=entry,provider_id=entry->>'providerId',provider_code=entry->>'providerCode',
          provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;unchanged:=unchanged+1;
      end if;
    else
      insert into private.bank_transactions(household_id,account_id,source,source_date_raw,date_semantic,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency,source_instant)
        values(actor.household_id,account.id,'PLUGGY',entry->>'sourceDateRaw',entry->>'dateSemantic',(entry->>'civilDate')::date,entry->>'description',(entry->>'cents')::bigint,
          entry->>'direction','UNCLASSIFIED',entry->>'status',actor.id,(entry->>'originalCents')::bigint,entry->>'originalCurrency',(entry->>'instant')::timestamptz) returning id into created;
      insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,provider_code,data,provider_updated_at)
        values(actor.household_id,alias.id,entry->>'externalId',created,entry->>'providerId',entry->>'providerCode',entry,(entry->>'providerUpdatedAt')::timestamptz) returning id into new_ref;
      perform private.remember_transaction_identifiers(new_ref,entry->>'providerId',entry->>'providerCode');inserted:=inserted+1;
    end if;
    insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind,matched_value)
      select actor.household_id,account.id,least(current.id,peer.id),greatest(current.id,peer.id),coalesce(shared.kind,'ATTRIBUTES'),shared.value
      from private.bank_transactions current join private.bank_transactions peer on peer.household_id=current.household_id and peer.account_id=current.account_id and peer.id<>current.id
      left join lateral(
        select a.kind,a.value from private.external_transaction_refs ar join private.transaction_identity_aliases a on a.ref_id=ar.id and a.household_id=ar.household_id
          join private.transaction_identity_aliases b on b.household_id=a.household_id and b.kind=a.kind and b.value=a.value
          join private.external_transaction_refs br on br.id=b.ref_id and br.household_id=b.household_id
          where ar.household_id=current.household_id and ar.transaction_id=current.id and br.transaction_id=peer.id
          order by case a.kind when 'PROVIDER_ID' then 0 else 1 end,a.value limit 1
      ) shared on true
      where current.id=created and current.household_id=actor.household_id
        and (peer.source<>'PLUGGY' or exists(select 1 from private.external_transaction_refs r join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
          join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id where r.household_id=actor.household_id and r.transaction_id=peer.id and c.mode=connection.mode))
        and (shared.kind is not null or (current.civil_date=peer.civil_date and current.direction=peer.direction and lower(btrim(current.original_description))=lower(btrim(peer.original_description))
          and ((current.cents is not null and peer.cents=current.cents) or (current.cents is null and peer.cents is null and current.original_currency=peer.original_currency and abs(current.original_cents)=abs(peer.original_cents)))))
      on conflict(household_id,first_transaction_id,second_transaction_id) do nothing;
  end loop;
  for entry in select value from jsonb_array_elements(p_payload->'bills') loop
    if account.type<>'CREDIT_CARD' or jsonb_typeof(entry) is distinct from 'object' or length(coalesce(entry->>'externalId','')) not between 1 and 200
      or coalesce(entry->>'dueDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or coalesce(entry->>'currency','')!~'^[A-Z]{3}$'
      or coalesce(entry->>'originalTotalCents','')!~'^(0|-?[1-9][0-9]{0,14})$' or jsonb_typeof(entry->'totalCents') is null
      or (entry->>'currency'='BRL' and entry->>'totalCents' is distinct from entry->>'originalTotalCents')
      or (entry->>'currency'<>'BRL' and entry->>'totalCents' is not null) then raise exception 'Fatura inválida' using errcode='22023';end if;
    perform (entry->>'dueDate')::date;
    insert into private.imported_bills(household_id,account_ref_id,external_id,data) values(actor.household_id,alias.id,entry->>'externalId',entry)
      on conflict(account_ref_id,external_id) do update set data=excluded.data,last_seen_at=now();bills:=bills+1;
  end loop;
  update private.bank_connections set last_attempt_at=now(),updated_at=now() where id=connection.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'connection.import',connection.id,jsonb_build_object('after',jsonb_build_object('inserted',inserted,'unchanged',unchanged,'review',review,'bills',bills)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('inserted',inserted,'unchanged',unchanged,'review',review,'bills',bills),'version',connection.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'import_connection_batch',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return jsonb_build_object('ok',false,'code','MFA_REQUIRED','message','Confirme a segurança da sessão.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Importação indisponível para este titular.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Lote recusado. Histórico preservado.','correlationId',correlation);
end;
$$;


-- Projeções de origem preservam transaction_id físico.
create or replace view public.imported_transactions_read with(security_invoker=true) as
  select distinct on(a.connection_id,r.transaction_id)
    r.id as ref_id,r.household_id,a.connection_id,a.account_id,r.account_ref_id,r.external_id,r.transaction_id,
    r.provider_id,r.provider_code,r.provider_updated_at,r.last_seen_at,
    private.classification_origin_pending(t) as needs_review,
    t.original_description as description,t.civil_date,t.source_date_raw,t.date_semantic,t.direction,t.status,t.economic_type,
    t.cents::text as cents,t.original_cents::text as original_cents,t.original_currency,
    to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as instant,r.data->'cardMetadata' as card_metadata,r.transaction_id as origin_transaction_id,private.effective_transaction_id(r.household_id,r.transaction_id) as canonical_id,t.version as origin_version
  from private.external_transaction_refs r join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
    join private.bank_transactions t on t.id=r.transaction_id and t.household_id=r.household_id
  order by a.connection_id,r.transaction_id,r.provider_updated_at desc nulls last,r.last_seen_at desc,r.id;

create or replace view public.import_rows_read with(security_invoker=true) as
  select r.id,r.household_id,r.batch_id,r.ordinal,r.transaction_id,r.external_id,r.outcome,r.data,
    jsonb_build_object('description',e.original_description,'civilDate',e.civil_date,'cents',e.cents::text,'originalCents',e.original_cents::text,'originalCurrency',e.original_currency,'direction',e.direction,'status',e.status,'version',e.version) as canonical,
    t.import_undone_at,r.created_at,r.transaction_id as origin_transaction_id,private.effective_transaction_id(r.household_id,r.transaction_id) as canonical_id,t.version as origin_version
  -- OFFSET 0 mantém a busca por PK correlacionada e evita reavaliar a RLS para pares sem relação, mesmo sem estatísticas.
  from private.import_rows r join lateral(
    select source.* from private.bank_transactions source where source.id=r.transaction_id offset 0
  ) t on true join lateral(select private.effective_transaction_id(r.household_id,r.transaction_id) as id offset 0) identity on true join lateral(select effective.* from private.bank_transactions effective where effective.id=identity.id offset 0) e on true;

create view public.transactions_history_read with(security_invoker=true) as
  select id,household_id,account_id,source,source_date_raw,date_semantic,civil_date,period,original_description as description,
    cents::text as cents,direction,currency,economic_type,status,category_id,payer_id,operational_member_id,reported_by,confirmed_by,confirmed_at,version,created_at,updated_at,import_undone_at,private.effective_transaction_id(household_id,id) as canonical_id from private.bank_transactions;
create or replace view public.transactions_read with(security_invoker=true) as select * from public.transactions_history_read where id=canonical_id;
revoke all on public.transactions_history_read from public,anon,authenticated,service_role;
grant select on public.transactions_history_read to authenticated;
revoke all on function private.effective_transaction_id(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.effective_transaction_id(uuid,uuid) to authenticated;
revoke all on function private.identity_group(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.identity_group(uuid,uuid) to authenticated;
revoke all on function private.effective_counterparty(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.effective_counterparty(uuid,uuid) to authenticated;
revoke all on function private.duplicate_effective_state(private.duplicate_candidates) from public,anon,authenticated,service_role;
grant execute on function private.duplicate_effective_state(private.duplicate_candidates) to authenticated;
revoke all on function private.identity_source_pending(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.identity_source_pending(uuid,uuid) to authenticated;
revoke all on function private.guard_duplicate_overlay() from public,anon,authenticated,service_role;
revoke all on function private.review_transaction_json(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.review_transaction_json(uuid,uuid) to authenticated;
revoke all on function private.physical_obligation_graph(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.physical_obligation_graph(uuid,uuid) to authenticated;
revoke all on function private.duplicate_side(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.duplicate_side(uuid,uuid) to authenticated;
revoke all on function private.plan_duplicate_pair(uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function private.duplicate_block(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
revoke all on function private.plan_duplicate_merge(uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function private.plan_duplicate_reversal(uuid,uuid,integer) from public,anon,authenticated,service_role;
revoke all on function private.duplicate_actor() from public,anon,authenticated,service_role;
revoke all on function private.execute_duplicate_command(text,jsonb,jsonb,integer,uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function public.preview_duplicate_merge(jsonb) from public,anon,service_role;
grant execute on function public.preview_duplicate_merge(jsonb) to authenticated;
revoke all on function public.preview_duplicate_merge_reversal(uuid,integer) from public,anon,service_role;
grant execute on function public.preview_duplicate_merge_reversal(uuid,integer) to authenticated;
revoke all on function public.merge_duplicate_transactions(jsonb,jsonb,integer,uuid,text) from public,anon,service_role;
grant execute on function public.merge_duplicate_transactions(jsonb,jsonb,integer,uuid,text) to authenticated;
revoke all on function public.mark_duplicate_distinct(jsonb,integer,uuid,text) from public,anon,service_role;
grant execute on function public.mark_duplicate_distinct(jsonb,integer,uuid,text) to authenticated;
revoke all on function public.reverse_duplicate_merge(uuid,jsonb,integer,uuid,text) from public,anon,service_role;
grant execute on function public.reverse_duplicate_merge(uuid,jsonb,integer,uuid,text) to authenticated;
revoke all on function private.import_connection_batch_data_core(public.household_members,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
