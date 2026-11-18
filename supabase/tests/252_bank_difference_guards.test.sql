begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_column('public','calendar_occurrences_read','adjusted_due_cents','Devido ajustado tem coluna distinta do regular');
select has_column('public','calendar_occurrences_read','avoidable_cents','Engargo evitável explícito no calendário');

select to_regprocedure('public.record_bank_difference(jsonb,jsonb,integer,uuid,text)') is not null as difference_ready \gset
\if :difference_ready
create temp table difference_context as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'difference-a-'||gen_random_uuid()||'@example.test' email_a,'difference-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,gen_random_uuid() refinancing,
  gen_random_uuid() connection,gen_random_uuid() ref,
  (now() at time zone 'America/Fortaleza')::date today,
  date_trunc('month',now() at time zone 'America/Fortaleza')::date period,
  (date_trunc('month',now() at time zone 'America/Fortaleza')+interval '1 month')::date next_period;
select private.initialize_household(household_id,'Conciliação de divergência sintética',email_a,email_b) from difference_context;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from difference_context
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from difference_context;
update difference_context c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and h.id=(select household_id from difference_context);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético da diferença','BANK','INDIVIDUAL',actor_a from difference_context;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Consumo sintético da diferença','CONSUMPTION' from difference_context
  union all select refinancing,household_id,'Prestação sintética não decomposta','UNDECOMPOSED' from difference_context;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from difference_context;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'bank-synthetic-difference' from difference_context;
create temp table difference_items (
  label text primary key,e bigint not null,bank_value bigint,allocated bigint,
  transaction_id uuid default gen_random_uuid(),recurrence_id uuid,occurrence_id uuid,obligation_id uuid,
  bank_input jsonb,bank_receipt jsonb,payload jsonb,preview jsonb,receipt jsonb,operation_key uuid default gen_random_uuid()
);
insert into difference_items(label,e,bank_value,allocated) values
  ('review',40000,41000,40000),('partial',40000,20000,20000),('variable',30000,30000,30000),('reserve',40000,26000,20000),('mixed',10000,6000,6000);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select i.transaction_id,c.household_id,c.bank,'PLUGGY',c.today::text,c.today,
    'Pagamento sintético '||i.label,i.bank_value,'OUT','UNCLASSIFIED','POSTED',c.actor_a,-i.bank_value,'BRL'
    from difference_items i cross join difference_context c where i.bank_value is not null;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,i.transaction_id::text,i.transaction_id,'{}' from difference_items i cross join difference_context c
    where i.bank_value is not null;
