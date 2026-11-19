-- Executar somente em supabase_db_smart-finance-performance-rfc, com seed.sql já aplicado.
begin;
set local lock_timeout='5s';
set local statement_timeout='4min';

create temp table performance_family on commit drop as
select h.id as household_id,a.id as member_a,b.id as member_b
from public.households h
join public.household_members a on a.household_id=h.id and a.member_order=0 and a.active
join public.household_members b on b.household_id=h.id and b.member_order=1 and b.active
where h.id='11111111-1111-4111-8111-111111111111'
  and a.user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  and b.user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

do $$
begin
  if (select count(*) from performance_family)<>1 then
    raise exception 'Fixture de desempenho exige os dois membros sintéticos do seed local.';
  end if;
  if exists(select from private.accounts a join performance_family f on f.household_id=a.household_id
      where a.name not like 'Perf 2049 - %')
    or exists(select from private.bank_transactions t join performance_family f on f.household_id=t.household_id
      where t.original_description not like 'Perf 2049 - %')
    or exists(select from private.commitments c join performance_family f on f.household_id=c.household_id
      where c.description not like 'Perf 2049 - %') then
    raise exception 'A fixture requer o projeto de desempenho dedicado.';
  end if;
end;$$;

update public.household_members m
set shared_policy_accepted_at=transaction_timestamp(),accepted_policy_version=h.shared_policy_version
from performance_family f join public.households h on h.id=f.household_id
where m.id in(f.member_a,f.member_b)
  and (m.shared_policy_accepted_at is null or m.accepted_policy_version is distinct from h.shared_policy_version);

create temp table performance_accounts on commit drop as
select f.household_id,n,
  ('20490000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid as id,
  case when n<=16 then 'BANK' when n<=18 then 'CASH' else 'CREDIT_CARD' end as kind,
  case when n%2=1 then f.member_a else f.member_b end as member_id,
  case when n%2=1 then '20490000-0000-4000-8000-000000000201'::uuid else '20490000-0000-4000-8000-000000000202'::uuid end as connection_id,
  case when n%4=0 then 'JOINT' else 'INDIVIDUAL' end as ownership,
  ('20490000-0000-4000-8000-'||lpad((300+n)::text,12,'0'))::uuid as external_account_id
from performance_family f cross join generate_series(1,20) n;

insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select id,household_id,'Perf 2049 - '||case kind when 'BANK' then 'Banco' when 'CASH' then 'Caixa' else 'Cartão' end
  ||' '||lpad(n::text,2,'0'),kind,ownership,case when ownership='INDIVIDUAL' then member_id end
from performance_accounts
on conflict(id) do nothing;

create temp table performance_categories on commit drop as
select household_id,n,('20490000-0000-4000-8000-'||lpad((100+n)::text,12,'0'))::uuid as id,name,kind
from performance_family cross join (values
  (1,'Perf 2049 - Mercado','CONSUMPTION'),
  (2,'Perf 2049 - Transporte','CONSUMPTION'),
  (3,'Perf 2049 - Serviços','CONSUMPTION'),
  (4,'Perf 2049 - Receita','INCOME')
) v(n,name,kind);

insert into private.categories(id,household_id,name,kind)
select id,household_id,name,kind from performance_categories
on conflict(id) do nothing;

insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
select c.id,f.household_id,c.owner_id,c.slot,'mock',c.mock_item,10,true,'UPDATED'
from performance_family f cross join lateral (values
  ('20490000-0000-4000-8000-000000000201'::uuid,f.member_a,'A','20490000-0000-4000-8000-000000000211'),
  ('20490000-0000-4000-8000-000000000202'::uuid,f.member_b,'B','20490000-0000-4000-8000-000000000212')
) c(id,owner_id,slot,mock_item)
on conflict(id) do nothing;

insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
select external_account_id,household_id,connection_id,id,'perf-2049-conta-'||n from performance_accounts where kind<>'CASH'
on conflict(id) do nothing;

create temp table performance_movements on commit drop as
select
  overlay(overlay(md5('smart-finance:performance:2049:movement:'||s.n) placing '4' from 13 for 1)
    placing '8' from 17 for 1)::uuid as id,
  s.n,a.household_id,a.id as account_id,a.member_id,a.external_account_id,
  case when s.n=1 then date '2049-03-15'
    when s.n<=45000 then date '2049-03-01'+s.n%31 else date '2049-04-01'+s.n%30 end as civil_date,
  case when s.n=1 then 'Perf 2049 - Pagamento conhecido'
    else 'Perf 2049 - Movimento '||lpad(s.n::text,5,'0') end as description,
  case when s.n=1 then 12345 when 100+(37*s.n)%130001=12345 then 12346
    else 100+(37*s.n)%130001 end::bigint as cents,
  case when a.kind='CASH' or (s.n<>1 and s.n%11=0) then 'MANUAL' else 'PLUGGY' end as source,
  case when s.n%13=0 then 'IN' else 'OUT' end as direction,
  case when s.n%17=0 then 'PENDING' else 'POSTED' end as status
from generate_series(1,50000) s(n)
join performance_accounts a on a.n=1+(s.n-1)%20;

insert into private.bank_transactions(
  id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,
  category_id,reported_by,original_cents,original_currency,confirmed_by,confirmed_at
)
select t.id,t.household_id,t.account_id,t.source,t.civil_date::text,t.civil_date,t.description,t.cents,t.direction,
  case when t.n=1 or t.n%5=0 then 'UNCLASSIFIED'
    when t.direction='IN' then 'INCOME' when t.n%19=0 then 'FEE' else 'EXPENSE' end,t.status,
  c.id,t.member_id,case when t.direction='IN' then t.cents else -t.cents end,'BRL',
  case when t.source='MANUAL' and t.status='POSTED' then t.member_id end,
  case when t.source='MANUAL' and t.status='POSTED' then transaction_timestamp() end
from performance_movements t left join performance_categories c on c.n=case
  when t.n=1 or t.n%5=0 then null when t.direction='IN' then 4 else 1+(t.n%3) end
on conflict(id) do nothing;

insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_code,data)
select t.household_id,t.external_account_id,'perf-2049-movimento-'||t.n,t.id,
  case when t.n=1 then 'PERF-2049-CONHECIDO' end,'{}'::jsonb
