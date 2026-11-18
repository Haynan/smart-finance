begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table adjustments_case as select household_id,id actor,gen_random_uuid() card,gen_random_uuid() purchase,gen_random_uuid() purchase2,
  gen_random_uuid() bank,gen_random_uuid() outgoing,gen_random_uuid() incoming,gen_random_uuid() credit,gen_random_uuid() next_outgoing,
  gen_random_uuid() connection,gen_random_uuid() account_ref,null::uuid transfer,null::uuid payment,null::uuid refund_bill,
  gen_random_uuid() reserved_credit,null::uuid provisional,null::uuid second_item,
  null::uuid old_bill,null::uuid new_bill,null::uuid third_bill,null::uuid old_item,null::uuid fee_item,null::uuid carried_item,
  null::jsonb request,null::jsonb preview,null::jsonb receipt,null::jsonb money_counts,null::bigint provisory_before_reverse
from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select card,household_id,'Cartão sintético de encargos '||card,'CREDIT_CARD','INDIVIDUAL',actor from adjustments_case
  union all select bank,household_id,'Banco sintético de quitação '||bank,'BANK','INDIVIDUAL',actor from adjustments_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select x.id,c.household_id,c.card,'PLUGGY',x.day::text,x.day,'Compra sintética '||x.id,x.cents,'OUT','UNCLASSIFIED','POSTED',c.actor,x.cents,'BRL'
  from adjustments_case c cross join lateral(values(c.purchase,date '2052-01-03',10000),(c.purchase2,date '2052-02-06',7000)) x(id,day,cents);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select x.id,c.household_id,x.account_id,'PLUGGY',x.day::text,x.day,'Quitação ou devolução '||x.id,x.cents,x.direction,'UNCLASSIFIED','POSTED',c.actor,-x.cents,'BRL'
  from adjustments_case c cross join lateral(values(c.outgoing,c.bank,date '2052-03-25',10000,'OUT'),
    (c.incoming,c.card,date '2052-03-25',10000,'IN'),(c.credit,c.card,date '2052-04-05',3000,'IN'),
    (c.next_outgoing,c.bank,date '2052-03-26',500,'OUT'),(c.reserved_credit,c.card,date '2052-03-27',7000,'IN')) x(id,account_id,day,cents,direction);
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor,'A','mock',gen_random_uuid(),10,true,'UPDATED' from adjustments_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select account_ref,household_id,connection,bank,'bank-carry-synthetic' from adjustments_case;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.account_ref,id::text,id,'{}' from adjustments_case c cross join lateral unnest(array[c.outgoing,c.next_outgoing]) id;
create function pg_temp.request_purchase(p_id uuid,p_period date,p_due date,p_amount text) returns jsonb language sql as $$
  select jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,'records',jsonb_build_array(jsonb_build_object('id',p_id,'version',1,
    'obligationId',null,'obligationVersion',null,'purchase',jsonb_build_object('description','Compra da fatura sintética','period',p_period,'dueDate',p_due,'total',p_amount,
    'components',jsonb_build_array(jsonb_build_object('description','Compra por A','kind','BASE','cents',p_amount,'policy',jsonb_build_object('mode','PERSONAL_A')))))));$$;
create function pg_temp.create_bill(p_card uuid,p_close date,p_due date,p_amount text,p_items jsonb) returns uuid language plpgsql as $$
declare request jsonb;
begin
  request:=jsonb_build_object('id',null,'accountId',p_card,'importedBillId',null,'closingDate',p_close,'dueDate',p_due,'totalCents',p_amount,
    'addItems',p_items,'removeItemIds','[]'::jsonb);
  return (public.save_card_bill(request,public.preview_card_bill(request)->'data',0,gen_random_uuid(),'Conferir demonstrativo sintético')#>>'{data,id}')::uuid;
end;$$;
grant select,update on adjustments_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update adjustments_case set request=pg_temp.request_purchase(purchase,'2052-01-01','2052-01-25','10000');
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),'Aprovar compra da fatura anterior')->>'ok','true','Compra anterior tem obrigação') from adjustments_case;
update adjustments_case set request=pg_temp.request_purchase(purchase2,'2052-02-01','2052-02-25','7000');
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),'Aprovar compra da fatura seguinte')->>'ok','true','Outra compra tem sua própria obrigação') from adjustments_case;
update adjustments_case set old_bill=pg_temp.create_bill(card,'2052-01-20','2052-01-25','10000',
  jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',purchase,'transactionVersion',2)));
update adjustments_case set new_bill=pg_temp.create_bill(card,'2052-02-20','2052-02-25','17500',
  jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',purchase2,'transactionVersion',2),
    jsonb_build_object('kind','ADJUSTMENT','description','Juros informados','cents','500','importedChargeId',null)));
