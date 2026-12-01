begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','read_monthly_plan',array['date','integer'],'US-07-04: projeção e cobertura financeira');
select to_regprocedure('public.read_monthly_plan(date,integer)') is not null as projection_ready \gset
\if :projection_ready
create temp table projection_coverage as
  select gen_random_uuid() as household_id,gen_random_uuid() as auth_a,gen_random_uuid() as auth_b,null::uuid as actor,
    'coverage-a-'||gen_random_uuid()||'@example.test' as email_a,'coverage-b-'||gen_random_uuid()||'@example.test' as email_b,
    gen_random_uuid() as cash,gen_random_uuid() as card,gen_random_uuid() as bank,
    gen_random_uuid() as expense,gen_random_uuid() as financing,gen_random_uuid() as purchase,gen_random_uuid() as debit,
    gen_random_uuid() as connection,gen_random_uuid() as bank_ref,
    (now() at time zone 'America/Fortaleza')::date as today,
    date_trunc('month',now() at time zone 'America/Fortaleza')::date as current_month,
    null::uuid as cash_obligation,null::uuid as cash_movement,null::uuid as bill,null::uuid as transfer,
    null::jsonb as payload,null::jsonb as receipt,null::jsonb as cash_plan;
select private.initialize_household(household_id,'Cobertura de projeção sintética',email_a,email_b) from projection_coverage;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from projection_coverage
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from projection_coverage;
update projection_coverage p set actor=m.id from public.household_members m where m.household_id=p.household_id and m.user_id=p.auth_a;
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h join projection_coverage p on p.household_id=h.id where h.id=m.household_id;
insert into private.accounts(id,household_id,name,type,ownership,balance_cents,balance_date)
  select cash,household_id,'Caixa sintético conhecido','CASH','JOINT',100000,today from projection_coverage;
insert into private.categories(id,household_id,name,kind)
  select expense,household_id,'Consumo sintético misto','CONSUMPTION' from projection_coverage
  union all select financing,household_id,'Financiamento sintético misto','FINANCING' from projection_coverage;
grant select,update on projection_coverage to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from projection_coverage;
set local role authenticated;
update projection_coverage set cash_plan=public.read_monthly_plan(current_month)->'data'->'cash';
select is(cash_plan->>'netCents','100000','Saldo conhecido na data atual permite projeção líquida sem fluxos sobrepostos') from projection_coverage;

update projection_coverage set cash_obligation=(public.create_recurrence(jsonb_build_object(
  'description','Obrigação sintética paga em espécie','kind','FIXED','categoryId',expense,'accountId',cash,'operationalPayerId',actor,
  'firstPeriod',current_month,'firstDueDate',today,'intervalMonths',1,'occurrenceCount',1,'regularCents','1000',
  'responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid;
update projection_coverage p set cash_obligation=(select o.id from public.obligations_read o where o.commitment_id=p.cash_obligation);
update projection_coverage set cash_movement=(public.record_manual_entry(jsonb_build_object(
  'accountId',cash,'date',today,'direction','OUT','cents','1000','description','Pagamento sintético após saldo',
  'economicType','EXPENSE','payerId',actor,'operatorId',null,'categoryId',expense,'obligationId',cash_obligation
),0,gen_random_uuid(),'Informar movimento em espécie')#>>'{data,id}')::uuid;
update projection_coverage set payload=jsonb_build_object('transactionId',cash_movement,'date',today,'confirmed',true,
  'contributions','["1000","0"]'::jsonb);
update projection_coverage set receipt=public.record_payment(payload,public.preview_payment(payload)->'data',0,
  gen_random_uuid(),'Confirmar movimento em espécie');
select is(receipt->>'ok','true','Movimento em caixa na data do saldo tem confirmação real') from projection_coverage;
update projection_coverage set cash_plan=public.read_monthly_plan(current_month)->'data'->'cash';
select is(cash_plan->>'knownDueCents','0','Parcela quitada não permanece no total de vencimentos') from projection_coverage;
select is(cash_plan->>'netCents',null,'Movimento confirmado na data do saldo deixa a projeção líquida indisponível') from projection_coverage;

reset role;
update private.accounts a set balance_date=p.today+1 from projection_coverage p where a.id=p.cash;
set local role authenticated;
update projection_coverage set cash_plan=public.read_monthly_plan(date_trunc('month',(today+1)::timestamp)::date)->'data'->'cash';
select is(cash_plan->>'knownBalanceCents',null,'Saldo com data futura fica fora da cobertura mesmo no mês exibido') from projection_coverage;
select is(cash_plan->>'knownAccounts','0','Conta com saldo futuro continua sem saldo conhecido no projeto') from projection_coverage;

reset role;
insert into private.accounts(id,household_id,name,type,ownership)
  select card,household_id,'Cartão sintético misto','CREDIT_CARD','JOINT' from projection_coverage
  union all select bank,household_id,'Banco sintético da quitação','BANK','JOINT' from projection_coverage;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,
  status,reported_by,original_cents,original_currency)
  select purchase,household_id,card,'PLUGGY','2071-03-15',date '2071-03-15','Compra sintética de natureza mista',
    10000,'OUT','UNCLASSIFIED','POSTED',actor,10000,'BRL' from projection_coverage
  union all
  select debit,household_id,bank,'PLUGGY','2071-04-10',date '2071-04-10','Quitação parcial sintética da fatura',
    2500,'OUT','UNCLASSIFIED','POSTED',actor,-2500,'BRL' from projection_coverage;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor,'A','mock',connection::text,10,true,'UPDATED' from projection_coverage;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select bank_ref,household_id,connection,bank,'banco-sintetico-cobertura' from projection_coverage;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select household_id,bank_ref,debit::text,debit,'{}'::jsonb from projection_coverage;

set local role authenticated;
update projection_coverage set payload=jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,
  'records',jsonb_build_array(jsonb_build_object('id',purchase,'version',1,'obligationId',null,'obligationVersion',null,
    'purchase',jsonb_build_object('description','Obrigação sintética de natureza mista','period','2071-03-01','dueDate','2071-04-10',
      'total','10000','components',jsonb_build_array(
        jsonb_build_object('description','Compra de consumo','kind','BASE','cents','6000','categoryId',expense,'policy','{"mode":"HALF"}'::jsonb),
        jsonb_build_object('description','Principal de financiamento','kind','BASE','cents','4000','categoryId',financing,'policy','{"mode":"HALF"}'::jsonb)
      )))));
update projection_coverage set receipt=public.classify_transactions(payload,public.preview_transaction_classification(payload)->'data',
  0,gen_random_uuid(),'Aprovar consumo e financiamento separados');
select is(receipt->>'ok','true','Compra em cartão tem uma obrigação com dois componentes de naturezas distintas') from projection_coverage;
update projection_coverage set payload=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate',null,
  'dueDate','2071-04-10','totalCents','10000','addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION',
    'transactionId',purchase,'transactionVersion',2)),'removeItemIds','[]'::jsonb);
