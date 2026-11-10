begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table ingress_case(a uuid,account_id uuid default gen_random_uuid(),connection_id uuid default gen_random_uuid(),item_id uuid default gen_random_uuid(),alias_id uuid default gen_random_uuid(),
  payload jsonb,entry jsonb,rule_payload jsonb,result jsonb,context jsonb,job_id uuid,rule_id uuid,anchor_id uuid,transaction_id uuid,application_id uuid,hash text,snapshot jsonb,file_payload jsonb,key uuid default gen_random_uuid(),first_result jsonb);
insert into ingress_case(a) select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account_id,'11111111-1111-4111-8111-111111111111','Ingresso de regras '||account_id,'BANK','INDIVIDUAL',a from ingress_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection_id,'11111111-1111-4111-8111-111111111111',a,'A','mock',item_id,10,true,'UPDATED' from ingress_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select alias_id,'11111111-1111-4111-8111-111111111111',connection_id,account_id,'rule-account' from ingress_case;
update ingress_case set entry=jsonb_build_object('externalId','anchor','externalAccountId','rule-account','accountType','BANK','sourceDateRaw','2048-03-15','dateSemantic','CIVIL','civilDate','2048-03-15','instant',null,
  'description','Âncora da contraparte','cents','10000','originalCents','-10000','originalCurrency','BRL','direction','OUT','status','PENDING','economicType','UNCLASSIFIED','providerUpdatedAt','2048-03-15T12:00:00Z');
update ingress_case set payload=jsonb_build_object('connectionId',connection_id,'aliasId',alias_id,'aliasVersion',1,'mode','mock','itemId',item_id,'connectorId',10,'isSandbox',true,
  'account',jsonb_build_object('externalId','rule-account','itemId',item_id,'type','BANK','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt','2048-03-15T12:00:00Z'),'transactions','[]'::jsonb,'bills','[]'::jsonb);
grant select,update on ingress_case to authenticated,service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update ingress_case set hash=public.fingerprint_transaction_counterparties(connection_id,'[{"type":"CPF","value":"01234567890"}]')->'data'->'fingerprints'->>0;
update ingress_case set result=public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions}',jsonb_build_array(entry||jsonb_build_object('counterpartyKey',hash))),1,gen_random_uuid(),'Importar âncora sintética identificada');
select is(result->>'ok','true','Ingresso real recebe apenas HMAC da contraparte') from ingress_case;
reset role;
update ingress_case set anchor_id=(select transaction_id from private.external_transaction_refs where account_ref_id=alias_id and external_id='anchor');
set local role authenticated;
select is((select count(*)::int from public.review_transactions_read where id=c.anchor_id and has_counterparty),0,'Leitura financeira sem JWT continua protegida') from ingress_case c;
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.review_transactions_read where id=c.anchor_id and has_counterparty),1,'Interface recebe somente presença de contraparte identificada') from ingress_case c;
update ingress_case set rule_payload=jsonb_build_object('name','Contraparte identificada','priority',20,'mode','AUTO','dateBasisConfirmed',true,
  'criteria',jsonb_build_object('description','origem automática','accountId',account_id,'counterpartyTransactionId',anchor_id,'minCents',null,'maxCents',null),
  'classification',jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,'policy',jsonb_build_object('mode','PERSONAL_B')));
update ingress_case set result=public.save_classification_rule(rule_payload,0,gen_random_uuid(),'Regra para contraparte conhecida');
select is(result->>'ok','true','Critério resolve identidade pela transação da própria família') from ingress_case;
update ingress_case set rule_id=(result->'data'->>'id')::uuid;
select is(public.save_classification_rule(jsonb_set(rule_payload,'{criteria,counterpartyTransactionId}',to_jsonb(gen_random_uuid())),0,gen_random_uuid(),'Contraparte desconhecida')->>'code','VALIDATION_ERROR','Não aceita identificador de contraparte sem proveniência') from ingress_case;
select is(public.save_classification_rule(jsonb_set(jsonb_set(jsonb_set(rule_payload||'{"name":"Regra genérica menor","priority":1}','{criteria,counterpartyTransactionId}','null'),'{classification,policy}','{"mode":"PERSONAL_A"}'),'{criteria,description}','"origem automática"'),0,gen_random_uuid(),'Regra genérica menos prioritária')->>'ok','true','Regra genérica menor é válida, sem tomar lugar da identificação') from ingress_case;
reset role;

