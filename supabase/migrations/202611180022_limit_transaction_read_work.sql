-- Um usuário pertence a uma única família. Avaliar o mesmo gate RLS uma vez por consulta.
create function private.financial_household() returns uuid
language sql stable security definer set search_path='' as $$
 select m.household_id
 from public.household_members m
 where m.user_id=(select auth.uid()) and private.financial_member(m.household_id);
$$;
revoke all on function private.financial_household() from public, anon, authenticated, service_role;
grant execute on function private.financial_household() to authenticated;

alter policy transaction_read on private.bank_transactions
 using (household_id=(select private.financial_household()));
alter policy account_read on private.accounts
 using (household_id=(select private.financial_household()));

-- A associação ativa já determina o canônico. O lookup lateral usa família e sombra juntas.
create or replace view public.review_transactions_history_read with(security_invoker=true) as
 select t.id,t.household_id,t.account_id,t.source,t.source_date_raw,t.date_semantic,t.civil_date,t.period,t.original_description as description,
 t.cents::text as cents,t.direction,t.currency,t.economic_type,t.status,t.category_id,t.payer_id,t.operational_member_id,t.reported_by,t.confirmed_by,t.confirmed_at,
 t.version,t.created_at,t.updated_at,t.import_undone_at,t.original_cents::text as original_cents,t.original_currency,
 to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as source_instant,
 t.review_state,t.reviewed_by,t.reviewed_at,a.name as account_name,a.type as account_type,a.ownership,a.owner_id,
 private.classification_origin_pending(t) as needs_review,links.total>0 as has_obligation,case when links.total=1 then links.id end as obligation_id,
 case when links.total=1 then links.version end as obligation_version,coalesce(responsibility.value,'UNASSIGNED') as responsibility,
 private.effective_counterparty(t.household_id,t.id) is not null as has_counterparty,
 coalesce(m.canonical_id,t.id) as canonical_id,m.id as merge_id,m.version as merge_version
 from private.bank_transactions t join private.accounts a on a.id=t.account_id
 left join lateral(
  select association.id, association.version, association.canonical_id
  from private.transaction_duplicate_merges association
  where association.household_id=t.household_id and association.shadow_id=t.id and association.state='ACTIVE'
  offset 0
 ) m on true
 left join lateral(select count(*) as total,min(l.obligation_id::text)::uuid as id,min(o.version) as version from private.active_transaction_obligation_links l
   join private.obligations o on o.id=l.obligation_id and o.household_id=t.household_id where l.household_id=t.household_id and l.transaction_id=t.id) links on true
 left join lateral(select case when count(distinct mode)>1 then 'MIXED' else min(mode) end as value from(
  select case when c.snapshot->'snapshot'->'weights'->>1='0' then 'PERSONAL_A' when c.snapshot->'snapshot'->'weights'->>0='0' then 'PERSONAL_B' else 'SHARED' end as mode
  from private.active_transaction_obligation_links l join private.obligation_components c on c.household_id=t.household_id and c.obligation_id=l.obligation_id
  where l.household_id=t.household_id and l.transaction_id=t.id and c.kind<>'DISCOUNT') policies) responsibility on true;
