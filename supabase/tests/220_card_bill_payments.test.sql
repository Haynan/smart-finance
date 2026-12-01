begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table bill_pay_case as select household_id,id as actor,gen_random_uuid() as card,gen_random_uuid() as bank,
  gen_random_uuid() as personal_a,gen_random_uuid() as personal_b,gen_random_uuid() as outgoing,gen_random_uuid() as incoming,
  gen_random_uuid() as second_out,gen_random_uuid() as key,null::uuid as bill,null::uuid as transfer,null::uuid as payment,null::uuid as second_transfer,null::uuid as second_payment,gen_random_uuid() as second_in,gen_random_uuid() as wrong_card,gen_random_uuid() as wrong_in,null::uuid as previous_transfer,
  null::jsonb as payload,null::jsonb as preview,null::jsonb as receipt from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select x.id,c.household_id,'Conta de quitação '||x.id,x.kind,'INDIVIDUAL',c.actor from bill_pay_case c
  cross join lateral(values(c.bank,'BANK'),(c.card,'CREDIT_CARD'),(c.wrong_card,'CREDIT_CARD')) x(id,kind);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select t.id,c.household_id,t.account,'PLUGGY',t.day::text,t.day,'Compra ou quitação sintética '||t.id,10000,t.direction,'UNCLASSIFIED','POSTED',c.actor,t.original,'BRL'
  from bill_pay_case c cross join lateral(values
    (personal_a,card,date '2049-11-03','OUT',10000),(personal_b,card,date '2049-11-04','OUT',10000),
    (outgoing,bank,date '2049-12-10','OUT',-10000),(incoming,card,date '2049-12-10','IN',-10000),
    (second_out,bank,date '2049-12-11','OUT',-10000),(second_in,card,date '2049-12-11','IN',-10000),(wrong_in,wrong_card,date '2049-12-11','IN',-10000)) t(id,account,day,direction,original);
create function pg_temp.purchase_request(p_id uuid,p_policy text) returns jsonb language sql as $$
  select jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,'records',jsonb_build_array(jsonb_build_object('id',p_id,'version',1,
    'obligationId',null,'obligationVersion',null,'purchase',jsonb_build_object('description','Compra da fatura sintética','period','2049-11-01','dueDate','2049-12-10','total','10000',
    'components',jsonb_build_array(jsonb_build_object('description','Compra pessoal','kind','BASE','cents','10000','policy',jsonb_build_object('mode',p_policy)))))));$$;
grant select,update on bill_pay_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update bill_pay_case set payload=pg_temp.purchase_request(personal_a,'PERSONAL_A');
select is(public.classify_transactions(payload,public.preview_transaction_classification(payload)->'data',0,gen_random_uuid(),'Classificar compra de A')->>'ok','true','Compra de A tem responsabilidade confirmada') from bill_pay_case;
update bill_pay_case set payload=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate',null,'dueDate','2049-12-10','totalCents','20000',
  'addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',personal_a,'transactionVersion',2),
    jsonb_build_object('kind','TRANSACTION','transactionId',personal_b,'transactionVersion',1)),'removeItemIds','[]'::jsonb);
update bill_pay_case set bill=(public.save_card_bill(payload,public.preview_card_bill(payload)->'data',0,gen_random_uuid(),'Conferir fatura sintética')#>>'{data,id}')::uuid;
select ok(bill is not null,'Fatura combina compra classificada e compra em revisão') from bill_pay_case;
update bill_pay_case set payload=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',outgoing,'version',1),
  'incoming',jsonb_build_object('id',incoming,'version',1),'fromMemberId',null,'toMemberId',null);