-- Aquece os chamadores reais apontando para o OID do núcleo original, antes de restaurar o wrapper.
alter function private.import_connection_batch_core(public.household_members,jsonb,integer,uuid,text) rename to import_connection_batch_rules_probe;
alter function private.import_connection_batch_data_core(public.household_members,jsonb,integer,uuid,text) rename to import_connection_batch_core;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Aquecer chamador do ingresso original')->>'ok','true','Chamador público aquecido com núcleo original') from ingress_case;
update ingress_case set result=public.request_connection_sync('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',connection_id,1,gen_random_uuid(),null,null);
select is(result->>'ok','true','Solicitação real agenda worker para prova do chamador aquecido') from ingress_case;
update ingress_case set job_id=(result->'data'->>'jobId')::uuid;
update ingress_case set context=public.claim_sync_job('mock',job_id)->'data';
update ingress_case set result=public.commit_sync_batch(job_id,(context->>'leaseToken')::uuid,(context->>'version')::integer,(context->'task'->>'id')::uuid,payload,'{"after":"warm"}',false,gen_random_uuid());
select is(result->>'ok','true','Worker real aquecido chamando o núcleo original') from ingress_case;
update ingress_case set context=result->'data';
reset role;
alter function private.import_connection_batch_core(public.household_members,jsonb,integer,uuid,text) rename to import_connection_batch_data_core;
alter function private.import_connection_batch_rules_probe(public.household_members,jsonb,integer,uuid,text) rename to import_connection_batch_core;

set local role service_role;
update ingress_case set payload=jsonb_set(payload,'{transactions}',jsonb_build_array(entry||jsonb_build_object('externalId','direct-auto','providerId','direct-stable','description','Origem automática direta','counterpartyKey',hash)));
update ingress_case set first_result=public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Importação direta após restauração do wrapper');
select is(first_result->>'ok','true','Ingresso público aquecido continua válido após rename') from ingress_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Importação direta após restauração do wrapper'),first_result,'Replay conserva recibo original, sem aplicar regra duas vezes') from ingress_case;
reset role;
update ingress_case set transaction_id=(select transaction_id from private.external_transaction_refs where account_ref_id=alias_id and external_id='direct-auto');
select is((select count(*)::int from private.classification_rule_applications where transaction_id=c.transaction_id and rule_id=c.rule_id and state='APPLIED'),1,'OID/planos invalidados: chamador aquecido executa wrapper novo e regra maior') from ingress_case c;
select is((select count(*)::int from private.classification_rule_applications where transaction_id=c.transaction_id),1,'Replay de ingresso não reavalia classificação') from ingress_case c;
update ingress_case set application_id=(select id from private.classification_rule_applications where transaction_id=ingress_case.transaction_id and state='APPLIED');
update ingress_case set snapshot=(select o.snapshot from private.obligations o join private.transaction_obligation_links l on l.obligation_id=o.id where l.transaction_id=ingress_case.transaction_id);
set local role service_role;
update ingress_case set result=public.commit_sync_batch(job_id,(context->>'leaseToken')::uuid,(context->>'version')::integer,(context->'task'->>'id')::uuid,
  jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"worker-auto","providerId":"worker-stable","description":"Origem automática do worker"}'),'{"after":"classified"}',false,gen_random_uuid());
