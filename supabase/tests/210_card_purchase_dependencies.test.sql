begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create temp table dep as select household_id,id as actor,gen_random_uuid() as account_id,gen_random_uuid() as category_id,
  null::uuid as batch_id,null::uuid as movement_id,null::uuid as obligation_id,null::uuid as application_id,null::uuid as plan_id,
  null::uuid as occurrence_id,null::uuid as match_id,gen_random_uuid() as replacement_tx,null::jsonb as terms,
  null::jsonb as payload,null::jsonb as result from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1' where household_id=(select household_id from dep);
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,household_id,'Cartão do arquivo '||account_id,'CREDIT_CARD','INDIVIDUAL',actor from dep;
insert into private.categories(id,household_id,name,kind) select category_id,household_id,'Categoria do arquivo '||category_id,'CONSUMPTION' from dep;
grant select,update on dep to authenticated,service_role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.save_classification_rule(jsonb_build_object('name','Compra sintética do CSV','priority',10,'mode','AUTO','dateBasisConfirmed',true,
  'criteria',jsonb_build_object('description','Compra no arquivo','accountId',account_id,'counterpartyTransactionId',null,'minCents',null,'maxCents',null),
  'classification',jsonb_build_object('economicType','EXPENSE','categoryId',category_id,'operatorId',null,'policy','{"mode":"HALF"}'::jsonb)),
  0,gen_random_uuid(),'Autorizar classificação sintética')->>'ok','true','Regra criada antes do primeiro plano') from dep;
reset role;
update dep set payload=jsonb_build_object('accountId',account_id,'accountVersion',1,'format','CSV','fileHash',repeat('3',64),'mappingHash',repeat('4',64),
  'fileBytes',34,'totalRows',1,'startOrdinal',1,'sourceAccountReference',null,'sourceAccountType',null,'currency','BRL','options','{}'::jsonb,
  'rows',jsonb_build_array(jsonb_build_object('ordinal',1,'externalId',null,'sourceDateRaw','2057-03-15','dateSemantic','CIVIL','civilDate','2057-03-15',
  'instant',null,'description','Compra no arquivo','originalCents','20000','originalCurrency','BRL','cents','20000','direction','OUT','status','POSTED')));
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update dep set result=public.commit_file_import_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,payload,0,gen_random_uuid(),'Importar arquivo sintético');
select is(result->>'ok','true','CSV real entrou antes da criação de qualquer plano') from dep;
reset role;
update dep set batch_id=(result#>>'{data,batchId}')::uuid;
update dep c set movement_id=(select transaction_id from private.import_rows where batch_id=c.batch_id);
update dep c set (obligation_id,application_id)=(select generated_obligation_id,id from private.classification_rule_applications
  where transaction_id=c.movement_id and state='APPLIED');
select ok(obligation_id is not null and application_id is not null,'Classificação automática gerou obrigação vinculada ao arquivo') from dep;
update dep c set terms=jsonb_build_object('accountId',account_id,'categoryId',category_id,'description','Compra adotada do CSV','contractDate','2057-03-10',
  'totalCents','20000','installmentCount',1,'firstPeriod','2057-03-01','firstDueDate','2057-03-15','responsibility','{"mode":"HALF"}'::jsonb,
  'adoptOccurrences',jsonb_build_array(jsonb_build_object('number',1,'transactionId',movement_id,'transactionVersion',(select version from private.bank_transactions where id=c.movement_id),
    'obligationId',obligation_id,'obligationVersion',1)));
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update dep set result=public.create_card_purchase_plan(terms,public.preview_card_purchase_plan(terms)->'data',0,gen_random_uuid(),'Adotar compra já classificada');
select is(result->>'ok','true','Adoção inicial usa a compra resultante da regra') from dep;
update dep set plan_id=(result#>>'{data,id}')::uuid;
update dep c set occurrence_id=(select id from public.card_purchase_occurrences_read where commitment_id=c.plan_id);
update dep c set match_id=(select id from public.card_purchase_matches_read where occurrence_id=c.occurrence_id and state='ACTIVE');
select is(public.preview_undo_classification_rule_application(application_id)->>'code','VALIDATION_ERROR','Undo de regra não apaga a obrigação efetiva do plano') from dep;
select ok(public.preview_undo_classification_rule_application(application_id)->>'message' like '%plano%','A prévia de undo explica a dependência do plano') from dep;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select ok(public.preview_undo_file_import('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',batch_id)#>>'{data,blocked,reason}' like '%evidência ativa%',
  'CSVundo identifica a evidência ativa') from dep;
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.release_card_purchase_match(match_id,public.preview_release_card_purchase_match(match_id)->'data',1,gen_random_uuid(),'Liberar evidência do arquivo')->>'ok','true','Evidência da adoção inicial liberada') from dep;
select is(public.preview_undo_classification_rule_application(application_id)->>'code','VALIDATION_ERROR','Release conserva dependência da regra pela efetiva') from dep;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select ok(public.preview_undo_file_import('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',batch_id)#>>'{data,blocked,reason}' like '%vínculos%',
  'CSVundo depois de release explica o vínculo financeiro remanescente') from dep;
reset role;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,
  direction,economic_type,status,reported_by,original_cents,original_currency)
  select replacement_tx,household_id,account_id,'PLUGGY','2057-03-12','2057-03-12','Outra compra real',20000,'OUT','UNCLASSIFIED','POSTED',actor,20000,'BRL' from dep;
update dep set payload=jsonb_build_object('economicType','EXPENSE','categoryId',category_id,'operatorId',null,
 'records',jsonb_build_array(jsonb_build_object('id',replacement_tx,'version',1,'obligationId',null,'obligationVersion',null,'purchase',jsonb_build_object(
 'description','Outra compra real','period','2057-03-01','dueDate','2057-03-12','total','20000','components','[{"description":"Base","kind":"BASE","cents":"20000","policy":{"mode":"HALF"}}]'::jsonb))));
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.classify_transactions(payload,public.preview_transaction_classification(payload)->'data',0,gen_random_uuid(),'Classificar outra compra real')->>'ok','true','Outra obrigação real compatível existe') from dep;
update dep set payload=jsonb_build_object('occurrenceId',occurrence_id,'transactionId',replacement_tx,'transactionVersion',2,'decision','CONFIRM_MATCH');
select is(public.save_card_purchase_match(payload,public.preview_card_purchase_match(payload)->'data',2,gen_random_uuid(),'Corrigir a obrigação efetiva do plano')->>'ok',
  'true','Correção remapeia efetiva sem alterar aprovação inicial real') from dep;
select is(public.preview_undo_classification_rule_application(application_id)->>'ok','true','A obrigação real anterior volta às guardas normais de undo') from dep;
update dep set terms=terms||'{"description":"Plano da outra compra"}';
select is(public.create_card_purchase_plan(terms,public.preview_card_purchase_plan(terms)->'data',0,gen_random_uuid(),'Associar a compra real anterior ao seu próprio plano')->>'ok','true',
  'Uma referência somente histórica não reserva a obrigação para sempre') from dep;
reset role;
set constraints all immediate;
select * from finish();
rollback;