update adjustments_case set third_bill=pg_temp.create_bill(card,'2052-03-20','2052-03-25','10000','[]'::jsonb);
update adjustments_case c set old_item=i.id from public.card_bill_items_read i where i.transaction_id=c.purchase and i.bill_id=c.old_bill;
update adjustments_case c set second_item=i.id from public.card_bill_items_read i where i.transaction_id=c.purchase2 and i.bill_id=c.new_bill;
update adjustments_case c set fee_item=i.id from public.card_bill_items_read i where i.bill_id=c.new_bill and i.kind='ADJUSTMENT';
select ok(old_bill is not null and new_bill is not null and third_bill is not null and old_item is not null and fee_item is not null,'Faturas e evidências sintéticas prontas') from adjustments_case;
reset role;
update adjustments_case c set money_counts=jsonb_build_array((select count(*) from private.obligations o where o.household_id=c.household_id),
  (select count(*) from private.payments p where p.household_id=c.household_id),(select count(*) from private.settlement_postings p where p.household_id=c.household_id));
set local role authenticated;
update adjustments_case set request=jsonb_build_object('kind','FEE','billId',new_bill,'billVersion',1,'postingDate','2052-02-08',
  'itemId',fee_item,'categoryId',null,'responsibility','{"mode":"PERSONAL_B"}'::jsonb);
update adjustments_case set preview=public.preview_card_bill_adjustment(request);
select is(preview->>'ok','true','Prévia identifica o encargo informado e a responsabilidade acordada') from adjustments_case;
select is(preview#>'{data,effect,shares}','["0","500"]'::jsonb,'Titular do cartão não substitui política explícita') from adjustments_case;
update adjustments_case set receipt=public.record_card_bill_adjustment(request,preview->'data',1,gen_random_uuid(),'Confirmar juros informados para B');
select is(receipt->>'ok','true','Confirmação cria obrigação FEE independente') from adjustments_case;
select is((select known_items_cents from public.card_bills_read b where b.id=c.new_bill),'7500','Promover o registro de juros não repete sua linha na fatura') from adjustments_case c;
select is((select count(*) from public.card_bill_payment_targets_read t where t.bill_id=c.new_bill and t.item_id=c.fee_item and t.obligation_id is not null),
  1::bigint,'Encargo confirmado fica elegível para a quitação efetiva') from adjustments_case c;
select is(public.preview_card_bill_adjustment(request||jsonb_build_object('billVersion',(receipt->>'version')::integer))->>'ok','false','Mesma evidência não pode criar outro encargo') from adjustments_case;
reset role;
select is((select count(*) from private.obligations o where o.household_id=c.household_id),(c.money_counts->>0)::bigint+1,'Encargo é a única nova obrigação') from adjustments_case c;
insert into public.period_closures(household_id,period,snapshot) select household_id,date '2052-01-01',jsonb_build_object('billId',old_bill,'total','10000') from adjustments_case;
set local role authenticated;
update adjustments_case set request=jsonb_build_object('kind','CARRY','billId',new_bill,'billVersion',(receipt->>'version')::integer,'postingDate','2052-02-08',
  'priorBillId',old_bill,'sourceItemId',old_item,'itemId',null,'cents','10000');
select is(public.preview_card_bill_adjustment(request||'{"cents":"10001"}'::jsonb)->>'code','VALIDATION_ERROR','Não carregar acima da dívida anterior') from adjustments_case;
update adjustments_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>>'{data,effect,eligibleCents}','10000','Saldo carregado usa capacidade da obrigação original') from adjustments_case;
select is(preview#>>'{data,effect,originItemId}',old_item::text,'O destino mantém referência à origem física') from adjustments_case;
update adjustments_case set receipt=public.record_card_bill_adjustment(request,preview->'data',(request->>'billVersion')::integer,gen_random_uuid(),'Carregar saldo anterior comprovado');
select is(receipt->>'ok','true','Saldo anterior fechado pode ser referenciado') from adjustments_case;
update adjustments_case c set carried_item=a.item_id from public.card_bill_adjustments_read a where a.bill_id=c.new_bill and a.kind='CARRY';
select is((select known_items_cents from public.card_bills_read b where b.id=c.new_bill),'17500','Cobertura inclui uma vez o saldo carregado e o encargo') from adjustments_case c;
select is((select open_cents from public.card_bill_payment_targets_read t where t.bill_id=c.old_bill and t.item_id=c.old_item),'0','Saldo deixado no destino perde capacidade acionável no predecessor') from adjustments_case c;
select is((select open_cents from public.card_bill_payment_targets_read t where t.bill_id=c.new_bill and t.item_id=c.carried_item),'10000','Destino permite quitar a origem uma única vez') from adjustments_case c;
select is((select t.obligation_id from public.card_bill_payment_targets_read t where t.bill_id=c.new_bill and t.item_id=c.carried_item),
  (select i.obligation_id from public.card_bill_items_read i where i.id=c.old_item),'Saldo carregado aponta ao mesmo devido') from adjustments_case c;
update adjustments_case set request=jsonb_build_object('kind','CARRY','billId',third_bill,'billVersion',1,'postingDate','2052-03-08',
  'priorBillId',new_bill,'sourceItemId',carried_item,'itemId',null,'cents','10000');
update adjustments_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>>'{data,effect,originItemId}',old_item::text,'Carry sucessivo resolve a origem sem repetir a compra') from adjustments_case;
select is(public.record_card_bill_adjustment(request,preview->'data',1,gen_random_uuid(),'Transportar a mesma referência ao próximo ciclo')->>'ok','true',
  'Terceira fatura recebe o saldo ainda aberto da primeira') from adjustments_case;
