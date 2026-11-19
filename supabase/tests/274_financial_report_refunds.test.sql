begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table refund_case as
  select household_id,id actor,gen_random_uuid() card,gen_random_uuid() purchase,gen_random_uuid() credit,
    gen_random_uuid() excess_credit,gen_random_uuid() category,gen_random_uuid() key,null::uuid bill,null::uuid prior_bill,null::uuid item,
    null::uuid obligation,null::jsonb request,null::jsonb preview,null::jsonb receipt,null::jsonb history
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select card,household_id,'Cartão sintético estornos '||card,'CREDIT_CARD','INDIVIDUAL',actor from refund_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select x.id,c.household_id,c.card,'PLUGGY',x.day::text,x.day,'Movimento sintético '||x.id,x.amount,x.direction,'UNCLASSIFIED','POSTED',c.actor,x.raw,'BRL'
  from refund_case c cross join lateral(values(c.purchase,date '2051-01-07',10000,'OUT',10000),
    (c.credit,date '2051-02-08',6000,'IN',-6000),(c.excess_credit,date '2051-02-08',4000,'IN',-4000)) x(id,day,amount,direction,raw);
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'000 Estorno de consumo '||category,'CONSUMPTION' from refund_case;
grant select,update on refund_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update refund_case set request=jsonb_build_object('economicType','EXPENSE','categoryId',category,'operatorId',null,'records',
  jsonb_build_array(jsonb_build_object('id',purchase,'version',1,'obligationId',null,'obligationVersion',null,'purchase',
  '{"description":"Compra sintética com desconto","period":"2051-01-01","dueDate":"2051-01-25","total":"10000","components":[
   {"description":"Base","kind":"BASE","cents":"10000","policy":{"mode":"CUSTOM_AMOUNT","amounts":["7000","3000"]}},
   {"description":"Tarifa","kind":"FEE","cents":"1000","policy":{"mode":"PERSONAL_B"}},
   {"description":"Desconto","kind":"DISCOUNT","cents":"1000","policy":{"mode":"PERSONAL_A"}}]}'::jsonb)));
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),'Aprovar composição original')->>'ok',
  'true','A compra conserva base, encargo e desconto com shares distintos') from refund_case;
update refund_case set request=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate','2051-01-20','dueDate','2051-01-25','totalCents','10000',
  'addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',purchase,'transactionVersion',2)),'removeItemIds','[]'::jsonb);
update refund_case set prior_bill=(public.save_card_bill(request,public.preview_card_bill(request)->'data',0,gen_random_uuid(),'Conferir fatura de origem')#>>'{data,id}')::uuid;
update refund_case c set item=i.id,obligation=i.obligation_id from public.card_bill_items_read i where i.bill_id=c.prior_bill and i.transaction_id=c.purchase;
select ok(item is not null and obligation is not null,'A referência original resolve uma obrigação ativa') from refund_case;
update refund_case set request=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate','2051-02-20','dueDate','2051-02-25','totalCents','-10000',
  'addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
update refund_case set bill=(public.save_card_bill(request,public.preview_card_bill(request)->'data',0,gen_random_uuid(),'Conferir fatura do crédito')#>>'{data,id}')::uuid;
select is(public.read_financial_report('2051-01-01',1)#>>'{data,report,competence,notLocatedCents}','10000',
  'Uma compra integralmente em aberto tem R$100 sem pagamento localizado');
update refund_case set request=jsonb_build_object('kind','REFUND','billId',bill,'billVersion',1,'postingDate','2051-02-08',
  'transactionId',credit,'transactionVersion',1,'itemId',null,'originals',jsonb_build_array(jsonb_build_object('itemId',item,'cents','6000')));
update refund_case set receipt=public.record_card_bill_adjustment(request,public.preview_card_bill_adjustment(request)->'data',1,
  gen_random_uuid(),'Registrar devolução sintética de R$60');
select is(receipt->>'ok','true','Fixture aprova primeiro estorno por RPC') from refund_case;
select is(jsonb_build_array(d#>'{expectedCents}',d#>'{paidCents}',d#>'{notLocatedCents}',d#>'{unpaidCents}'),
  '["10000","0","4000","4000"]'::jsonb,'Estorno parcial mantém esperado bruto e apenas o saldo líquido não localizado')
from (select public.read_financial_report('2051-01-01',1)#>'{data,report,competence}' d offset 0) x;
update refund_case set request=request||jsonb_build_object('billVersion',2,'transactionId',excess_credit,
  'originals',jsonb_build_array(jsonb_build_object('itemId',item,'cents','4000')));
update refund_case set receipt=public.record_card_bill_adjustment(request,public.preview_card_bill_adjustment(request)->'data',2,
  gen_random_uuid(),'Registrar devolução sintética dos R$40 restantes');
select is(receipt->>'ok','true','Fixture conclui devolução integral sem inventar pagamento') from refund_case;
select is(jsonb_build_array(d#>'{expectedCents}',d#>'{paidCents}',d#>'{notLocatedCents}',d#>'{unpaidCents}'),
  '["10000","0","0","0"]'::jsonb,'Estorno integral deixa zero sem pagamento localizado')
from (select public.read_financial_report('2051-01-01',1)#>'{data,report,competence}' d offset 0) x;
select is((select sum((j->>'cents')::numeric) from jsonb_array_elements(public.list_financial_report_category(
  '2051-02-01',r.category::text,1)#>'{data,rows}') j where j->>'kind'='CARD_REFUND' and j->>'billId'=r.bill::text),
  -10000::numeric,'Estornos assinados aparecem na categoria do mês corretivo, com origem da fatura') from refund_case r;
select is(public.read_financial_report('2051-02-01',1)#>>'{data,report,cash,inCents}','0',
  'Crédito no cartão não entra no caixa de contas bancárias ou em espécie');

reset role;
insert into public.period_closures(household_id,period,snapshot)
select household_id,'2051-03-01','{}' from refund_case;
set local role authenticated;
select is(jsonb_build_array(r.d->'basis',r.d->'report',r.d#>'{categories,total}'),'["LEGACY",null,0]'::jsonb,
  'Marcador legado não presume relatório que nunca foi congelado')
from (select public.read_financial_report('2051-03-01',1)->'data' d offset 0) r;
reset role;
select lives_ok('set constraints all immediate','Relatórios mantêm o grafo original dos estornos íntegro');
select * from finish();
rollback;