update projection_coverage set bill=(public.save_card_bill(payload,public.preview_card_bill(payload)->'data',
  0,gen_random_uuid(),'Confirmar fatura da obrigação mista')#>>'{data,id}')::uuid;
select ok(bill is not null,'Fatura confirmada cobre toda a obrigação mista') from projection_coverage;
update projection_coverage set cash_plan=public.read_monthly_plan(date '2071-04-01')->'data'->'cash';
select is(cash_plan->>'knownDueCents','10000','Fatura cobre os dois componentes sem repetir o vencimento') from projection_coverage;
select is(cash_plan->>'financingDueCents','4000','Projeção preserva o financiamento dentro da fatura mista ainda aberta') from projection_coverage;
select is(cash_plan->>'financingUnknownCount','0','Sem pagamento, a atribuição do principal é integralmente conhecida') from projection_coverage;

update projection_coverage set payload=jsonb_build_object('id',null,'kind','CARD_PAYMENT',
  'outgoing',jsonb_build_object('id',debit,'version',1),'incoming',null,'fromMemberId',null,'toMemberId',null);
update projection_coverage set transfer=(public.save_transfer_link(payload,public.preview_transfer_link(payload)->'data',
  0,gen_random_uuid(),'Vincular saída bancária à quitação parcial')#>>'{data,id}')::uuid;
select ok(transfer is not null,'Movimento bancário confirmado sustenta pagamento da fatura') from projection_coverage;
update projection_coverage set payload=jsonb_build_object('operation','RECORD','billId',bill,'billVersion',1,
  'transferId',transfer,'transferVersion',1,'paymentId',null,'paymentVersion',0,'postingDate','2071-04-10',
  'confirmed',true,'contributions','["2500","0"]'::jsonb,'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
update projection_coverage set receipt=public.record_card_bill_payment(payload,public.preview_card_bill_payment(payload)->'data',
  0,gen_random_uuid(),'Confirmar pagamento parcial sem atribuir componente');
select is(receipt->>'ok','true','Pagamento confirma 2500 para a obrigação mista sem atribuição por componente') from projection_coverage;
update projection_coverage set cash_plan=public.read_monthly_plan(date '2071-04-01')->'data'->'cash';
select is(cash_plan->>'knownDueCents','7500','Saldo total da fatura desconta o desembolso conhecido uma vez') from projection_coverage;
select is(cash_plan->>'financingUnknownCount','1','Parcial sem prova da distribuição mantém principal indeterminado') from projection_coverage;
select is(coalesce(cash_plan->>'financingDueCents','0'),'0','Projeção evita inferir saldo de financiamento do item misto') from projection_coverage;
reset role;
select lives_ok('set constraints all immediate','Movimentos, alocações e fatura satisfazem as regras financeiras');
\endif
select * from finish();
rollback;
