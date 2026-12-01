begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('private','allocate_card_bill_payment',array['bigint','bigint[]','bigint[]'],'US-06-03: distribuição cumulativa dos saldos da fatura');
select is(private.allocate_card_bill_payment(1,array[1500,1500,900,500,500,200]::bigint[],array[7,7,4,3,3,1]::bigint[]),
  array[1,0,0,0,0,0]::bigint[],'Alabama: somente o novo centavo é distribuído mesmo quando dois alvos cumulativos encolhem');
select is(private.allocate_card_bill_payment(60,array[20,100]::bigint[],array[0,0]::bigint[]),
  array[10,50]::bigint[],'Override anterior 80/0 reinicia base sobre saldos 20/100');
select is(private.allocate_card_bill_payment(999999999999999,array[500000000000000,499999999999999]::bigint[],array[0,0]::bigint[]),
  array[500000000000000,499999999999999]::bigint[],'Capacidades máximas e multiplicação conservam centavos exatos');
select is(private.allocate_card_bill_payment(1,array_fill(1::bigint,array[101]),array_fill(0::bigint,array[101])),
  array_prepend(1::bigint,array_fill(0::bigint,array[100])),'Mais de 100 alvos mantêm desempate estável pela ordem da base inteira');
select throws_ok($$select private.allocate_card_bill_payment(21,array[20,100]::bigint[],array[10,90]::bigint[])$$,'22023',null,'Excesso não financia acima do saldo');
select throws_ok($$select private.allocate_card_bill_payment(1,array[1,-2]::bigint[],array[0,0]::bigint[])$$,'22023',null,'Ajustes negativos não viram pesos por valor absoluto');
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table multi_case as select household_id,id as actor,gen_random_uuid() as cash,gen_random_uuid() as bank,gen_random_uuid() as card,
  gen_random_uuid() as first_tx,gen_random_uuid() as next_tx,gen_random_uuid() as cash_80,gen_random_uuid() as cash_60,gen_random_uuid() as bank_60,gen_random_uuid() as physical,gen_random_uuid() as connection,gen_random_uuid() as alias,gen_random_uuid() as candidate,gen_random_uuid() as bank_key,
  null::uuid as obligation,null::uuid as bill,null::uuid as first_item,null::uuid as next_item,null::uuid as link_80,null::uuid as link_60,
  null::uuid as link_bank,null::uuid as bank_payment,null::jsonb as request,null::jsonb as preview,null::jsonb as result
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select a.id,c.household_id,'Conta de alocação '||a.id,a.kind,'INDIVIDUAL',c.actor from multi_case c cross join lateral(values(c.cash,'CASH'),(c.bank,'BANK'),(c.card,'CREDIT_CARD'))a(id,kind);
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by)
  select t.id,c.household_id,t.account,'2056-04-02','2056-04-02','Transação da distribuição '||t.id,t.cents,'OUT','UNCLASSIFIED','PENDING',c.actor
  from multi_case c cross join lateral(values(c.first_tx,c.card,100),(c.next_tx,c.card,100),(c.cash_80,c.cash,80),(c.cash_60,c.cash,60),(c.bank_60,c.bank,60))t(id,account,cents);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
 select physical,household_id,bank,'PLUGGY','2056-04-02','2056-04-02','Débito físico em processamento',60,'OUT','UNCLASSIFIED','PENDING',actor,-60,'BRL' from multi_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
 select connection,household_id,actor,'A','mock',gen_random_uuid(),10,true,'UPDATED' from multi_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
 select alias,household_id,connection,bank,'synthetic-card-proof' from multi_case;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
 select household_id,alias,'proof',physical,'{}' from multi_case;