select is(result->>'ok','true','Worker real preserva lease/checkpoint e conclui classificação') from ingress_case;
reset role;
select is((select count(*)::int from private.classification_rule_applications a join private.external_transaction_refs r on r.transaction_id=a.transaction_id where r.account_ref_id=c.alias_id and r.external_id='worker-auto' and a.rule_id=c.rule_id and a.state='APPLIED'),1,'OID/planos invalidados: commit_sync_batch aquecido alcança hook novo') from ingress_case c;
set local role service_role;
update ingress_case set result=public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"direct-alias","description":"Descrição posterior à regra","status":"POSTED","providerUpdatedAt":"2048-03-16T12:00:00Z"}'),1,gen_random_uuid(),'CT-17 atualizar origem classificada por regra');
select is(result->>'ok','true','CT-17: alias/sync real após classificação automática') from ingress_case;
reset role;
select is((select o.snapshot from private.obligations o join private.transaction_obligation_links l on l.obligation_id=o.id where l.transaction_id=c.transaction_id),snapshot,'CT-17: snapshot de componentes e shares da regra não muda após sync') from ingress_case c;
select is((select count(*)::int from private.classification_rule_applications where transaction_id=c.transaction_id),1,'Alias de identidade forte não reaplica regra') from ingress_case c;
select is((select count(*)::int from private.bank_transactions where id=c.transaction_id and review_state='CONFIRMED' and original_description='Descrição posterior à regra' and status='POSTED'),1,'CT-17: classificação preservada com nova descrição/status') from ingress_case c;
select is((select count(*)::int from private.external_transaction_refs where account_ref_id=c.alias_id and position('01234567890' in data::text)>0),0,'Referências persistem somente chave opaca, sem CPF bruto') from ingress_case c;
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"forbidden-raw","paymentData":{"receiver":{"documentNumber":"01234567890"}}}'),1,gen_random_uuid(),'Documento bruto não é manifesto normalizado')->>'code','VALIDATION_ERROR','Ingresso rejeita documento bruto antes de persistir origem') from ingress_case;
reset role;
select is((select count(*)::int from private.external_transaction_refs where account_ref_id=c.alias_id and external_id='forbidden-raw'),0,'Documento rejeitado não entra nas referências') from ingress_case c;

select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.record_manual_entry(jsonb_build_object('accountId',account_id,'date','2048-03-15','description','Origem automática duplicada no mesmo bloco','cents','10000','direction','OUT','economicType','EXPENSE','payerId',a,'operatorId',null,'categoryId',null,'obligationId',null),0,gen_random_uuid(),'Origem manual que poderá coincidir com o arquivo')->>'ok','true','Origem manual anterior é criada pelo comando real') from ingress_case;
reset role;
update ingress_case set file_payload=jsonb_build_object('accountId',account_id,'accountVersion',1,'format','CSV','fileHash',repeat('7',64),'mappingHash',repeat('8',64),'fileBytes',1000,'totalRows',2,'startOrdinal',1,
  'sourceAccountReference',null,'sourceAccountType',null,'currency','BRL','options','{"direction":{"mode":"SIGNED"}}'::jsonb,
  'rows',(select jsonb_agg(jsonb_build_object('ordinal',n,'externalId',null,'sourceDateRaw','15/03/2048','dateSemantic','CIVIL','civilDate','2048-03-15','instant',null,'description','Origem automática duplicada no mesmo bloco','originalCents','-10000','originalCurrency','BRL','cents','10000','direction','OUT','status','POSTED')) from generate_series(1,2)n));
set constraints all immediate;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update ingress_case set result=public.commit_file_import_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',file_payload,file_payload,0,gen_random_uuid(),'Candidatos criados depois das transações do arquivo');
select is(result->>'ok','true','CSV com possíveis duplicados continua sendo importado') from ingress_case;
reset role;
select is((select count(*)::int from private.classification_rule_applications a join private.bank_transactions t on t.id=a.transaction_id where t.import_batch_id=(c.result->'data'->>'batchId')::uuid and a.state='SUGGESTED' and a.reason_code='ORIGIN_REVIEW'),2,'Dois candidatos criados ao fim do bloco impedem AUTO nos dois lados') from ingress_case c;
select is((select count(*)::int from private.transaction_obligation_links l join private.bank_transactions t on t.id=l.transaction_id where t.import_batch_id=(c.result->'data'->>'batchId')::uuid),0,'Candidatos tardios não deixam consumo automático parcial') from ingress_case c;
select ok(not has_function_privilege('authenticated','private.record_manual_entry_data_core(jsonb,integer,uuid,text)','EXECUTE'),'Núcleo manual antigo não expõe bypass de hooks');
select ok(not has_function_privilege('service_role','private.commit_file_import_batch_data_core(uuid,text,jsonb,jsonb,integer,uuid,text)','EXECUTE'),'Núcleo de arquivo antigo não expõe bypass de hooks');
select ok(not has_function_privilege('service_role','private.import_connection_batch_data_core(public.household_members,jsonb,integer,uuid,text)','EXECUTE'),'Núcleo Pluggy antigo não expõe bypass de hooks');
select lives_ok($$set constraints all immediate$$,'Hooks pós-ingresso funcionam também com constraints já imediatas');
select * from finish();
rollback;
