begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create temp table bank_case as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'bank-a-'||gen_random_uuid()||'@example.test' email_a,'bank-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref;
select private.initialize_household(household_id,'Conciliação bancária sintética isolada',email_a,email_b) from bank_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from bank_case
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from bank_case;
update bank_case c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from bank_case)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético para quitação','BANK','INDIVIDUAL',actor_a from bank_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Despesa sintética para quitação','CONSUMPTION' from bank_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from bank_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'bank-synthetic-reconciliation' from bank_case;

create temp table debt_cases(label text primary key,card_id uuid,payload jsonb);
insert into debt_cases(label,payload)
select v.label,jsonb_build_object('description','Cartão sintético '||v.label,'creditor',jsonb_build_object('kind','NEW','name','Titular '||v.label),
  'categoryId',b.category,'acquiredOn',v.first_date-10,'acquisitionCents','240000','chargesCents','0',
  'responsibility','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'::jsonb,
  'acquisition',jsonb_build_object('firstDueDate',v.first_date,'installmentCount',6),
  'repayment',jsonb_build_object('firstDueDate',v.first_date,'installmentCount',v.count))
from bank_case b cross join (values ('E04A',date '2024-01-10',6),('E04AB',date '2024-01-10',6),
  ('E04direct',date '2024-07-10',6),('E05',date '2025-01-10',3)) v(label,first_date,count);
