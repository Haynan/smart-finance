begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table review_case as select household_id,id as actor,gen_random_uuid() as card,gen_random_uuid() as cash,
  gen_random_uuid() as original,gen_random_uuid() as unclassified,gen_random_uuid() as refund,gen_random_uuid() as outgoing,
  null::uuid as bill,null::uuid as original_item,null::uuid as other_item,null::uuid as transfer,null::uuid as payment,
  null::jsonb as request,null::jsonb as preview,null::jsonb as first_snapshot
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select a.id,c.household_id,'Conta sintética da revisão '||a.id,a.kind,'INDIVIDUAL',c.actor
  from review_case c cross join lateral(values(c.card,'CREDIT_CARD'),(c.cash,'CASH')) a(id,kind);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select t.id,c.household_id,t.account,t.source,t.day::text,t.day,'Movimento sintético '||t.id,t.cents,t.direction,'UNCLASSIFIED',
    case when t.source='MANUAL' then 'PENDING' else 'POSTED' end,c.actor,t.raw,'BRL'
  from review_case c cross join lateral(values
    (c.original,c.card,'PLUGGY',date '2057-01-03',100,'OUT',100),(c.unclassified,c.card,'PLUGGY',date '2057-01-04',100,'OUT',100),
    (c.outgoing,c.cash,'MANUAL',date '2057-01-08',100,'OUT',-100),(c.refund,c.card,'PLUGGY',date '2057-01-10',90,'IN',-90)) t(id,account,source,day,cents,direction,raw);
create function pg_temp.purchase(p_id uuid,p_mode text) returns jsonb language sql as $$
  select jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,'records',jsonb_build_array(jsonb_build_object(
    'id',p_id,'version',1,'obligationId',null,'obligationVersion',null,'purchase',jsonb_build_object('description','Compra de cem centavos',
    'period','2057-01-01','dueDate','2057-01-25','total','100','components',jsonb_build_array(jsonb_build_object('description','Compra','kind','BASE','cents','100','policy',jsonb_build_object('mode',p_mode)))))));$$;
grant select,update on review_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update review_case set request=pg_temp.purchase(original,'HALF');
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),'Aprovar compra meio a meio')->>'ok',
  'true','Responsabilidade inicial aprovada em 50/50') from review_case;
update review_case set request=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate',null,'dueDate','2057-01-25','totalCents','200',
  'addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',original,'transactionVersion',2),
  jsonb_build_object('kind','TRANSACTION','transactionId',unclassified,'transactionVersion',1)),'removeItemIds','[]'::jsonb);
update review_case set bill=(public.save_card_bill(request,public.preview_card_bill(request)->'data',0,gen_random_uuid(),'Conferir duas compras da fatura')#>>'{data,id}')::uuid;
update review_case c set original_item=(select id from public.card_bill_items_read where bill_id=c.bill and transaction_id=c.original),
  other_item=(select id from public.card_bill_items_read where bill_id=c.bill and transaction_id=c.unclassified);
update review_case set request=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',outgoing,'version',1),'incoming',null,'fromMemberId',null,'toMemberId',null);
update review_case set transfer=(public.save_transfer_link(request,public.preview_transfer_link(request)->'data',0,gen_random_uuid(),'Identificar saída da quitação')#>>'{data,id}')::uuid;
update review_case set request=jsonb_build_object('operation','RECORD','billId',bill,'billVersion',1,'transferId',transfer,'transferVersion',1,'paymentId',null,'paymentVersion',0,
  'postingDate','2057-01-08','confirmed',true,'contributions','["100","0"]'::jsonb,'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
update review_case set first_snapshot=public.preview_card_bill_payment(request)->'data';
select is(first_snapshot#>'{allocations,0,financed}','["25","25"]'::jsonb,'Pagamento de 100 financia 25 para cada integrante e reserva outros 50') from review_case;
update review_case set payment=(public.record_card_bill_payment(request,first_snapshot,0,gen_random_uuid(),'Confirmar a saída de cem centavos')#>>'{data,id}')::uuid;
update review_case set request=jsonb_build_object('kind','REFUND','billId',bill,'billVersion',1,'postingDate','2057-01-10','transactionId',refund,'transactionVersion',1,
  'itemId',null,'originals',jsonb_build_array(jsonb_build_object('itemId',original_item,'cents','90')));
update review_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>'{data,effect,originals,0,approvedDueAfter}','["5","5"]'::jsonb,'Estorno reduz a obrigação líquida a 5/5') from review_case;
select is(public.record_card_bill_adjustment(request,preview->'data',1,gen_random_uuid(),'Conferir estorno de noventa centavos')->>'ok','true','Estorno confirmado sobre a aplicação anterior') from review_case;
update review_case set request=pg_temp.purchase(unclassified,'PERSONAL_B');
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),'Aprovar a segunda compra de B')->>'ok',
  'true','Classificação posterior identifica a responsabilidade de B') from review_case;
update review_case set request=jsonb_build_object('operation','REVIEW_PENDING','billId',bill,'billVersion',2,'transferId',transfer,'transferVersion',1,'paymentId',payment,'paymentVersion',1,
  'postingDate','2057-01-11','confirmed',true,'contributions','["100","0"]'::jsonb,
  'distribution',jsonb_build_object('mode','EXPLICIT','targets',jsonb_build_array(jsonb_build_object('itemId',other_item,'cents','50'))));
update review_case set preview=public.preview_card_bill_payment(request);
select is(preview->>'ok','true','Revisão do outro item mantém a aplicação anterior após o estorno') from review_case;
select is((select a->'preserved' from jsonb_array_elements(preview#>'{data,allocations}') a where a->>'itemId'=original_item::text),
  '["25","25"]'::jsonb,'Nova geração conserva os 25/25 históricos') from review_case;
select is((select a->'additional' from jsonb_array_elements(preview#>'{data,allocations}') a where a->>'itemId'=other_item::text),
  '["0","50"]'::jsonb,'O incremento de 50 pertence somente à segunda compra') from review_case;
select is(public.record_card_bill_payment(request,preview->'data',1,gen_random_uuid(),'Aplicar a pendência sem reescrever a compra estornada')#>>'{data,id}',
  payment::text,'O mesmo pagamento recebe a geração substituta') from review_case;
select is((select jsonb_build_array(paid_cents,open_cents,pending_cents) from public.card_bill_payment_states_read s where s.bill_id=c.bill),
  jsonb_build_array('100'::text,preview#>>'{data,before,openCents}','0'::text),'Uma única saída permanece paga e a pendência da quitação chega a zero sem mudar o saldo externo') from review_case c;
select is((select v.snapshot from public.card_payment_versions_read v where v.payment_id=c.payment and v.payment_version=1),first_snapshot,
  'Snapshot original permanece idêntico') from review_case c;
select is((select pending_cents from public.card_bill_adjustments_read a where a.bill_id=c.bill and a.source_transaction_id=c.refund),'40',
  'Os 40 de crédito do estorno permanecem em revisão') from review_case c;
select lives_ok('set constraints all immediate','O ledger das três gerações permanece íntegro');
select * from finish();
rollback;
