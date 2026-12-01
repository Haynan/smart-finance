begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_table('private','bank_connections','US-04-01: conexões privadas');
select has_table('private','external_account_refs','US-04-01: aliases privados');
select has_column('public','households','pluggy_family_status','Elegibilidade familiar explícita');
select has_view('public','bank_connections_read','Leitura de conexão com RLS');
select has_view('public','external_account_refs_read','Leitura de alias com RLS');
select has_view('public','connection_context','Autorização financeira atual antes de consultar fornecedor');
select has_function('public','register_bank_connection',array['uuid','text','jsonb','integer','uuid','text'],'Ingresso somente após prova no servidor');
select has_function('public','link_external_account',array['uuid','text','jsonb','integer','uuid','text'],'Alias explícito após prova no servidor');

update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table connection_case(a uuid,b uuid,foreign_member uuid,account_id uuid,foreign_account uuid,connection_id uuid,alias_id uuid,payload jsonb,result jsonb);
insert into connection_case(a,b,foreign_member,payload) select
  (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (select id from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  (select id from public.household_members where user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
  jsonb_build_object('slot','A','mode','mock','itemId',gen_random_uuid(),'connectorId',10,'connectorName','Banco sintético','isSandbox',true,'status','UPDATED','consentExpiresAt',null);
insert into private.accounts(household_id,name,type,ownership,owner_id) select '11111111-1111-4111-8111-111111111111','Alias sintético '||gen_random_uuid(),'BANK','INDIVIDUAL',a from connection_case;
update connection_case set account_id=(select id from private.accounts where name like 'Alias sintético %' order by created_at desc limit 1);
insert into private.accounts(household_id,name,type,ownership,owner_id) select '22222222-2222-4222-8222-222222222222','Alias externo '||gen_random_uuid(),'BANK','INDIVIDUAL',foreign_member from connection_case;
update connection_case set foreign_account=(select id from private.accounts where name like 'Alias externo %' order by created_at desc limit 1);
grant select,update on connection_case to authenticated,service_role;

select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
-- [MFA removido na 0054] select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal1',payload,0,gen_random_uuid(),'Conexão sintética')->>'code','MFA_REQUIRED','AAL1 não configura conexão') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"slot":"B"}',0,gen_random_uuid(),'Conexão de outro titular')->>'code','FORBIDDEN','Proprietário técnico não administra slot alheio') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"mode":"sandbox","isSandbox":false}',0,gen_random_uuid(),'Conector real recusado')->>'code','VALIDATION_ERROR','Conector real não entra em sandbox') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"mode":"personal","isSandbox":true}',0,gen_random_uuid(),'Sandbox pessoal recusado')->>'code','VALIDATION_ERROR','Conector sandbox não entra no modo pessoal') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload-'isSandbox',0,gen_random_uuid(),'Conector não verificado')->>'code','VALIDATION_ERROR','Ausência de prova sandbox falha fechada') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Versão inicial incorreta')->>'code','VERSION_CONFLICT','Cadastro exige versão zero') from connection_case;
update connection_case set result=public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,0,'71000000-0000-4000-8000-000000000001','Conexão sintética');
select is(result->>'ok','true','Conexão sintética validada salva') from connection_case;
update connection_case set connection_id=(result->'data'->>'id')::uuid;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,0,'71000000-0000-4000-8000-000000000001','Conexão sintética'),result,'Retry preserva resultado e evento únicos') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"connectorName":"Outro nome"}',0,'71000000-0000-4000-8000-000000000001','Conexão sintética')->>'code','IDEMPOTENCY_CONFLICT','Chave não aceita outro payload') from connection_case;
select is(public.register_bank_connection('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aal2',payload||'{"slot":"B"}',0,gen_random_uuid(),'Reusar conexão alheia')->>'code','FORBIDDEN','Mesmo item não muda de titular') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"mode":"personal","isSandbox":false}',0,gen_random_uuid(),'Promover identidade sintética')->>'code','FORBIDDEN','Identidade sintética não é promovida para pessoal') from connection_case;
select is(public.link_external_account('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aal2',jsonb_build_object('connectionId',connection_id,'accountId',account_id,'externalAccountId','conta-sintetica','itemId',payload->>'itemId','type','BANK','currency','BRL'),0,gen_random_uuid(),'Alias de outro titular')->>'code','FORBIDDEN','Somente titular vincula sua conexão') from connection_case;
select is(public.link_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_build_object('connectionId',connection_id,'accountId',foreign_account,'externalAccountId','conta-sintetica','itemId',payload->>'itemId','type','BANK','currency','BRL'),0,gen_random_uuid(),'Conta de outra família')->>'code','FORBIDDEN','Alias não atravessa família') from connection_case;
select is(public.link_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_build_object('connectionId',connection_id,'accountId',account_id,'externalAccountId','conta-sintetica','itemId',gen_random_uuid(),'type','BANK','currency','BRL'),0,gen_random_uuid(),'Item não corresponde')->>'code','VALIDATION_ERROR','Conta externa exige item da conexão') from connection_case;
update connection_case set result=public.link_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_build_object('connectionId',connection_id,'accountId',account_id,'externalAccountId','conta-sintetica','itemId',payload->>'itemId','type','BANK','currency','BRL'),0,'71000000-0000-4000-8000-000000000002','Alias sintético confirmado');
select is(result->>'ok','true','Alias explícito vincula conta existente') from connection_case;
update connection_case set alias_id=(result->'data'->>'id')::uuid;
select is(public.link_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_build_object('connectionId',connection_id,'accountId',account_id,'externalAccountId','conta-sintetica','itemId',payload->>'itemId','type','BANK','currency','BRL'),0,'71000000-0000-4000-8000-000000000002','Alias sintético confirmado'),result,'Retry de alias não duplica') from connection_case;
select is(public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||jsonb_build_object('mode','personal','isSandbox',false,'itemId',gen_random_uuid()),0,gen_random_uuid(),'Primeiro titular fictício')->>'ok','true','Primeiro titular pessoal sintético não presume elegibilidade conjunta') from connection_case;
select is(public.register_bank_connection('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aal2',payload||jsonb_build_object('slot','B','mode','personal','isSandbox',false,'itemId',gen_random_uuid()),0,gen_random_uuid(),'Segundo titular fictício')->>'code','FORBIDDEN','Segundo titular real permanece bloqueado sem PRE-15') from connection_case;
reset role;
select is((select pluggy_family_status from public.households where id='11111111-1111-4111-8111-111111111111'),'UNVERIFIED','Uso familiar não é presumido aprovado');
update public.households set pluggy_family_status='APPROVED' where id='11111111-1111-4111-8111-111111111111';
set local role service_role;
select is(public.register_bank_connection('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aal2',payload||jsonb_build_object('slot','B','mode','personal','isSandbox',false,'itemId',gen_random_uuid()),0,gen_random_uuid(),'Elegibilidade de fixture')->>'ok','true','Fixture administrativa aprovada permite segundo titular sintético') from connection_case;
select is(public.register_bank_connection('dddddddd-dddd-4ddd-8ddd-dddddddddddd','aal2',payload||jsonb_build_object('itemId',gen_random_uuid()),0,gen_random_uuid(),'Identidade indisponível')->>'code','FORBIDDEN','Identidade não cadastrada não configura conexão') from connection_case;
reset role;
update public.households set pluggy_family_status='UNVERIFIED' where id='11111111-1111-4111-8111-111111111111';