from performance_movements t where t.source='PLUGGY'
on conflict(account_ref_id,external_id) do nothing;

select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
grant select on performance_family,performance_accounts,performance_categories to authenticated;
set local role authenticated;
do $$
declare f record; seq integer; fixture_description text; recurrence_kind text; payload jsonb; preview jsonb; receipt jsonb; category uuid;
begin
  select * into strict f from performance_family;
  for seq in 1..100 loop
    fixture_description:=case when seq=1 then 'Perf 2049 - Alvo de conciliação' else 'Perf 2049 - Recorrência '||lpad(seq::text,3,'0') end;
    if exists(select from public.recurrences_read r where r.household_id=f.household_id and r.description=fixture_description) then continue;end if;
    recurrence_kind:=case when seq%13=0 then 'VARIABLE' when seq%6=0 then 'ADJUSTABLE' else 'FIXED' end;
    select c.id into strict category from performance_categories c where c.n=case when seq=1 then 1 else 1+(seq%3) end;
    payload:=jsonb_build_object(
      'description',fixture_description,'kind',recurrence_kind,'categoryId',category,'operationalPayerId',f.member_a,
      'accountId',(select a.id from performance_accounts a where a.n=1+(seq-1)%16),
      'firstPeriod',date '2049-03-01','firstDueDate',date '2049-03-01'+case when seq=1 then 14 else seq%24 end,
      'intervalMonths',case when seq%7=0 then 2 else 1 end,
      'regularCents',case when seq=1 then '12345' when recurrence_kind<>'VARIABLE' then (3000+51*seq)::text end,
      'estimatedCents',case when recurrence_kind='VARIABLE' then (3000+51*seq)::text end,
      'responsibility',jsonb_build_object('mode','HALF'),'reminderDays',3
    );
    receipt:=public.create_recurrence(payload,md5('smart-finance:performance:2049:recurrence:'||seq)::uuid);
    if receipt->>'ok' is distinct from 'true' then raise exception 'Falha ao criar recorrência sintética % (%)',seq,receipt->>'code';end if;
  end loop;

  for seq in 1..50 loop
    fixture_description:='Perf 2049 - Compra parcelada '||lpad(seq::text,3,'0');
    if exists(select from public.card_purchase_plans_read p where p.household_id=f.household_id and p.description=fixture_description) then continue;end if;
    select c.id into strict category from performance_categories c where c.n=1+(seq%3);
    payload:=jsonb_build_object(
      'description',fixture_description,'accountId',(select a.id from performance_accounts a where a.n=19+seq%2),'categoryId',category,
      'contractDate',date '2049-03-01','totalCents',(25000+177*seq)::text,'installmentCount',3+seq%4,
      'firstPeriod',date '2049-03-01','firstDueDate',date '2049-03-01'+(seq%24),
      'responsibility',jsonb_build_object('mode','HALF'),'adoptOccurrences','[]'::jsonb
    );
    preview:=public.preview_card_purchase_plan(payload);
    if preview->>'ok' is distinct from 'true' then raise exception 'Falha na prévia sintética % (%)',seq,preview->>'code';end if;
    receipt:=public.create_card_purchase_plan(payload,preview->'data',0,md5('smart-finance:performance:2049:installments:'||seq)::uuid,
      'Fixture sintética de desempenho');
    if receipt->>'ok' is distinct from 'true' then raise exception 'Falha no parcelamento sintético % (%)',seq,receipt->>'code';end if;
  end loop;
end;$$;
reset role;

do $$
declare family uuid:=(select household_id from performance_family);
begin
  if (select count(*) from private.accounts a where a.household_id=family)<>20
    or (select count(*) from private.bank_transactions t where t.household_id=family and t.period='2049-03-01')<>45000
    or (select count(*) from private.bank_transactions t where t.household_id=family and t.period='2049-04-01')<>5000
    or (select count(*) from private.bank_transactions t where t.household_id=family)<>50000
    or exists(select from private.bank_transactions t where t.household_id=family
      and (substring(t.id::text,15,1)<>'4' or substring(t.id::text,20,1)<>'8'))
    or (select count(*) from private.recurrences r where r.household_id=family)<>100
    or (select count(*) from private.commitments c where c.household_id=family and c.kind='CARD_PURCHASE')<>50
  then raise exception 'Escala sintética divergente.';end if;
end;$$;
commit;

analyze private.accounts;
analyze private.bank_transactions;
analyze private.external_transaction_refs;
analyze private.obligations;
analyze private.recurrence_occurrences;