insert into private.duplicate_candidates(id,household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
 select candidate,household_id,bank,least(bank_60,physical),greatest(bank_60,physical),'ATTRIBUTES' from multi_case;
grant select,update on multi_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update multi_case set request=jsonb_build_object('candidateId',candidate,'first',jsonb_build_object('id',least(bank_60,physical),'version',1),
  'second',jsonb_build_object('id',greatest(bank_60,physical),'version',1),'effectiveFirst',jsonb_build_object('id',least(bank_60,physical),'version',1),
  'effectiveSecond',jsonb_build_object('id',greatest(bank_60,physical),'version',1),'canonicalId',bank_60);
select is(public.merge_duplicate_transactions(request,public.preview_duplicate_merge(request)->'data',1,gen_random_uuid(),'Preservar manual como canônico deste débito')->>'ok',
 'true','Evidência externa PENDING pertence ao grupo do débito manual') from multi_case;
update multi_case set request='{"description":"Compra comum de dois itens","period":"2056-04-01","dueDate":"2056-04-15","total":"200","components":[{"description":"Compra","kind":"BASE","cents":"200","policy":{"mode":"HALF"}}]}';
update multi_case set obligation=(public.create_commitment(request,public.preview_commitment(request)->'data',0,gen_random_uuid(),'Aprovar compra comum')#>>'{data,id}')::uuid;
update multi_case set request=jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,'records',
  (select jsonb_agg(jsonb_build_object('id',x,'version',1,'obligationId',obligation,'obligationVersion',1,'purchase',null)) from unnest(array[first_tx,next_tx]) x));
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),'Vincular dois itens à compra')->>'ok','true','Dois itens identificam a mesma obrigação sem duplicar o gasto') from multi_case;
update multi_case set request=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate',null,'dueDate',null,'totalCents','200','removeItemIds','[]'::jsonb,
  'addItems',(select jsonb_agg(jsonb_build_object('kind','TRANSACTION','transactionId',x,'transactionVersion',2)) from unnest(array[first_tx,next_tx]) x));
update multi_case set bill=(public.save_card_bill(request,public.preview_card_bill(request)->'data',0,gen_random_uuid(),'Conferir os dois itens')#>>'{data,id}')::uuid;
update multi_case c set first_item=(select id from public.card_bill_items_read where bill_id=c.bill and transaction_id=c.first_tx),
  next_item=(select id from public.card_bill_items_read where bill_id=c.bill and transaction_id=c.next_tx);
create function pg_temp.card_link(p_id uuid) returns uuid language sql as $$
  with input as (select jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',p_id,'version',(select version from public.transfer_transactions_read where id=p_id)),
    'incoming',null,'fromMemberId',null,'toMemberId',null) q)
  select (public.save_transfer_link(q,public.preview_transfer_link(q)->'data',0,gen_random_uuid(),'Confirmar débito da fatura')#>>'{data,id}')::uuid from input;$$;
update multi_case set link_80=pg_temp.card_link(cash_80),link_60=pg_temp.card_link(cash_60),link_bank=pg_temp.card_link(bank_60);
-- Ambos os itens têm a mesma obrigação. Um centavo já financiado no item posterior precisa participar do rateio do item anterior.
reset role;
create temp table gap_case as select c.household_id,c.bill,c.cash,c.actor,gen_random_uuid() as outgoing,
  (array_agg(t.item_id order by t.seq))[1] as earlier,(array_agg(t.item_id order by t.seq))[2] as later,
  null::uuid as transfer,null::uuid as payment,null::jsonb as request,null::jsonb as preview
  from multi_case c cross join lateral private.card_bill_payment_targets(c.household_id,c.bill) with ordinality t(item_id,description,capacity,used,available,obligation_id,obligation_version,purchase,reason,basis,seq)
  where t.item_id is not null group by c.household_id,c.bill,c.cash,c.actor;
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by)
  select outgoing,household_id,cash,'2056-04-02','2056-04-02','Cobertura em revisão',2,'OUT','UNCLASSIFIED','PENDING',actor from gap_case;
grant select,update on gap_case to authenticated;
set local role authenticated;
update gap_case set transfer=pg_temp.card_link(outgoing);
update gap_case set request=jsonb_build_object('operation','RECORD','billId',bill,'billVersion',1,'transferId',transfer,'transferVersion',1,'paymentId',null,'paymentVersion',0,
  'postingDate','2056-04-02','confirmed',false,'contributions','["2","0"]'::jsonb,'distribution',jsonb_build_object('mode','EXPLICIT','targets',
  jsonb_build_array(jsonb_build_object('itemId',later,'cents','1'),jsonb_build_object('itemId',null,'cents','1'))));