select throws_ok($$update private.bank_connections set mode='sandbox' where mode='mock'$$,'23514',null,'Modo de conexão existente é imutável');
select is((select count(*)::int from private.bank_connections where id=(select connection_id from connection_case)),1,'Um item persistido por identidade');
select is((select count(*)::int from private.external_account_refs where id=(select alias_id from connection_case)),1,'Um alias persistido por identidade');
select is((select count(*)::int from public.audit_events where action in('connection.register','connection.alias') and entity_id in(select connection_id from connection_case union all select alias_id from connection_case)),2,'Auditoria tem um evento por comando');

select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.bank_connections_read where id=(select connection_id from connection_case)),1,'Titular lê conexão sem segredo');
select is((select count(*)::int from public.external_account_refs_read where id=(select alias_id from connection_case)),1,'Titular lê alias autorizado');
select is((select count(*)::int from public.connection_context),1,'Sessão financeira obtém contexto próprio');
select throws_ok($$select public.register_bank_connection('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2','{}',0,gen_random_uuid(),'Forjar prova')$$,'42501',null,'JWT humano não forja prova do provedor pela RPC');
select throws_ok($$insert into private.bank_connections(household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status) select '11111111-1111-4111-8111-111111111111',a,'A','mock',gen_random_uuid(),10,true,'UPDATED' from connection_case$$,'42501',null,'Gravação direta bloqueada');
reset role;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.bank_connections_read where id=(select connection_id from connection_case)),0,'Outra família não lê conexão');
select is((select count(*)::int from public.external_account_refs_read where id=(select alias_id from connection_case)),0,'Outra família não lê alias');
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
set local role authenticated;
-- [MFA removido na 0054] select is((select count(*)::int from public.bank_connections_read where id=(select connection_id from connection_case)),0,'AAL1 não lê conexão financeira');
-- [MFA removido na 0054] select is((select count(*)::int from public.external_account_refs_read where id=(select alias_id from connection_case)),0,'AAL1 não lê alias financeiro');
-- [MFA removido na 0054] select is((select count(*)::int from public.connection_context),0,'AAL1 não obtém contexto para consultar fornecedor');
reset role;
select * from finish();
rollback;