grant select,update on difference_context,difference_items to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from difference_context;
set local role authenticated;
update difference_items m set recurrence_id=(public.create_recurrence(jsonb_build_object(
  'description','Obrigação sintética '||m.label,'kind',case when m.label='variable' then 'VARIABLE' else 'FIXED' end,
  'categoryId',c.category,'accountId',c.bank,
  'operationalPayerId',c.actor_a,'firstPeriod',c.period,'firstDueDate',c.today,'intervalMonths',1,
  'occurrenceCount',1,'regularCents',case when m.label<>'variable' then m.e::text end,
  'responsibility','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid from difference_context c;
select is(public.set_recurrence_charge(m.recurrence_id,c.period,'30000',1,gen_random_uuid(),'Registrar cobrança variável conhecida')->>'ok',
  'true','Cobrança do período transforma uma estimativa ausente em obrigação real')
  from difference_items m cross join difference_context c where m.label='variable';
update difference_items m set (occurrence_id,obligation_id)=(select o.id,o.obligation_id from public.recurrence_occurrences_read o
  where o.recurrence_id=m.recurrence_id and o.sequence=1);
select is((select count(*) from difference_items where obligation_id is not null),5::bigint,'Fixture de revisão tem parcelas aprovadas');
update difference_items m set bank_input=jsonb_build_object('transactionId',m.transaction_id,'transactionVersion',1,
  'contributions',jsonb_build_array(m.bank_value::text,'0'),
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',m.obligation_id,'obligationVersion',1,
    'cents',m.allocated::text,'reportVersion',null))) where m.allocated is not null;
update difference_items m set bank_receipt=public.record_bank_reconciliation(m.bank_input,
  public.preview_bank_reconciliation(m.bank_input)->'data',0,gen_random_uuid(),'Aplicação bancária inicial sintética') where m.bank_input is not null;
select is((select count(*) from difference_items where bank_receipt->>'ok'='true'),5::bigint,'Fixture tem os desembolsos ativos');
select is(jsonb_build_array(x.result#>'{data,originalCents}',x.result#>'{data,regularCents}',x.result#>'{data,confirmedCents}'),
  '[null,"30000","30000"]'::jsonb,'Cobrança variável conhecida preserva E0 desconhecido')
  from difference_items m cross join lateral (select public.read_bank_difference((m.bank_receipt#>>'{data,id}')::uuid,m.obligation_id) result) x
  where m.label='variable';

update difference_items m set bank_input=jsonb_build_object(
  'transactionId',public.record_manual_entry(jsonb_build_object('accountId',c.bank,'date',c.today,'direction','OUT','cents','10000',
    'description','Reserva provisória sintética','economicType','EXPENSE','payerId',c.actor_a,'operatorId',null,
    'categoryId',c.category,'obligationId',m.obligation_id),0,gen_random_uuid(),'Informar reserva de pagamento')#>>'{data,id}',
  'date',c.today,'confirmed',false,'contributions','["10000","0"]'::jsonb)
  from difference_context c where m.label='reserve';
update difference_items m set receipt=public.record_payment(m.bank_input,public.preview_payment(m.bank_input)->'data',
  0,gen_random_uuid(),'Registrar valor provisório') where m.label='reserve';
select is(m.receipt->>'ok','true','Reserva provisória real permanece fora do pago confirmado') from difference_items m where m.label='reserve';
update difference_items m set payload=jsonb_build_object('paymentId',m.bank_receipt#>>'{data,id}','paymentVersion',1,
  'obligationId',m.obligation_id,'obligationVersion',1,'explanationVersion',0,'decision','EXPLAIN','regularCents',null,'future',null,
  'adjustments',jsonb_build_array(jsonb_build_object('kind','DISCOUNT','signedCents','-6000','avoidable',false,
     'reason','Desconto sobre uma cota reservada','policy','{"mode":"PERSONAL_A"}'::jsonb,'categoryId',null)),
  'applyPendingCents','4000','settle',false) where m.label='reserve';
select is(public.preview_bank_difference(m.payload)->>'code','VALIDATION_ERROR',
  'Aplicação não desloca a reserva daquela pessoa, mesmo com espaço no total da parcela')
  from difference_items m where m.label='reserve';
select ok(not has_function_privilege('authenticated','private.plan_bank_reconciliation(uuid,jsonb,jsonb)','EXECUTE'),
  'Usuário não pode fornecer obrigação fictícia diretamente ao plano bancário interno');


update difference_items m set payload=jsonb_build_object('paymentId',m.bank_receipt#>>'{data,id}','paymentVersion',1,
  'obligationId',m.obligation_id,'obligationVersion',1,'explanationVersion',0,'decision','NEEDS_REVIEW','regularCents',null,
  'future',null,'adjustments','[]'::jsonb,'applyPendingCents','0','settle',false) where m.label='review';
update difference_items m set preview=public.preview_bank_difference(m.payload) where m.label='review';
select is(jsonb_build_array(m.preview#>'{data,after,status}',m.preview#>'{data,after,pendingMovementCents}',
  m.preview#>'{data,after,avoidableCents}',m.preview#>'{data,newPayment}'),
  '["UNEXPLAINED","1000","0",null]'::jsonb,'CT-23: saída de 410 contra 400 deixa 10 a esclarecer sem presumir multa')
  from difference_items m where m.label='review';
select is(public.preview_bank_difference(m.payload||'{"applyPendingCents":"1000"}')->>'code','VALIDATION_ERROR',
  'A esclarecer nunca consome saldo do movimento') from difference_items m where m.label='review';
update difference_items m set receipt=public.record_bank_difference(m.payload,m.preview->'data',0,m.operation_key,'Diferença ainda a esclarecer')
  where m.label='review';
select is(m.receipt->>'version','1','A esclarecer tem versão própria e auditoria') from difference_items m where m.label='review';
select is(public.record_bank_difference(m.payload,m.preview->'data',0,m.operation_key,'Outra justificativa sintética')->>'code','IDEMPOTENCY_CONFLICT',
  'Reuso de chave com motivo diferente preserva a nota original') from difference_items m where m.label='review';
select is(public.record_bank_difference(m.payload,m.preview->'data',0,gen_random_uuid(),'Comando com versão antiga')->>'code','VERSION_CONFLICT',
  'Versão da nota impede escrituras concorrentes') from difference_items m where m.label='review';
select is((select jsonb_build_array(p.version,p.amount) from public.payments_read p where p.id=(m.bank_receipt#>>'{data,id}')::uuid),
  '[1,"41000"]'::jsonb,'A esclarecer não cria nova geração de pagamento') from difference_items m where m.label='review';
update difference_items m set payload=m.payload||'{"decision":"EXPLAIN","explanationVersion":1}' where m.label='review';
update difference_items m set preview=public.preview_bank_difference(m.payload) where m.label='review';
select is(m.preview#>>'{data,after,status}','UNEXPLAINED','CT-23: confirmar uma nota vazia mantém a sobra a esclarecer')
  from difference_items m where m.label='review';
select is(public.preview_bank_difference(m.payload||'{"settle":true}')->>'code','VALIDATION_ERROR',
  'Encerramento sem destino explícito não resolve a sobra') from difference_items m where m.label='review';
update difference_items m set receipt=public.record_bank_difference(m.payload,m.preview->'data',1,gen_random_uuid(),'Manter diferença em revisão')
  where m.label='review';
select is(public.read_bank_difference((m.bank_receipt#>>'{data,id}')::uuid,m.obligation_id)#>>'{data,status}','UNEXPLAINED',
  'Nota é gravada sem encerrar explicação nem mexer no acerto') from difference_items m where m.label='review';

update difference_items m set payload=m.payload||jsonb_build_object('explanationVersion',2,'settle',true,'applyPendingCents','1000',
  'adjustments',jsonb_build_array(jsonb_build_object('kind','LATE_FEE','signedCents','1000','avoidable',true,
    'reason','Encargo de atraso confirmado','policy','{"mode":"MATCH_REGULAR"}'::jsonb,'categoryId',null)))
  where m.label='review';
update difference_items m set preview=public.preview_bank_difference(m.payload) where m.label='review';
select is(jsonb_build_array(m.preview#>'{data,after,status}',m.preview#>'{data,after,pendingMovementCents}'),
  '["COMPLETE","0"]'::jsonb,'Explicação pode concluir quando a sobra ganha destinação explícita')
  from difference_items m where m.label='review';


select is(public.read_bank_difference((m.bank_receipt#>>'{data,id}')::uuid,m.obligation_id)#>>'{data,remainingCents}','20000',
  'Saldo parcial real permanece pendente sem desconto implícito') from difference_items m where m.label='partial';

update difference_items m set payload=jsonb_build_object('paymentId',m.bank_receipt#>>'{data,id}','paymentVersion',1,
  'obligationId',m.obligation_id,'obligationVersion',1,'explanationVersion',0,'decision','EXPLAIN','regularCents',null,'future',null,
  'adjustments',jsonb_build_array(jsonb_build_object('kind','DISCOUNT','signedCents','-10000','avoidable',false,
     'reason','Desconto atribuído à parte já financiada','policy','{"mode":"PERSONAL_B"}'::jsonb,'categoryId',null)),
  'applyPendingCents','0','settle',false) where m.label='partial';
select is(public.preview_bank_difference(m.payload)->>'code','VALIDATION_ERROR',
  'CT-47: desconto não reduz a cota da pessoa abaixo do financiamento já confirmado, ainda que total caiba')
  from difference_items m where m.label='partial';
select is(public.preview_bank_difference(m.payload||jsonb_build_object('adjustments',jsonb_build_array(
  (m.payload#>'{adjustments,0}')||'{"kind":"CONTRACT_INTEREST","signedCents":"1000","avoidable":true}')))->>'code',
  'VALIDATION_ERROR','Juro contratual não pode ser contado como atraso evitável') from difference_items m where m.label='partial';

update difference_items m set payload=m.payload||jsonb_build_object('adjustments',jsonb_build_array(
  (m.payload#>'{adjustments,0}')||'{"kind":"DISCOUNT","signedCents":"-1000","policy":{"mode":"MATCH_REGULAR"}}'))
  where m.label='partial';
update difference_items m set preview=public.preview_bank_difference(m.payload) where m.label='partial';
select is(jsonb_build_array(m.preview#>'{data,after,remainingCents}',m.preview#>'{data,after,unexplainedCents}',m.preview#>'{data,adjustments,0,shares}'),
  '["19000",null,["-700","-300"]]'::jsonb,'Desconto explícito fecha em centavos e conserva saldo parcial, sem U artificial')
  from difference_items m where m.label='partial';
select is(public.record_bank_difference(m.payload,m.preview->'data'||'{"newPayment":{"fake":true}}',0,gen_random_uuid(),
  'Tentativa de escrita com prévia alterada')->>'code','VERSION_CONFLICT','Comando compara prévia composta completa no lock')
  from difference_items m where m.label='partial';
reset role;
create temp table refund_difference as select c.household_id,c.actor_a,c.actor_b,c.bank,c.ref,c.today,c.category,m.obligation_id,m.occurrence_id,
  gen_random_uuid() card,gen_random_uuid() debit,gen_random_uuid() purchase,gen_random_uuid() credit,gen_random_uuid() bill,
  gen_random_uuid() item,gen_random_uuid() adjustment,null::uuid transfer_id,null::jsonb request,null::jsonb receipt
  from difference_context c cross join difference_items m where m.label='mixed';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select card,household_id,'Cartão sintético do caso misto','CREDIT_CARD','INDIVIDUAL',actor_a from refund_difference;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select debit,household_id,bank,'PLUGGY',today::text,today,'Débito sintético da fatura',3000,'OUT','UNCLASSIFIED','POSTED',actor_a,-3000,'BRL'
    from refund_difference
  union all select credit,household_id,card,'PLUGGY',today::text,today,'Estorno sintético de cartão',1000,'IN','UNCLASSIFIED','POSTED',actor_a,-1000,'BRL'
    from refund_difference;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select household_id,ref,debit::text,debit,'{}' from refund_difference;
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,
  reported_by,review_state,reviewed_by,reviewed_at)
  select purchase,household_id,card,today::text,today,'Item sintético de parte da obrigação',3000,'OUT','EXPENSE',
    actor_a,'CONFIRMED',actor_a,now() from refund_difference;
insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents)
  select household_id,purchase,obligation_id,3000 from refund_difference;
insert into private.card_bills(id,household_id,account_id,due_date,total_cents,confirmed_by)
  select bill,household_id,card,today,3000,actor_a from refund_difference;
insert into private.card_bill_items(id,household_id,bill_id,kind,transaction_id,description,cents,approved_basis,created_by)
  select item,household_id,bill,'TRANSACTION',purchase,'Item sintético de parte da obrigação',3000,
    private.card_bill_transaction_basis(household_id,purchase),actor_a from refund_difference;
grant select,update on refund_difference to authenticated;
set local role authenticated;
update refund_difference set request=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',
  jsonb_build_object('id',debit,'version',1),'incoming',null,'fromMemberId',null,'toMemberId',null);
update refund_difference set transfer_id=(public.save_transfer_link(request,public.preview_transfer_link(request)->'data',
  0,gen_random_uuid(),'Confirmar saída da fatura')#>>'{data,id}')::uuid;
update refund_difference set request=jsonb_build_object('operation','RECORD','billId',bill,'billVersion',1,
  'transferId',transfer_id,'transferVersion',1,'paymentId',null,'paymentVersion',0,'postingDate',today,
  'confirmed',true,'contributions','["3000","0"]'::jsonb,'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
update refund_difference set receipt=public.record_card_bill_payment(request,public.preview_card_bill_payment(request)->'data',
  0,gen_random_uuid(),'Confirmar parte da fatura sintética');
select is(receipt->>'ok','true','Parte de 30 é comprovada pela quitação real da fatura') from refund_difference;
reset role;
-- A fixture representa uma parte de estorno já aceita na composição, sem alterar a política de aprovação de cartão.
insert into private.card_bill_adjustments(id,household_id,bill_id,kind,posting_date,cents,source_transaction_id,snapshot,created_by)
  select adjustment,household_id,bill,'REFUND',today,-1000,credit,'{}',actor_a from refund_difference;
insert into private.card_bill_refund_parts(household_id,adjustment_id,original_item_id,obligation_id,cents,share_a,share_b,components)
  select f.household_id,f.adjustment,f.item,f.obligation_id,1000,-700,-300,
    jsonb_build_array(jsonb_build_object('componentId',c.id,'cents','-1000','shares','["-700","-300"]'::jsonb))
  from refund_difference f join private.obligation_components c on c.household_id=f.household_id and c.obligation_id=f.obligation_id;
set local role authenticated;
select is(public.read_payment_candidates(m.obligation_id)->>'code','FORBIDDEN','A fila não conta estorno como saldo em aberto')
  from difference_items m where m.label='mixed';
select is(jsonb_build_array(x.result#>'{data,regularCents}',x.result#>'{data,adjustedDueCents}',x.result#>'{data,confirmedCents}',x.result#>'{data,remainingCents}'),
  '["10000","9000","9000","0"]'::jsonb,'Diferença usa o mesmo devido líquido da fila com estorno, cartão e banco')
  from difference_items m cross join lateral (select public.read_bank_difference((m.bank_receipt#>>'{data,id}')::uuid,m.obligation_id) result) x
  where m.label='mixed';
select is(jsonb_build_array(o.expected_cents,o.adjusted_due_cents,o.remaining_cents,o.payment_status,o.discount_cents),
  '["10000","9000","0","SETTLED","0"]'::jsonb,'Calendário reconhece estorno sem registrá-lo como um segundo desconto')
  from public.calendar_occurrences_read o join refund_difference f on f.occurrence_id=o.id;
select matches(public.preview_bank_difference(jsonb_build_object('paymentId',m.bank_receipt#>>'{data,id}','paymentVersion',1,
  'obligationId',m.obligation_id,'obligationVersion',1,'explanationVersion',0,'decision','EXPLAIN','regularCents',null,'future',null,
  'adjustments',jsonb_build_array(jsonb_build_object('kind','DISCOUNT','signedCents','-1000','avoidable',false,
    'reason','Negar desconto repetido sobre o valor estornado','policy','{"mode":"MATCH_REGULAR"}'::jsonb,'categoryId',null)),
  'applyPendingCents','0','settle',false))->>'message','estorno','Fluxo bancário protege a composição de cartão já estornada')
  from difference_items m where m.label='mixed';


reset role;
insert into public.period_closures(household_id,period,snapshot) select household_id,period,'{}' from difference_context;
set local role authenticated;
select is(public.record_bank_difference(m.payload,m.preview->'data',0,gen_random_uuid(),'Competência fechada durante revisão')->>'code',
  'PERIOD_CLOSED','Fechamento posterior invalida gravação financeira') from difference_items m where m.label='partial';
select is((select total from public.obligations_read o where o.id=m.obligation_id),'40000','Falhas não alteram a obrigação')
  from difference_items m where m.label='partial';
reset role;
select lives_ok('set constraints all immediate','Nota de revisão não altera alocação, responsabilidade ou saldo');
\endif
select * from finish();
rollback;