update bill_pay_case set transfer=(public.save_transfer_link(payload,public.preview_transfer_link(payload)->'data',0,gen_random_uuid(),'Associar as duas faces')#>>'{data,id}')::uuid;
select ok(transfer is not null,'Transferência real identifica débito e entrada de cartão') from bill_pay_case;
update bill_pay_case set payload=jsonb_build_object('operation','RECORD','billId',bill,'billVersion',1,'transferId',transfer,'transferVersion',1,
  'paymentId',null,'paymentVersion',0,'postingDate','2049-12-10','confirmed',true,'contributions','["10000","0"]'::jsonb,
  'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
select has_function('public','preview_card_bill_payment',array['jsonb'],'US-06-03: prévia da quitação');
select has_function('public','record_card_bill_payment',array['jsonb','jsonb','integer','uuid','text'],'US-06-03: registro da quitação');
select is(public.preview_card_bill_payment(payload)->>'code','VALIDATION_ERROR','Etiqueta PLUGGY sem evidência física não confirma pagamento bancário') from bill_pay_case;
reset role;
alter table bill_pay_case add column connection uuid default gen_random_uuid(),add column alias uuid default gen_random_uuid();
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor,'A','mock',gen_random_uuid(),10,true,'UPDATED' from bill_pay_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select alias,household_id,connection,bank,'bank-payment-synthetic' from bill_pay_case;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.alias,t::text,t,'{}' from bill_pay_case c cross join lateral unnest(array[c.outgoing,c.second_out]) t;
set local role authenticated;
update bill_pay_case set preview=public.preview_card_bill_payment(payload);
select is(preview->>'ok','true','Prévia de pagamento parcial sobre fatura mista') from bill_pay_case;
select is(preview#>'{data,appliedContributions}','["5000","0"]'::jsonb,'Metade da contribuição real paga despesa classificada') from bill_pay_case;
select is(preview#>'{data,pendingContributions}','["5000","0"]'::jsonb,'Metade aguarda responsabilidade real do outro item') from bill_pay_case;
select is(preview#>'{data,credits}','["0","0"]'::jsonb,'Pendência não gera crédito presumido') from bill_pay_case;
select is(public.record_card_bill_payment(payload,preview->'data'||'{"credits":["5000","-5000"]}',0,key,'Registrar desembolso parcial sintético')->>'code',
  'VERSION_CONFLICT','SQL recusa prévia adulterada antes de gravar') from bill_pay_case;
update bill_pay_case set receipt=public.record_card_bill_payment(payload,preview->'data',0,key,'Registrar desembolso parcial sintético');
select is(receipt->>'ok','true','Débito com prova POSTED e confirmação explícita produz pagamento') from bill_pay_case;
select is(public.record_card_bill_payment(payload,preview->'data',0,key,'Registrar desembolso parcial sintético'),receipt,'Replay não gera outra aplicação') from bill_pay_case;
update bill_pay_case set payment=(receipt#>>'{data,id}')::uuid;
select is((select transaction_id from public.payments_read where id=c.payment),outgoing,'A origem do único pagamento é a saída bancária') from bill_pay_case c;
select is((select sum(cents::bigint)::text from public.payment_allocations_read where payment_id=c.payment and payment_version=1),'5000','Só o valor conhecido é alocado') from bill_pay_case c;
select is((select sum(pending_cents::bigint)::text from public.payment_contributions_read where payment_id=c.payment and payment_version=1),'5000','O dinheiro pendente está persistido por contribuinte') from bill_pay_case c;
select is((select count(*) from public.payments_read where transaction_id=c.incoming),0::bigint,'A entrada na conta do cartão não gera outro pagamento') from bill_pay_case c;
select is((select open_cents from public.card_bill_payment_states_read where bill_id=c.bill),'10000','O saldo da fatura desconta todo o desembolso') from bill_pay_case c;
select is((select pending_cents from public.card_bill_payment_states_read where bill_id=c.bill),'5000','A pendência de acerto permanece distinta da baixa') from bill_pay_case c;
select is(public.preview_card_bill(jsonb_build_object('id',bill,'accountId',card,'importedBillId',null,'closingDate',null,'dueDate','2049-12-10',
  'totalCents','20000','addItems','[]'::jsonb,'removeItemIds',jsonb_build_array((select id from public.card_bill_items_read i where i.bill_id=c.bill and i.transaction_id=c.personal_b))))->>'ok',
  'false','Um item reservado ainda pendente não pode sair silenciosamente da fatura') from bill_pay_case c;
reset role;
select ok(private.duplicate_block(household_id,incoming,gen_random_uuid())->>'reason' like '%quitação%',
  'Identidade financeira da face de entrada exige reversão da quitação') from bill_pay_case;
set local role authenticated;
update bill_pay_case set preview=pg_temp.purchase_request(personal_b,'PERSONAL_B');
select is(public.classify_transactions(preview,public.preview_transaction_classification(preview)->'data',0,gen_random_uuid(),'Classificar segunda compra como pessoal de B')->>'ok',
  'true','Responsabilidade do segundo item fica conhecida') from bill_pay_case;
update bill_pay_case set payload=payload||jsonb_build_object('operation','REVIEW_PENDING','paymentId',payment,'paymentVersion',1,'distribution',jsonb_build_object('mode','EXPLICIT','targets',jsonb_build_array(jsonb_build_object('itemId',(select id from public.card_bill_items_read i where i.transaction_id=bill_pay_case.personal_b and i.bill_id=bill_pay_case.bill),'cents','5000'))));
update bill_pay_case set preview=public.preview_card_bill_payment(payload);
select is(preview#>'{data,appliedContributions}','["10000","0"]'::jsonb,'Revisão aplica o restante da contribuição de A') from bill_pay_case;
select is(preview#>'{data,responsibility}','["5000","5000"]'::jsonb,'Classificação real supre a responsabilidade faltante') from bill_pay_case;
select is(preview#>'{data,credits}','["5000","-5000"]'::jsonb,'Crédito usa financiamento conhecido e contribuição aplicada') from bill_pay_case;
reset role;
create function pg_temp.fail_card_review() returns trigger language plpgsql as $$
begin raise exception 'Falha sintética após inversos, antes da aplicação substituta.' using errcode='23514';end;$$;
create trigger simulate_card_review_failure before insert on private.card_payment_versions for each row when(new.payment_version=3) execute function pg_temp.fail_card_review();
set local role authenticated;
select is(public.record_card_bill_payment(payload,preview->'data',1,gen_random_uuid(),'Exercitar rollback da revisão')->>'ok','false','Falha no meio da revisão aborta o comando') from bill_pay_case;
select is((select version from public.payments_read where id=c.payment),1,'Falha da reaplicação mantém o pagamento original') from bill_pay_case c;
select is((select count(*) from public.settlement_postings_read where payment_id=c.payment and kind='REVERSE'),0::bigint,'Rollback remove todos os inversos temporários') from bill_pay_case c;
reset role;
drop trigger simulate_card_review_failure on private.card_payment_versions;
set local role authenticated;
update bill_pay_case set receipt=public.record_card_bill_payment(payload,preview->'data',1,gen_random_uuid(),'Resolver pendência da mesma saída');
select is(receipt#>>'{data,id}',payment::text,'Revisão preserva pagamento original') from bill_pay_case;
select is(receipt->>'version','3','Revisão cria geração inversa e aplicação substituta') from bill_pay_case;
select is((select sum(s.cents::bigint)::text from public.settlement_postings_read s where s.payment_id=c.payment and s.member_id=c.actor),'5000',
  'A acumula crédito de 5000 após a revisão') from bill_pay_case c;
select is((select sum(s.cents::bigint)::text from public.settlement_postings_read s where s.payment_id=c.payment),'0','CT-27: soma zero') from bill_pay_case c;
select is((select count(*) from public.card_payment_versions_read where payment_id=c.payment),3::bigint,'Todas as gerações conservam contexto e snapshot') from bill_pay_case c;
update bill_pay_case set payload=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',second_out,'version',1),
  'incoming',null,'fromMemberId',null,'toMemberId',null);
update bill_pay_case set second_transfer=(public.save_transfer_link(payload,public.preview_transfer_link(payload)->'data',0,gen_random_uuid(),'Identificar segunda saída sem entrada')#>>'{data,id}')::uuid;
select ok(second_transfer is not null,'Segunda saída real pode anteceder o crédito da contraparte') from bill_pay_case;
update bill_pay_case set payload=jsonb_build_object('operation','RECORD','billId',bill,'billVersion',1,'transferId',second_transfer,'transferVersion',1,
  'paymentId',null,'paymentVersion',0,'postingDate','2049-12-11','confirmed',true,'contributions','["0","10000"]'::jsonb,'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
update bill_pay_case set preview=public.preview_card_bill_payment(payload);
select is(preview#>'{data,credits}','["-5000","5000"]'::jsonb,'Complemento pago por B descarrega os saldos reais') from bill_pay_case;
update bill_pay_case set second_payment=(public.record_card_bill_payment(payload,preview->'data',0,gen_random_uuid(),'Registrar contribuição complementar de B')#>>'{data,id}')::uuid;
select ok(second_payment is not null and second_payment<>payment,'Cada saída real corresponde a um único pagamento') from bill_pay_case;
select is((select open_cents from public.card_bill_payment_states_read where bill_id=c.bill),'0','Duas saídas reais de 100 quitam a fatura de 200') from bill_pay_case c;
select is((select sum(s.cents::bigint)::text from public.settlement_postings_read s where s.member_id=c.actor and s.payment_id in(c.payment,c.second_payment)),'0',
  'CT-27: contribuições complementares resultam em acerto líquido zero') from bill_pay_case c;
select is(public.preview_transfer_reversal(second_transfer,1)->>'ok','false','Transferência com pagamento ativo não é revertida') from bill_pay_case;
update bill_pay_case c set payload=jsonb_build_object('id',second_transfer,'kind','CARD_PAYMENT',
  'outgoing',jsonb_build_object('id',second_out,'version',(select version from public.transfer_transactions_read where id=c.second_out)),
  'incoming',jsonb_build_object('id',second_in,'version',1),'fromMemberId',null,'toMemberId',null);
select is(public.preview_transfer_link(jsonb_set(payload,'{incoming,id}',to_jsonb(wrong_in)))->>'ok','false',
  'Completar a segunda face exige exatamente o cartão da fatura financiada') from bill_pay_case;
select is(public.preview_transfer_link(payload)->>'ok','true','A segunda face do mesmo pagamento pode ser completada') from bill_pay_case;
update bill_pay_case set receipt=public.save_transfer_link(payload,public.preview_transfer_link(payload)->'data',1,gen_random_uuid(),'Completar entrada do mesmo pagamento');
select is(receipt->>'ok','true','Completar contraparte mantém a transferência e o desembolso') from bill_pay_case;
select is((select version from public.payments_read where id=c.second_payment),1,'A contraparte adicional não gera aplicação financeira') from bill_pay_case c;
select is((select count(*) from public.settlement_postings_read where payment_id=c.second_payment),2::bigint,'A segunda face não repete nenhum posting') from bill_pay_case c;
update bill_pay_case set preview=public.preview_payment_reversal(second_payment,'2049-12-12',1);
select is(public.reverse_payment(second_payment,'2049-12-12',1,gen_random_uuid(),'Reverter pagamento complementar',preview->'data')->>'ok','true','Reversão reabre a parte complementar') from bill_pay_case;
select is(public.reverse_payment(payment,'2049-12-12',3,gen_random_uuid(),'Reverter sem prévia',null)->>'ok','false','Cartão exige prévia de reversão') from bill_pay_case;
update bill_pay_case set preview=public.preview_payment_reversal(payment,'2049-12-12',3);
select is(public.reverse_payment(payment,'2049-12-12',3,gen_random_uuid(),'Reverter a aplicação vigente',preview->'data')->>'ok','true','Reversão nega somente a geração vigente') from bill_pay_case;
select is((select sum(cents::bigint)::text from public.settlement_postings_read s where s.payment_id=c.payment and member_id=c.actor),'0','Valor líquido volta a zero sem duplo inverso') from bill_pay_case c;
select is((select open_cents from public.card_bill_payment_states_read where bill_id=c.bill),'20000','Reversão reabre o saldo da fatura') from bill_pay_case c;
update bill_pay_case set previous_transfer=transfer;
select is(public.reverse_transfer_link(transfer,public.preview_transfer_reversal(transfer,1)->'data',1,gen_random_uuid(),'Reverter relação bancária depois do pagamento')->>'ok','true',
  'Após reverter o pagamento, pode-se reverter a transferência antiga') from bill_pay_case;
update bill_pay_case c set payload=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',outgoing,'version',(select version from public.transfer_transactions_read where id=c.outgoing)),
  'incoming',null,'fromMemberId',null,'toMemberId',null);
update bill_pay_case set transfer=(public.save_transfer_link(payload,public.preview_transfer_link(payload)->'data',0,gen_random_uuid(),'Reassociar apenas a mesma saída comprovada')#>>'{data,id}')::uuid;
select ok(transfer is not null and transfer<>previous_transfer,'Nova associação usa outro vínculo e conserva a saída') from bill_pay_case;
update bill_pay_case set payload=jsonb_build_object('id',null,'accountId',card,'importedBillId',null,'closingDate',null,'dueDate',null,'totalCents',null,
  'addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
update bill_pay_case set receipt=public.save_card_bill(payload,public.preview_card_bill(payload)->'data',0,gen_random_uuid(),'Conferir fatura de valor ainda desconhecido');
update bill_pay_case set payload=jsonb_build_object('operation','RECORD','billId',receipt#>>'{data,id}','billVersion',1,'transferId',transfer,'transferVersion',1,
  'paymentId',payment,'paymentVersion',4,'postingDate','2049-12-13','confirmed',true,'contributions','["10000","0"]'::jsonb,'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb);
select is(public.preview_card_bill_payment(payload)->>'ok','false','Total desconhecido não fornece denominador proporcional') from bill_pay_case;
update bill_pay_case set payload=payload||'{"distribution":{"mode":"EXPLICIT","targets":[{"itemId":null,"cents":"10000"}]}}';
update bill_pay_case set preview=public.preview_card_bill_payment(payload);
select is(preview#>'{data,allocations}','[]'::jsonb,'Desembolso totalmente pendente não exige obrigação fictícia') from bill_pay_case;
select is(preview#>'{data,pendingContributions}','["10000","0"]'::jsonb,'100% pendente conserva a contribuição de A') from bill_pay_case;
select is(preview#>>'{data,contextBefore,billId}',bill::text,'Correção pós-reversão exibe a fatura anterior') from bill_pay_case;
select is(preview#>'{data,after,openCents}','null'::jsonb,'O saldo desconhecido continua nulo') from bill_pay_case;
update bill_pay_case set receipt=public.record_card_bill_payment(payload,preview->'data',4,gen_random_uuid(),'Corrigir contexto na mesma saída revertida');
select is(receipt#>>'{data,id}',payment::text,'Novo contexto usa o mesmo pagamento e a mesma saída') from bill_pay_case;
select is((select card_bill_id from public.card_payment_versions_read where payment_id=c.payment and payment_version=1),bill,'Histórico da primeira geração permanece na fatura original') from bill_pay_case c;
select is((select card_bill_id::text from public.card_payment_versions_read where payment_id=c.payment and payment_version=5),payload->>'billId','Geração atual pertence à fatura corrigida') from bill_pay_case c;
select is((select transfer_link_id from public.card_payment_versions_read where payment_id=c.payment and payment_version=1),previous_transfer,
  'O histórico conserva também a transferência revertida') from bill_pay_case c;
select is((select transfer_link_id from public.card_payment_versions_read where payment_id=c.payment and payment_version=5),transfer,
  'Somente a geração reaplicada usa a nova transferência') from bill_pay_case c;
select is((select count(*) from public.payment_allocations_read where payment_id=c.payment and payment_version=5),0::bigint,'Nenhuma alocação conhecida é gravada para cobertura pendente') from bill_pay_case c;
select is((select sum(abs(cents::bigint))::text from public.settlement_postings_read where payment_id=c.payment and payment_version=5),'0','100% pendente não gera crédito presumido para ninguém') from bill_pay_case c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from public.card_payment_versions_read where payment_id=c.payment),0::bigint,'Outra família não lê dados históricos de quitação') from bill_pay_case c;
select is(public.preview_card_bill_payment(payload)->>'code','FORBIDDEN','Outra família não usa as versões do pagamento') from bill_pay_case;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is(public.preview_card_bill_payment(payload)->>'code','MFA_REQUIRED','Prévia exige AAL2') from bill_pay_case;
reset role;
set constraints all immediate;
select * from finish();
rollback;
