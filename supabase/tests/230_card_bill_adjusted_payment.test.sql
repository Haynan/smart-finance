begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table adjusted_payment_case as select household_id,id actor,gen_random_uuid() card,gen_random_uuid() bank,
  gen_random_uuid() purchase,gen_random_uuid() credit_a,gen_random_uuid() credit_b,gen_random_uuid() out_a,gen_random_uuid() in_a,
  gen_random_uuid() out_b,gen_random_uuid() in_b,gen_random_uuid() connection,gen_random_uuid() account_ref,
  gen_random_uuid() out_c,gen_random_uuid() credit_c,null::uuid provision,
  null::uuid bill,null::uuid item,null::uuid payment_a,null::uuid payment_b,null::uuid transfer,
  null::jsonb request,null::jsonb preview,null::jsonb receipt,null::bigint provisory_before_reverse
from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select x.id,c.household_id,'Conta de ajuste sintético '||x.id,x.kind,'INDIVIDUAL',c.actor
from adjusted_payment_case c cross join lateral(values(c.card,'CREDIT_CARD'),(c.bank,'BANK')) x(id,kind);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
select x.id,c.household_id,x.account_id,'PLUGGY',x.day::text,x.day,'Movimento sintético '||x.id,x.cents,x.direction,'UNCLASSIFIED','POSTED',c.actor,x.raw,'BRL'
from adjusted_payment_case c cross join lateral(values(c.purchase,c.card,date '2053-01-03',6,'OUT',6),
  (c.credit_a,c.card,date '2053-01-05',2,'IN',-2),(c.credit_b,c.card,date '2053-01-10',1,'IN',-1),
  (c.out_a,c.bank,date '2053-01-08',2,'OUT',-2),(c.in_a,c.card,date '2053-01-08',2,'IN',-2),
  (c.out_b,c.bank,date '2053-01-14',1,'OUT',-1),(c.in_b,c.card,date '2053-01-14',1,'IN',-1),
  (c.out_c,c.bank,date '2053-01-17',1,'OUT',-1),(c.credit_c,c.card,date '2053-01-18',1,'IN',-1)) x(id,account_id,day,cents,direction,raw);
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
select connection,household_id,actor,'A','mock',gen_random_uuid(),10,true,'UPDATED' from adjusted_payment_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
select account_ref,household_id,connection,bank,'bank-refund-current-synthetic' from adjusted_payment_case;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
select c.household_id,c.account_ref,id::text,id,'{}' from adjusted_payment_case c cross join lateral unnest(array[c.out_a,c.out_b]) id;

create function pg_temp.link_payment(p_out uuid,p_in uuid) returns uuid language plpgsql as $$
declare q jsonb;
begin
  q:=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',p_out,'version',1),
    'incoming',jsonb_build_object('id',p_in,'version',1),'fromMemberId',null,'toMemberId',null);
  return (public.save_transfer_link(q,public.preview_transfer_link(q)->'data',0,gen_random_uuid(),'Vincular quitação parcial do cartão')#>>'{data,id}')::uuid;
end;$$;
create function pg_temp.payment_request(p_bill uuid,p_version integer,p_transfer uuid,p_day date,p_cents text) returns jsonb language sql as $$
  select jsonb_build_object('operation','RECORD','billId',p_bill,'billVersion',p_version,'transferId',p_transfer,'transferVersion',1,
    'paymentId',null,'paymentVersion',0,'postingDate',p_day,'confirmed',true,'contributions',jsonb_build_array(p_cents,'0'),
    'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);$$;
create function pg_temp.refund_request(p_bill uuid,p_version integer,p_transaction uuid,p_day date,p_item uuid,p_cents text) returns jsonb language sql as $$
  select jsonb_build_object('kind','REFUND','billId',p_bill,'billVersion',p_version,'postingDate',p_day,'transactionId',p_transaction,
    'transactionVersion',1,'itemId',null,'originals',jsonb_build_array(jsonb_build_object('itemId',p_item,'cents',p_cents)));$$;

grant select,update on adjusted_payment_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update adjusted_payment_case set request=jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,'records',jsonb_build_array(jsonb_build_object(
  'id',purchase,'version',1,'obligationId',null,'obligationVersion',null,'purchase',
  '{"description":"Compra de seis centavos","period":"2053-01-01","dueDate":"2053-01-25","total":"6","components":[
    {"description":"Base original","kind":"BASE","cents":"6","policy":{"mode":"CUSTOM_AMOUNT","amounts":["1","5"]}}]}'::jsonb)));
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),'Aprovar compra de seis centavos')->>'ok',
  'true','Responsabilidade original aprovada em [1,5]') from adjusted_payment_case;