create temp table debt_movements(label text primary key,card text,id uuid default gen_random_uuid(),cents bigint,day date,a bigint,
  payment_request jsonb,preview jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into debt_movements(label,card,cents,day,a) values
  ('partial','E04A',25000,'2024-01-10',25000),('complete','E04A',15000,'2024-01-11',15000),
  ('second','E04A',40000,'2024-02-10',40000),('two_self','E04AB',80000,'2024-01-09',56000),
  ('direct_1a','E04direct',28000,'2024-07-08',28000),('direct_1b','E04direct',12000,'2024-07-09',0),
  ('direct_2a','E04direct',28000,'2024-08-08',28000),('direct_2b','E04direct',12000,'2024-08-09',0),
  ('prepay_subset','E05',160000,'2025-01-08',112000),('prepay_final','E05',80000,'2025-01-09',56000);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select m.id,c.household_id,c.bank,'PLUGGY',m.day::text,m.day,'Reembolso sintético '||m.label,m.cents,'OUT',
    'LOAN_REPAYMENT','POSTED',c.actor_a,-m.cents,'BRL' from debt_movements m cross join bank_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,m.id::text,m.id,'{}'::jsonb from debt_movements m cross join bank_case c;
grant select,update on bank_case,debt_cases,debt_movements to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update debt_cases set card_id=(public.create_third_party_card(payload,public.preview_third_party_card(payload)->'data',
  0,gen_random_uuid(),'Registrar acordo sintético da fixture')#>>'{data,id}')::uuid;
select is((select count(*) from debt_cases where card_id is not null),4::bigint,'Quatro acordos sintéticos estão prontos');
create function pg_temp.debt_allocation(p_case text,p_sequence integer,p_cents text,p_kind text default 'REPAYMENT') returns jsonb
language sql as $$
  select jsonb_build_object('obligationId',i.obligation_id,'obligationVersion',o.version,'cents',p_cents,'reportVersion',null)
  from debt_cases c join public.third_party_card_installments_read i on i.card_id=c.card_id
  join public.obligations_read o on o.id=i.obligation_id
  where c.label=p_case and i.plan_kind=p_kind and i.sequence=p_sequence;
$$;
update debt_movements m set payment_request=jsonb_build_object('transactionId',m.id,'transactionVersion',1,
  'contributions',jsonb_build_array(m.a::text,(m.cents-m.a)::text),'allocations',case m.label
    when 'partial' then jsonb_build_array(pg_temp.debt_allocation(m.card,1,'25000'))
    when 'complete' then jsonb_build_array(pg_temp.debt_allocation(m.card,1,'15000'))
    when 'second' then jsonb_build_array(pg_temp.debt_allocation(m.card,2,'40000'))
    when 'two_self' then jsonb_build_array(pg_temp.debt_allocation(m.card,1,'40000'),pg_temp.debt_allocation(m.card,2,'40000'))
    when 'prepay_subset' then jsonb_build_array(pg_temp.debt_allocation(m.card,1,'80000'),pg_temp.debt_allocation(m.card,3,'80000'))
    when 'prepay_final' then jsonb_build_array(pg_temp.debt_allocation(m.card,2,'80000'))
    else jsonb_build_array(pg_temp.debt_allocation(m.card,substring(m.label from 8 for 1)::integer,m.cents::text)) end);
select is((select count(*) from jsonb_array_elements(public.list_reconciliation_targets('2024-01-01',1)#>'{data,rows}') r
  where r->>'targetKind'='THIRD_PARTY_CARD'),2::bigint,'Fila de janeiro inclui somente as parcelas de reembolso dos dois acordos');
select is(public.read_payment_candidates((pg_temp.debt_allocation('E04A',1,'40000','ACQUISITION')->>'obligationId')::uuid)->>'code',
  'FORBIDDEN','Aquisição de cartão de terceiro está fora da conciliação');
select is(public.preview_bank_reconciliation(m.payment_request||jsonb_build_object('allocations',
  jsonb_build_array(pg_temp.debt_allocation('E04A',1,'25000','ACQUISITION'))))->>'code','VALIDATION_ERROR',
  'Mesmo payload direto não vincula autoridade a uma aquisição') from debt_movements m where label='partial';

select has_function('public','list_debt_reconciliation_targets',array['date','integer'],
  'Origem de devolução pode listar somente destinos de dívida');
create function pg_temp.debt_only_list(p_period date,p_page integer) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.list_debt_reconciliation_targets(date,integer)') is null then return null;end if;
  return public.list_debt_reconciliation_targets(p_period,p_page);
end;$$;
select is((select count(*) from generate_series(1,21) s(i) where public.create_recurrence(jsonb_build_object(
  'description','Consumo sintético antes do reembolso '||s.i,'kind','FIXED','categoryId',b.category,'accountId',b.bank,
  'operationalPayerId',b.actor_a,'firstPeriod',date '2024-01-01','firstDueDate',date '2024-01-02',
  'intervalMonths',1,'occurrenceCount',1,'regularCents','20','responsibility','{"mode":"HALF"}'::jsonb),
  gen_random_uuid())->>'ok'='true'),21::bigint,'Fixture inclui 21 compras antes dos reembolsos da competência') from bank_case b;
select is(jsonb_build_array(l.data->'total',jsonb_array_length(l.data->'rows')),
  '[2,2]'::jsonb,'Filtro de dívida ocorre antes da contagem e do limite da primeira página')
from (select pg_temp.debt_only_list('2024-01-01',1)->'data' data) l;
select is(jsonb_build_array(l.data->'total',l.data->'rows'),
  '[2,[]]'::jsonb,'Página vazia mantém o total correto e exclui consumo antes do deslocamento')
from (select pg_temp.debt_only_list('2024-01-01',2)->'data' data) l;
select is((public.list_reconciliation_targets('2024-01-01',1)#>>'{data,total}')::int,23,
  'Fila geral preserva destinos de consumo e de dívida');
select is(q.row->'debtOnly','true'::jsonb,
  'Movimento bancário classificado como devolução informa restrição de destino ao agrupador')
  from debt_movements m cross join lateral (
    select r.value row from jsonb_array_elements(public.read_payment_candidates(
      (pg_temp.debt_allocation('E04A',1,'25000')->>'obligationId')::uuid,'EXPANDED',1,'2024-01-10','2024-01-10')#>'{data,rows}') r(value)
    where r.value->>'id'=m.id::text
  ) q where m.label='partial';
create function pg_temp.confirm_fixture_debt(p_label text) returns jsonb language plpgsql as $$
declare m debt_movements; result jsonb;
begin
  select * into m from debt_movements where label=p_label;
  m.preview:=public.preview_bank_reconciliation(m.payment_request)->'data';
  result:=public.record_bank_reconciliation(m.payment_request,m.preview,0,m.key,'Confirmar reembolso sintético');
  update debt_movements set preview=m.preview,receipt=result where label=p_label;
  return result;
end;$$;
select is(pg_temp.confirm_fixture_debt('partial')->>'ok','true','CT-21: primeiro pagamento de 250 confirmado');
select is(i.open_cents,'15000','CT-21: pagamento em parte não declara quitação')
  from debt_cases c join public.third_party_card_installments_read i on i.card_id=c.card_id and i.plan_kind='REPAYMENT' and i.sequence=1
  where c.label='E04A';
select is(public.record_bank_reconciliation(m.payment_request,m.preview,0,m.key,'Confirmar reembolso sintético'),
  m.receipt,'Replay conserva o primeiro pagamento') from debt_movements m where label='partial';
select is(public.record_bank_reconciliation(m.payment_request,m.preview,0,gen_random_uuid(),'Outra aprovação concorrente sintética')->>'code',
  'VERSION_CONFLICT','Segunda aprovação da mesma geração não duplica lançamento') from debt_movements m where label='partial';
select is(pg_temp.confirm_fixture_debt('complete')->>'ok','true','CT-21: saldo de 150 confirmado');
select is(i.open_cents,'0','CT-21: exatamente 400 liquidam uma prestação')
  from debt_cases c join public.third_party_card_installments_read i on i.card_id=c.card_id and i.plan_kind='REPAYMENT' and i.sequence=1
  where c.label='E04A';
select is(pg_temp.confirm_fixture_debt('second')->>'ok','true','CT-29: A financia também a segunda parcela');
select is(jsonb_build_array(l.open_cents,l.remaining_installments,l.repayment_last_due_date,l.next_due_date),
  '["160000",4,"2024-06-10","2024-03-10"]'::jsonb,'CT-29: mesmo após último vencimento, 1600 e quatro parcelas permanecem pendentes')
from debt_cases c join public.third_party_cards_read l on l.id=c.card_id where c.label='E04A';
select is((select confirmed from public.settlement_balances_read where member_id=b.actor_a),'24000','CT-29: A adiantou 240 a B') from bank_case b;

select is(pg_temp.confirm_fixture_debt('two_self')->>'ok','true','CT-22/30: um pagamento de 800 cobre duas parcelas com aportes diretos');
select is(jsonb_build_array(jsonb_array_length(m.preview->'allocations'),m.preview->'credits',m.preview->'pendingCents'),
  '[2,["0","0"],"0"]'::jsonb,'CT-30: contribuição nas próprias cotas não produz acerto') from debt_movements m where label='two_self';
select is(l.open_cents,'160000','CT-30: saldo externo independe do acerto')
  from debt_cases c join public.third_party_cards_read l on l.id=c.card_id where c.label='E04AB';

select is(pg_temp.confirm_fixture_debt('direct_1a')->>'ok','true','CT-30: A paga 280 da primeira parcela diretamente');
select is(pg_temp.confirm_fixture_debt('direct_1b')->>'ok','true','CT-30: B paga 120 da primeira parcela diretamente');
select is(pg_temp.confirm_fixture_debt('direct_2a')->>'ok','true','CT-30: A paga 280 da segunda parcela diretamente');
select is(pg_temp.confirm_fixture_debt('direct_2b')->>'ok','true','CT-30: B paga 120 da segunda parcela diretamente');
select is(jsonb_build_array(l.open_cents,l.remaining_installments,
  (select coalesce(sum(s.cents::bigint),0) from debt_movements m join public.settlement_postings_read s
    on s.payment_id=(m.receipt#>>'{data,id}')::uuid where m.card=c.label and s.member_id=b.actor_a)),
  '["160000",4,0]'::jsonb,'CT-30: quatro pagamentos diretos deixam saldo 1600 e acerto interno zero')
from public.third_party_cards_read l join debt_cases c on c.card_id=l.id cross join bank_case b where c.label='E04direct';
select is(pg_temp.confirm_fixture_debt('prepay_subset')->>'ok','true','Selecionar somente primeira e terceira parcelas permite antecipar 1600');
select is((select jsonb_agg(i.open_cents order by i.sequence) from public.third_party_card_installments_read i
  where i.card_id=c.card_id and i.plan_kind='REPAYMENT'),'["0","80000","0"]'::jsonb,
  'Antecipação preserva a parcela excluída e os valores contratuais') from debt_cases c where c.label='E05';
select is(pg_temp.confirm_fixture_debt('prepay_final')->>'ok','true','Confirmar a última diferença quita o acordo');
select is(jsonb_build_array(l.open_cents,l.remaining_installments,l.next_due_date),'["0",0,null]'::jsonb,'Quitação resulta dos pagamentos confirmados')
  from public.third_party_cards_read l join debt_cases c on c.card_id=l.id where c.label='E05';
select is((select sum((p.dat#>>'{categories,rows,0,knownCents}')::bigint)
  from generate_series(0,5) s(i)
  cross join lateral (select public.read_monthly_plan((date '2025-01-01'+make_interval(months=>s.i))::date)->'data' dat) p),
  240000::numeric,'E05: quitação de reembolso mantém 6 × 400 de consumo');
reset role;
select lives_ok('set constraints all immediate','Alocações e lançamentos em ambos membros conservam o grafo');
select * from finish();
rollback;
