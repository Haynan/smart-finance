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
    (c.credit,date '2051-02-08',2500,'IN',-2500),(c.excess_credit,date '2051-02-08',7600,'IN',-7600)) x(id,day,amount,direction,raw);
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
update refund_case set request=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate','2051-02-20','dueDate','2051-02-25','totalCents','-2500',
  'addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
update refund_case set bill=(public.save_card_bill(request,public.preview_card_bill(request)->'data',0,gen_random_uuid(),'Conferir fatura do crédito')#>>'{data,id}')::uuid;
reset role;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,date '2051-01-01',jsonb_build_object('total','10000','obligationId',obligation) from refund_case;
update refund_case c set history=jsonb_build_array(
  (select to_jsonb(o) from private.obligations o where o.id=c.obligation),
  (select to_jsonb(i) from private.card_bill_items i where i.id=c.item),
  (select to_jsonb(b) from private.card_bills b where b.id=c.prior_bill),
  (select jsonb_agg(to_jsonb(o) order by o.position) from private.obligation_components o where o.obligation_id=c.obligation),
  (select to_jsonb(f) from public.period_closures f where f.household_id=c.household_id and f.period=date '2051-01-01'),
  (select count(*) from private.payments p where p.household_id=c.household_id),
  (select count(*) from private.settlement_postings p where p.household_id=c.household_id));

set local role authenticated;
update refund_case set request=jsonb_build_object('kind','REFUND','billId',bill,'billVersion',1,'postingDate','2051-02-08',
  'transactionId',credit,'transactionVersion',1,'itemId',null,'originals',jsonb_build_array(jsonb_build_object('itemId',item,'cents','2500')));
select has_function('public','preview_card_bill_adjustment',array['jsonb'],'US-06-04 expõe prévia específica');
select has_function('public','record_card_bill_adjustment',array['jsonb','jsonb','integer','uuid','text'],'US-06-04 confirma por CAS e replay');
select is(public.preview_card_bill_adjustment(request||'{"originals":[]}'::jsonb)->>'code','VALIDATION_ERROR','Estorno sem original permanece em revisão') from refund_case;
select is(public.preview_card_bill_adjustment(request||'{"postingDate":"2051-01-15"}'::jsonb)->>'code','PERIOD_CLOSED','Ajuste exige destino em competência aberta') from refund_case;
update refund_case set preview=public.preview_card_bill_adjustment(request);
select is(preview->>'ok','true','CT-36 permite ajuste no aberto referenciando compra fechada') from refund_case;
select is(preview#>>'{data,amountCents}','2500','Magnitude do estorno é derivada do crédito verificável') from refund_case;
select is(preview#>'{data,effect,originals,0,shares}','["-1500","-1000"]'::jsonb,'Estorno usa os shares líquidos da compra original') from refund_case;
select is((select jsonb_agg(x->'cents' order by n) from jsonb_array_elements(preview#>'{data,effect,originals,0,components}') with ordinality e(x,n)),
  '["-2500","-250","250"]'::jsonb,'SQL preserva composição e recompõe a fração do desconto') from refund_case;
select is(preview#>>'{data,effect,creditReviewCents}','0','Compra descoberta reduz o devido sem antecipar crédito') from refund_case;
select is(public.record_card_bill_adjustment(request,preview->'data'||'{"amountCents":"1"}',1,key,'Confirmar devolução do cartão')->>'code',
  'VERSION_CONFLICT','Prévia adulterada não grava o ajuste') from refund_case;
update refund_case set receipt=public.record_card_bill_adjustment(request,preview->'data',1,key,'Confirmar devolução do cartão');
select is(receipt->>'ok','true','Estorno parcial aprovado é registrado uma vez') from refund_case;
select is((select c->>'knownCents' from jsonb_array_elements(public.read_monthly_plan(date '2051-01-01',1)#>'{data,categories,rows}') c
  where c->>'id'=r.category::text),'10000','US-07-04: consumo original permanece na competência fechada') from refund_case r;
select is((select c->>'knownCents' from jsonb_array_elements(public.read_monthly_plan(date '2051-02-01',1)#>'{data,categories,rows}') c
  where c->>'id'=r.category::text),'-2500','US-07-04: composição do estorno ajusta somente o orçamento do mês aberto') from refund_case r;
select is(public.record_card_bill_adjustment(request,preview->'data',1,key,'Confirmar devolução do cartão'),receipt,'Replay conserva o recibo') from refund_case;
select is((select count(*) from public.card_bill_adjustments_read a where a.bill_id=c.bill),1::bigint,'Leitor expõe a devolução vinculada') from refund_case c;
select is((select cents from public.card_bill_adjustments_read a where a.bill_id=c.bill),'-2500','Valor assinado entra na leitura financeira') from refund_case c;
select is((select needs_review from public.card_bill_adjustments_read a where a.bill_id=c.bill),false,'Evidência unchanged permanece vigente') from refund_case c;
update refund_case set request=request||jsonb_build_object('billVersion',(receipt->>'version')::integer,'transactionId',excess_credit,
  'originals',jsonb_build_array(jsonb_build_object('itemId',item,'cents','7600')));
select is(public.preview_card_bill_adjustment(request)->>'code','VALIDATION_ERROR','Limite líquido considera a devolução anterior') from refund_case;

update refund_case set request=jsonb_build_object('id',bill,'accountId',card,'importedBillId',null,'closingDate','2051-02-20','dueDate','2051-02-25',
  'totalCents','7500','addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
select is(public.save_card_bill(request,public.preview_card_bill(request)->'data',2,gen_random_uuid(),'Conferir bruto carregado e estorno')->>'ok','true',
  'Demonstrativo grava o total líquido após o estorno') from refund_case;
update refund_case set request=jsonb_build_object('kind','CARRY','billId',bill,'billVersion',3,'postingDate','2051-02-08',
  'priorBillId',prior_bill,'sourceItemId',item,'itemId',null,'cents','10000');
update refund_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>>'{data,effect,carriedCents}','10000','Carry preserva a linha bruta da fatura') from refund_case;
select is(preview#>>'{data,effect,eligibleCents}','7500','Novo destino usa saldo líquido original exatamente uma vez') from refund_case;
select is(public.record_card_bill_adjustment(request,preview->'data',3,gen_random_uuid(),'Carregar saldo antes do estorno no mesmo demonstrativo')->>'ok','true',
  'A fatura aceita saldo bruto documentado com estorno já vinculado') from refund_case;
select is((select known_items_cents from public.card_bills_read b where b.id=c.bill),'7500','Composição bruta mais estorno reproduz o total líquido') from refund_case c;
select is((select open_cents from public.card_bill_payment_targets_read t where t.bill_id=c.bill and t.obligation_id=c.obligation),'7500',
  'A capacidade da quitação não deduz o estorno pela segunda vez') from refund_case c;

reset role;
select is(jsonb_build_array(
  (select to_jsonb(o) from private.obligations o where o.id=c.obligation),
  (select to_jsonb(i) from private.card_bill_items i where i.id=c.item),
  (select to_jsonb(b) from private.card_bills b where b.id=c.prior_bill),
  (select jsonb_agg(to_jsonb(o) order by o.position) from private.obligation_components o where o.obligation_id=c.obligation),
  (select to_jsonb(f) from public.period_closures f where f.household_id=c.household_id and f.period=date '2051-01-01'),
  (select count(*) from private.payments p where p.household_id=c.household_id),
  (select count(*) from private.settlement_postings p where p.household_id=c.household_id)),history,
  'CT-36 mantém snapshots fechados, compra, fatura, pagamentos e postings intactos') from refund_case c;
update private.bank_transactions t set cents=2499,version=t.version+1 from refund_case c where t.id=c.credit;
set local role authenticated;
select is((select needs_review from public.card_bill_adjustments_read a where a.bill_id=c.bill and a.kind='REFUND'),true,'CT-56 sinaliza origem de estorno divergente') from refund_case c;
select is((select cents from public.card_bill_adjustments_read a where a.bill_id=c.bill and a.kind='REFUND'),'-2500','CT-56 preserva valor aprovado do estorno') from refund_case c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from public.card_bill_adjustments_read a where a.bill_id=c.bill),0::bigint,'Outra família não lê o ajuste') from refund_case c;
select is(public.preview_card_bill_adjustment(request)->>'code','FORBIDDEN','Outra família não usa o comando') from refund_case;
select * from finish();
rollback;