update adjusted_payment_case set request=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate','2053-01-20','dueDate','2053-01-25',
  'totalCents','4','addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',purchase,'transactionVersion',2)),'removeItemIds','[]'::jsonb);
update adjusted_payment_case set bill=(public.save_card_bill(request,public.preview_card_bill(request)->'data',0,gen_random_uuid(),'Registrar demonstrativo com crédito')#>>'{data,id}')::uuid;
update adjusted_payment_case c set item=i.id from public.card_bill_items_read i where i.bill_id=c.bill and i.transaction_id=c.purchase;
update adjusted_payment_case set request=pg_temp.refund_request(bill,1,credit_a,'2053-01-05',item,'2');
select is(public.record_card_bill_adjustment(request,public.preview_card_bill_adjustment(request)->'data',1,gen_random_uuid(),'Registrar primeiro estorno')->>'ok',
  'true','Primeiro estorno reduz a segunda responsabilidade e preserva A') from adjusted_payment_case;
update adjusted_payment_case set transfer=pg_temp.link_payment(out_a,in_a);
update adjusted_payment_case set request=pg_temp.payment_request(bill,2,transfer,'2053-01-08','2');
update adjusted_payment_case set preview=public.preview_card_bill_payment(request);
select is(preview#>'{data,allocations,0,financed}','["1","1"]'::jsonb,'Primeiro pagamento tem centavo residual financiado de A') from adjusted_payment_case;
update adjusted_payment_case set payment_a=(public.record_card_bill_payment(request,preview->'data',0,gen_random_uuid(),'Quitar parte do saldo líquido inicial')#>>'{data,id}')::uuid;
select ok(payment_a is not null,'Pagamento real inicial ficou confirmado') from adjusted_payment_case;
update adjusted_payment_case set request=pg_temp.refund_request(bill,2,credit_b,'2053-01-10',item,'1');
update adjusted_payment_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>'{data,effect,originals,0,approvedDueAfter}','["0","3"]'::jsonb,'Segundo estorno zera somente o devido aprovado de A') from adjusted_payment_case;
select is(preview#>'{data,effect,originals,0,dueAfter}','["0","2"]'::jsonb,'Há saldo de B em aberto apesar do crédito de A') from adjusted_payment_case;
select is(preview#>>'{data,effect,creditReviewCents}','1','Crédito de A preserva atribuição sem compensar B automaticamente') from adjusted_payment_case;
select is(public.record_card_bill_adjustment(request,preview->'data',2,gen_random_uuid(),'Registrar estorno que afeta valor já pago')->>'ok',
  'true','Segundo estorno não altera a aplicação de dois centavos') from adjusted_payment_case;
update adjusted_payment_case set request=jsonb_build_object('id',bill,'accountId',card,'importedBillId',null,'closingDate','2053-01-20','dueDate','2053-01-25',
  'totalCents','3','addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
select is(public.save_card_bill(request,public.preview_card_bill(request)->'data',3,gen_random_uuid(),'Conferir novo total do demonstrativo')->>'ok',
  'true','O novo total do cartão desconta exatamente o estorno') from adjusted_payment_case;
update adjusted_payment_case set transfer=pg_temp.link_payment(out_b,in_b);
update adjusted_payment_case set request=pg_temp.payment_request(bill,4,transfer,'2053-01-14','1');
update adjusted_payment_case set preview=public.preview_card_bill_payment(request);
select is(preview#>'{data,allocations,0,financed}','["0","1"]'::jsonb,
  'Soma a responsabilidade nova de B após separar o sobre-financiamento histórico de A') from adjusted_payment_case;
update adjusted_payment_case set payment_b=(public.record_card_bill_payment(request,preview->'data',0,gen_random_uuid(),'Aplicar novo pagamento exclusivamente a B')#>>'{data,id}')::uuid;
select ok(payment_b is not null,'O último saldo externo pode ser pago mesmo com crédito em revisão') from adjusted_payment_case;
select is((select financed_a from public.payment_allocations_read a where a.payment_id=c.payment_a),'1','Alocação histórica de A continua íntegra') from adjusted_payment_case c;
select is((select pending_cents from public.card_bill_adjustments_read a where a.bill_id=c.bill and a.source_transaction_id=c.credit_b),'1',
  'A pendência do crédito de A permanece explicitamente separada') from adjusted_payment_case c;
update adjusted_payment_case set request=jsonb_build_object('id',bill,'accountId',card,'importedBillId',null,'closingDate','2053-01-20','dueDate','2053-01-25',
  'totalCents','4','addItems','[{"kind":"ADJUSTMENT","description":"Diferença de cobertura conferida","cents":"1","importedChargeId":null}]'::jsonb,'removeItemIds','[]'::jsonb);
select is(public.save_card_bill(request,public.preview_card_bill(request)->'data',4,gen_random_uuid(),'Registrar variação de cobertura')->>'ok',
  'true','Demonstrativo contém um centavo adicional fora da compra ajustada') from adjusted_payment_case;
update adjusted_payment_case set request=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',out_c,'version',1),
  'incoming',null,'fromMemberId',null,'toMemberId',null);
update adjusted_payment_case set transfer=(public.save_transfer_link(request,public.preview_transfer_link(request)->'data',0,gen_random_uuid(),'Identificar reserva bancária')#>>'{data,id}')::uuid;
update adjusted_payment_case set request=pg_temp.payment_request(bill,5,transfer,'2053-01-17','1')||jsonb_build_object('confirmed',false,
  'distribution',jsonb_build_object('mode','EXPLICIT','targets',jsonb_build_array(jsonb_build_object('itemId',item,'cents','1'))));
update adjusted_payment_case set provision=(public.record_card_bill_payment(request,public.preview_card_bill_payment(request)->'data',0,gen_random_uuid(),
  'Reservar o centavo ainda descoberto')#>>'{data,id}')::uuid;
select ok(provision is not null,'Existe reserva na mesma obrigação que um pagamento confirmado') from adjusted_payment_case;
update adjusted_payment_case set request=pg_temp.refund_request(bill,5,credit_c,'2053-01-18',item,'1');
select is(public.record_card_bill_adjustment(request,public.preview_card_bill_adjustment(request)->'data',5,gen_random_uuid(),'Reduzir o saldo reservado')->>'ok',
  'true','Novo estorno desloca o financiamento provisório') from adjusted_payment_case;
select is((select a.projected_cents from public.payment_allocations_read a where a.payment_id=c.provision),'0','Reserva totalmente deslocada tem projeção zero') from adjusted_payment_case c;
update adjusted_payment_case c set provisory_before_reverse=(select s.provisional::bigint from public.settlement_balances_read s
  where s.household_id=c.household_id and s.member_id=c.actor);
update adjusted_payment_case set preview=public.preview_payment_reversal(payment_b,'2053-01-19',1);
select is(preview#>'{data,confirmedDelta}','["-1","1"]'::jsonb,'Inverso confirmado permanece o exato oposto do APPLY') from adjusted_payment_case;
select is(preview#>'{data,provisionalDelta}','["1","-1"]'::jsonb,
  'Ao liberar capacidade, a reversão confirmada restaura aplicação e financiamento provisórios em conjunto') from adjusted_payment_case;
select is(public.reverse_payment(payment_b,'2053-01-19',1,gen_random_uuid(),'Reabrir capacidade da reserva',preview->'data')->>'ok',
  'true','Reversão confirmada libera a capacidade mostrada na prévia') from adjusted_payment_case;
select is((select s.provisional::bigint from public.settlement_balances_read s where s.household_id=c.household_id and s.member_id=c.actor)-c.provisory_before_reverse,1::bigint,
  'O acerto provisório real aumenta um centavo após reverter o confirmado') from adjusted_payment_case c;
select lives_ok('set constraints all immediate','A integração mantém as restrições das gerações de quitação');
select * from finish();
rollback;