reset role;
select is(jsonb_build_array((select count(*) from private.obligations o where o.household_id=c.household_id),
  (select count(*) from private.payments p where p.household_id=c.household_id),(select count(*) from private.settlement_postings p where p.household_id=c.household_id)),
  jsonb_build_array((c.money_counts->>0)::bigint+1,c.money_counts->1,c.money_counts->2),'Encargo cria um único devido e carry preserva consumo, desembolso e postings') from adjustments_case c;
set local role authenticated;
update adjustments_case set request=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',outgoing,'version',1),
  'incoming',jsonb_build_object('id',incoming,'version',1),'fromMemberId',null,'toMemberId',null);
update adjustments_case set transfer=(public.save_transfer_link(request,public.preview_transfer_link(request)->'data',0,gen_random_uuid(),'Vincular a saída que paga o saldo')#>>'{data,id}')::uuid;
update adjustments_case set request=jsonb_build_object('operation','RECORD','billId',third_bill,'billVersion',2,'transferId',transfer,'transferVersion',1,
  'paymentId',null,'paymentVersion',0,'postingDate','2052-03-25','confirmed',true,'contributions','["10000","0"]'::jsonb,
  'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
update adjustments_case set preview=public.preview_card_bill_payment(request);
select is(preview->>'ok','true','Pagamento real no destino pode usar a referência transportada') from adjustments_case;
select is(preview#>>'{data,allocations,0,obligationId}',(select obligation_id::text from public.card_bill_items_read i where i.id=c.old_item),
  'Quitação do destino financia a obrigação original') from adjustments_case c;
update adjustments_case set receipt=public.record_card_bill_payment(request,preview->'data',0,gen_random_uuid(),'Pagar o saldo no demonstrativo atual');
update adjustments_case set payment=(receipt#>>'{data,id}')::uuid;
select ok(payment is not null,'Um desembolso confirma a alocação transportada') from adjustments_case;
select is((select open_cents from public.card_bill_payment_states_read s where s.bill_id=c.third_bill),'0','Última fatura está quitada') from adjustments_case c;
select is((select count(*) from public.settlement_postings_read s where s.payment_id=c.payment),2::bigint,'Apenas a quitação gera seus dois postings') from adjustments_case c;
update adjustments_case set request=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',next_outgoing,'version',1),
  'incoming',null,'fromMemberId',null,'toMemberId',null);
update adjustments_case set transfer=(public.save_transfer_link(request,public.preview_transfer_link(request)->'data',0,gen_random_uuid(),'Vincular quitação sem saldo carregado')#>>'{data,id}')::uuid;
update adjustments_case set request=jsonb_build_object('operation','RECORD','billId',new_bill,'billVersion',3,'transferId',transfer,'transferVersion',1,
  'paymentId',null,'paymentVersion',0,'postingDate','2052-03-26','confirmed',true,'contributions','["500","0"]'::jsonb,
  'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
update adjustments_case set preview=public.preview_card_bill_payment(request);
select is(preview#>>'{data,before,openCents}','7500','Predecessor mostra apenas a dívida que permaneceu nele') from adjustments_case;
select is(preview#>>'{data,after,openCents}','7000','Prévia não reintroduz o saldo já carregado ao aplicar a nova saída') from adjustments_case;
update adjustments_case set request=request||'{"confirmed":false}'::jsonb;
update adjustments_case set provisional=(public.record_card_bill_payment(request,public.preview_card_bill_payment(request)->'data',0,gen_random_uuid(),
  'Reservar sem confirmar pagamento na fatura anterior')#>>'{data,id}')::uuid;
select ok(provisional is not null,'O relato provisório cria uma reserva com participação nas duas obrigações') from adjustments_case;
update adjustments_case set request=jsonb_build_object('kind','REFUND','billId',new_bill,'billVersion',3,'postingDate','2052-03-27',
  'transactionId',reserved_credit,'transactionVersion',1,'itemId',null,'originals',jsonb_build_array(jsonb_build_object('itemId',second_item,'cents','7000')));
update adjustments_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>>'{data,effect,creditReviewCents}','0','Reserva provisória deslocada não vira crédito confirmado') from adjustments_case;
select is(public.record_card_bill_adjustment(request,preview->'data',3,gen_random_uuid(),'Cancelar compra ainda provisória')->>'ok','true',
  'O estorno pode retirar totalmente a capacidade de um alvo apenas reservado') from adjustments_case;
select is((select jsonb_build_array(a.cents,a.projected_cents,a.financed_a,a.financed_b) from public.payment_allocations_read a
  where a.payment_id=c.provisional and a.card_bill_item_id=c.second_item),'["467","0","0","0"]'::jsonb,
  'Snapshot provisório preservado e projeção retorna par zero para capacidade retirada') from adjustments_case c;
select is((select pending_cents from public.card_bill_payment_states_read s where s.bill_id=c.new_bill),'467',
  'Relato deslocado aparece no montante pendente do acerto') from adjustments_case c;
select is((select sum(s.provisional::bigint)::text from public.settlement_balances_read s where s.household_id=c.household_id),'0',
  'Projeções de contribuição e responsabilidade continuam bilaterais') from adjustments_case c;
update adjustments_case c set provisory_before_reverse=(select s.provisional::bigint from public.settlement_balances_read s
  where s.household_id=c.household_id and s.member_id=c.actor);
update adjustments_case set preview=public.preview_payment_reversal(provisional,'2052-03-28',1);
select is(preview#>'{data,provisionalDelta}','["-33","33"]'::jsonb,
  'Reverter reserva deslocada retira somente a parte ainda aplicada e mantém soma zero') from adjustments_case;
select is(preview#>>'{data,cardContext,billId}',new_bill::text,'Prévia preserva o contexto histórico da versão aplicada') from adjustments_case;
select is(public.reverse_payment(provisional,'2052-03-28',1,gen_random_uuid(),'Retirar provisório após o estorno',preview->'data')->>'ok',
  'true','A reversão efetiva usa a mesma prévia bilateral') from adjustments_case;
select is((select s.provisional::bigint from public.settlement_balances_read s where s.household_id=c.household_id and s.member_id=c.actor)-c.provisory_before_reverse,-33::bigint,
  'Saldo provisório real diminui exatamente o valor mostrado na prévia') from adjustments_case c;
update adjustments_case set refund_bill=pg_temp.create_bill(card,'2052-04-20','2052-04-25','-3000','[]'::jsonb);
update adjustments_case set request=jsonb_build_object('kind','REFUND','billId',refund_bill,'billVersion',1,'postingDate','2052-04-05',
  'transactionId',credit,'transactionVersion',1,'itemId',null,'originals',jsonb_build_array(jsonb_build_object('itemId',old_item,'cents','3000')));
update adjustments_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>>'{data,effect,creditReviewCents}','3000','Crédito de compra totalmente financiada permanece em revisão') from adjustments_case;
select is(preview#>>'{data,effect,unpaidReductionCents}','0','Estorno após quitação não inventa saldo antes descoberto') from adjustments_case;
select is(preview#>'{data,effect,originals,0,dueBefore}','["0","0"]'::jsonb,'Prévia conserva saldo já descoberto antes da devolução') from adjustments_case;
select is(preview#>'{data,effect,originals,0,dueAfter}','["0","0"]'::jsonb,'Prévia mantém separado o crédito da variação de saldo a pagar') from adjustments_case;
update adjustments_case set receipt=public.record_card_bill_adjustment(request,preview->'data',1,gen_random_uuid(),'Registrar crédito da compra já paga');
select is(receipt->>'ok','true','Estorno vinculado registra efeito sem novo pagamento') from adjustments_case;
select is((select review_reason from public.card_bill_adjustments_read a where a.bill_id=c.refund_bill),'CREDIT_PENDING','Pendência não presume recebedor ou compensação') from adjustments_case c;
select is((select count(*) from public.settlement_postings_read s where s.payment_id=c.payment),2::bigint,'Estorno conserva os postings históricos do desembolso') from adjustments_case c;
reset role;
select lives_ok('set constraints all immediate','Constraints financeiras passam na transação');
select * from finish();
rollback;