update gap_case set payment=(public.record_card_bill_payment(request,public.preview_card_bill_payment(request)->'data',0,gen_random_uuid(),'Uma aplicação e uma pendência')#>>'{data,id}')::uuid;
update gap_case set request=request||jsonb_build_object('paymentId',payment,'paymentVersion',1);
update gap_case set preview=public.preview_card_bill_payment(request||jsonb_build_object('operation','REVIEW_PENDING','distribution',
  jsonb_build_object('mode','EXPLICIT','targets',jsonb_build_array(jsonb_build_object('itemId',earlier,'cents','1')))));
select is(preview->>'code','VALIDATION_ERROR','Uma reserva provisória tem alvo elegível, mas precisa de promoção por RECORD antes de revisar') from gap_case;
update gap_case set request=request||'{"confirmed":true}';
update gap_case set preview=public.preview_card_bill_payment(request);
select is(preview#>>'{data,after,openCents}',preview#>>'{data,before,openCents}','Converter a reserva em pagamento confirmado preserva o saldo externo') from gap_case;
select is(public.record_card_bill_payment(request,preview->'data',1,gen_random_uuid(),'Confirmar a mesma reserva provisória')#>>'{data,id}',payment::text,
  'RECORD promove a reserva com pendência no mesmo pagamento') from gap_case;
update gap_case set request=request||jsonb_build_object('operation','REVIEW_PENDING','paymentId',payment,'paymentVersion',2,'distribution',jsonb_build_object('mode','EXPLICIT','targets',
  jsonb_build_array(jsonb_build_object('itemId',earlier,'cents','1'))));
update gap_case set preview=public.preview_card_bill_payment(request);
select is(preview#>'{data,responsibility}','["1","1"]'::jsonb,'Revisão da mesma obrigação considera o centavo de A preservado no item posterior e atribui o novo a B') from gap_case;
select is(public.record_card_bill_payment(request,preview->'data',2,gen_random_uuid(),'Recompor o centavo da cobertura pendente')->>'ok','true',
  'Ledger aceita a revisão com responsabilidades preservadas e adicionais') from gap_case;
select is(public.reverse_payment(payment,'2056-04-02',4,gen_random_uuid(),'Retirar a aplicação do cenário de revisão',public.preview_payment_reversal(payment,'2056-04-02',4)->'data')->>'ok',
  'true','Reversão libera a capacidade dos itens para a próxima saída') from gap_case;

update multi_case set request=jsonb_build_object('operation','RECORD','billId',bill,'billVersion',1,'transferId',link_80,'transferVersion',1,'paymentId',null,'paymentVersion',0,
  'postingDate','2056-04-02','confirmed',true,'contributions','["80","0"]'::jsonb,'distribution',jsonb_build_object('mode','EXPLICIT','targets',jsonb_build_array(jsonb_build_object('itemId',first_item,'cents','80'))));
update multi_case set result=public.record_card_bill_payment(request,public.preview_card_bill_payment(request)->'data',0,gen_random_uuid(),'Aplicar 80 explicitamente no primeiro item');
select is(result->>'ok','true','Espécie com confirmação registra distribuição explícita 80/0') from multi_case;
update multi_case set request=request||jsonb_build_object('transferId',link_60,'contributions','["0","60"]'::jsonb,'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
update multi_case set preview=public.preview_card_bill_payment(request);
select is((select x->>'cents' from jsonb_array_elements(preview#>'{data,allocations}') x where x->>'itemId'=first_item::text),'10','Override real: próxima saída de 60 usa 10 do primeiro item') from multi_case;
select is((select x->>'cents' from jsonb_array_elements(preview#>'{data,allocations}') x where x->>'itemId'=next_item::text),'50','Override real: próxima saída de 60 usa 50 do segundo item') from multi_case;
update multi_case set result=public.record_card_bill_payment(request,preview->'data',0,gen_random_uuid(),'Aplicar distribuição após o override');
select is(result->>'ok','true','Duas alocações podem financiar a mesma obrigação pelos dois itens') from multi_case;
select is((select count(*) from public.payment_allocations_read a where a.payment_id=(c.result#>>'{data,id}')::uuid and a.obligation_id=c.obligation),2::bigint,
  'O ledger preserva a origem de cada fração por item') from multi_case c;
update multi_case set request=request||jsonb_build_object('transferId',link_bank,'confirmed',true);
select is(public.preview_card_bill_payment(request)->>'code','VALIDATION_ERROR','Relato BANK sem documento físico não basta para confirmar') from multi_case;
update multi_case set request=request||'{"confirmed":false}';
update multi_case set result=public.record_card_bill_payment(request,public.preview_card_bill_payment(request)->'data',0,bank_key,'Reservar o relato bancário como provisório');
select is(result->>'ok','true','Relato bancário válido reserva o saldo na coluna provisória') from multi_case;
update multi_case set bank_payment=(result#>>'{data,id}')::uuid;
select is((select reserved_cents from public.card_bill_payment_states_read where bill_id=c.bill),'60','Reserva provisória permanece separada do total confirmado') from multi_case c;
select is((select count(*) from public.settlement_postings_read where payment_id=c.bank_payment),0::bigint,'Provisório não gera postings') from multi_case c;
select is((select sum(a.cents::bigint)::text from public.payment_allocations_read a join public.payments_read p on p.id=a.payment_id and p.version=a.payment_version and p.status<>'REVERSED' where a.obligation_id=c.obligation),'200','CT-53: frações quitam exatamente a mesma obrigação') from multi_case c;
select is((select sum(a.financed_a::bigint)::text from public.payment_allocations_read a join public.payments_read p on p.id=a.payment_id and p.version=a.payment_version and p.status<>'REVERSED' where a.obligation_id=c.obligation),'100','CT-53: responsabilidades projetadas e confirmadas fecham o rateio original') from multi_case c;
reset role;
update private.bank_transactions set status='POSTED',version=version+1 where id=(select physical from multi_case);
set local role authenticated;
update multi_case set request=request||jsonb_build_object('paymentId',bank_payment,'paymentVersion',1,'confirmed',true);
update multi_case set preview=public.preview_card_bill_payment(request);
select is(preview#>'{data,evidence,proofIds}',jsonb_build_array(physical),'Canônico manual usa prova física POSTED do grupo') from multi_case;
select is(preview#>>'{data,evidence,outgoing,source}','MANUAL','A fonte canônica mantém sua identidade física') from multi_case;
update multi_case set result=public.record_card_bill_payment(request,preview->'data',1,gen_random_uuid(),'Confirmar com a prova física do grupo');
select is(result#>>'{data,id}',bank_payment::text,'Promoção usa o mesmo pagamento provisório') from multi_case;
select is((select paid_cents from public.card_bill_payment_states_read where bill_id=c.bill),'200','Promoção converte reserva em quitação confirmada') from multi_case c;
select is((select reserved_cents from public.card_bill_payment_states_read where bill_id=c.bill),'0','Não sobra reserva fictícia') from multi_case c;
select is((select count(*) from public.settlement_postings_read where payment_id=c.bank_payment and payment_version=2),2::bigint,'Só a confirmação gera os dois postings') from multi_case c;
reset role;
insert into public.period_closures(household_id,period,snapshot) select household_id,'2056-05-01','{}' from multi_case;
set local role authenticated;
select is(public.preview_payment_reversal(bank_payment,'2056-05-05',2)->>'code','PERIOD_CLOSED','Reversão não grava em competência fechada') from multi_case;
reset role;
update public.household_members set accepted_policy_version='obsolete' where id=(select actor from multi_case);
set local role authenticated;
select is(public.record_card_bill_payment(request,preview->'data',1,bank_key,'Reservar o relato bancário como provisório')->>'code','FORBIDDEN',
 'Aceite revogado bloqueia acesso ao comando mesmo com chave anterior') from multi_case;
reset role;
set constraints all immediate;

set local role anon;
select throws_ok($$select public.preview_card_bill_payment('{}')$$,'42501',null,'Anon não executa prévia');
reset role;
select * from finish();
rollback;
