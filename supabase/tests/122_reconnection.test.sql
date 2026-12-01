begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table reconnect_case(old_connection uuid default gen_random_uuid(),new_connection uuid default gen_random_uuid(),old_alias uuid default gen_random_uuid(),account_id uuid default gen_random_uuid(),actor_id uuid,transaction_id uuid,payload jsonb,import_payload jsonb,key uuid default gen_random_uuid(),result jsonb);
insert into reconnect_case(actor_id) select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account_id,'11111111-1111-4111-8111-111111111111','Conta preservada '||account_id,'BANK','INDIVIDUAL',actor_id from reconnect_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select id,'11111111-1111-4111-8111-111111111111',actor_id,'A','mock',gen_random_uuid(),10,true,'UPDATED' from reconnect_case cross join lateral(values(old_connection),(new_connection)) v(id);
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select old_alias,'11111111-1111-4111-8111-111111111111',old_connection,account_id,'old-bank-account' from reconnect_case;
update reconnect_case r set import_payload=jsonb_build_object('connectionId',old_connection,'aliasId',old_alias,'aliasVersion',1,'mode','mock','itemId',b.item_id,'connectorId',10,'isSandbox',true,
  'account',jsonb_build_object('externalId','old-bank-account','itemId',b.item_id,'type','BANK','currency','BRL','balanceCents','95025','balanceDate','2026-11-09','providerUpdatedAt','2026-11-09T04:00:00Z'),
  'transactions',jsonb_build_array(jsonb_build_object('externalId','old-transaction-id','providerId','stable-bank-transaction','providerCode',null,'externalAccountId','old-bank-account','accountType','BANK',
    'sourceDateRaw','2026-11-08','dateSemantic','CIVIL','civilDate','2026-11-08','instant',null,'description','Compra preservada','cents','1490','originalCents','-1490','originalCurrency','BRL','direction','OUT','status','POSTED','economicType','UNCLASSIFIED','providerUpdatedAt','2026-11-09T04:00:00Z')),'bills','[]'::jsonb)
  from private.bank_connections b where b.id=old_connection;
update reconnect_case r set payload=jsonb_build_object('oldAliasId',old_alias,'oldAliasVersion',1,'connectionId',new_connection,'externalAccountId','new-bank-account','itemId',b.item_id,'connectorId',10,'isSandbox',true,'mode','mock','type','BANK','currency','BRL') from private.bank_connections b where b.id=new_connection;
grant select,update on reconnect_case to service_role,authenticated;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',import_payload,1,gen_random_uuid(),'Saldo e compra anteriores')->>'ok','true','Fixture anterior importa conta e compra') from reconnect_case;
reset role;
update reconnect_case set transaction_id=(select transaction_id from private.external_transaction_refs where account_ref_id=old_alias);
update private.bank_transactions set economic_type='EXPENSE',payer_id=(select actor_id from reconnect_case) where id=(select transaction_id from reconnect_case);
create temp table reconnect_before as select to_jsonb(t) as snapshot from private.bank_transactions t where t.id=(select transaction_id from reconnect_case);
update private.bank_connections set consent_expires_at=now()-interval '1 day' where id=(select old_connection from reconnect_case);
set local role service_role;
-- [MFA removido na 0054] select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal1',payload,1,key,'Renovar conta sintética')->>'code','MFA_REQUIRED','AAL1 não renova correspondência') from reconnect_case;
select is(public.reconnect_external_account('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aal2',payload,1,key,'Renovar conta sintética')->>'code','FORBIDDEN','Outro titular não renova a conta') from reconnect_case;
select is(public.reconnect_external_account('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aal2',payload,1,key,'Renovar conta sintética')->>'code','FORBIDDEN','Outra família não renova a conta') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,2,key,'Renovar conta sintética')->>'code','VERSION_CONFLICT','Versão da conexão nova precisa coincidir') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"oldAliasVersion":2}',1,key,'Renovar conta sintética')->>'code','VERSION_CONFLICT','Versão antiga precisa coincidir') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"currency":"USD"}',1,key,'Renovar conta sintética')->>'code','VALIDATION_ERROR','Não muda a moeda da conta interna') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"type":"CREDIT_CARD"}',1,key,'Renovar conta sintética')->>'code','VALIDATION_ERROR','Não muda o tipo da conta interna') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"mode":"sandbox"}',1,key,'Renovar conta sintética')->>'code','VALIDATION_ERROR','Prova deve manter o modo da conexão') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"connectorId":999}',1,key,'Renovar conta sintética')->>'code','VALIDATION_ERROR','Prova deve identificar o conector cadastrado') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload-'oldAliasVersion',1,key,'Renovar conta sintética')->>'code','VALIDATION_ERROR','Versão antiga ausente é recusada') from reconnect_case;
reset role;
update private.bank_connections set consent_expires_at=now()-interval '1 minute' where id=(select new_connection from reconnect_case);
set local role service_role;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Renovar conta sintética')->>'code','CONSENT_EXPIRED','Nova autorização vencida não fecha alias anterior') from reconnect_case;
reset role;
update private.bank_connections set consent_expires_at=null where id=(select new_connection from reconnect_case);
select is((select count(*)::int from private.external_account_refs where id=(select old_alias from reconnect_case) and valid_until is null and version=1),1,'Erros preservam correspondência anterior ativa');
set local role service_role;
update reconnect_case set result=public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Renovar conta sintética');
select is(result->>'ok','true','CT-52: renovação explícita funciona mesmo com autorização antiga vencida') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Renovar conta sintética'),result,'Retry idempotente devolve resultado original') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"externalAccountId":"different"}',1,key,'Renovar conta sintética')->>'code','IDEMPOTENCY_CONFLICT','Mesma chave com outros dados não altera a reconexão') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Renovar conta sintética')->>'code','VERSION_CONFLICT','Outra chave com alias encerrado exige recarga') from reconnect_case;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||jsonb_build_object('oldAliasId',result->'data'->>'id'),1,gen_random_uuid(),'Repetir referência sem mudança')->>'code','VALIDATION_ERROR','Não encerra e recria a mesma correspondência sem mudança') from reconnect_case;
reset role;
select is((select count(*)::int from private.external_account_refs where id=(select old_alias from reconnect_case) and valid_until is not null and version=2),1,'Alias anterior é encerrado e versionado, sem exclusão');
select is((select account_id from private.external_account_refs where id=(select (result->'data'->>'id')::uuid from reconnect_case)),(select account_id from reconnect_case),'Nova referência mantém UUID da conta interna');
select is((select status from private.bank_connections where id=(select old_connection from reconnect_case)),'ARCHIVED','Conexão anterior sem outras contas é arquivada');
select is((select version from private.bank_connections where id=(select old_connection from reconnect_case)),2,'Arquivamento invalida versões antigas');
select is((select to_jsonb(t) from private.bank_transactions t where id=(select transaction_id from reconnect_case)),(select snapshot from reconnect_before),'Reconexão não altera movimento nem classificação');
select is((select count(*)::int from public.imported_transactions_read where connection_id=(select old_connection from reconnect_case)),1,'Histórico da conexão encerrada continua consultável');
select is((select count(*)::int from public.audit_events where action='connection.reconnect' and entity_id=(select (result->'data'->>'id')::uuid from reconnect_case)),1,'Reconexão tem exatamente um evento auditável');
update reconnect_case r set import_payload=import_payload||jsonb_build_object('connectionId',new_connection,'aliasId',result->'data'->>'id','aliasVersion',1,'itemId',payload->>'itemId',
  'account',(import_payload->'account')||jsonb_build_object('externalId','new-bank-account','itemId',payload->>'itemId','balanceCents','123','providerUpdatedAt','2026-11-09T03:00:00Z'),
  'transactions',jsonb_build_array((import_payload->'transactions'->0)||'{"externalId":"new-transaction-id","externalAccountId":"new-bank-account","providerUpdatedAt":"2026-11-09T03:00:00Z"}'));
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(import_payload,'{account,providerUpdatedAt}','null'),1,gen_random_uuid(),'Primeira leitura sem timestamp')->>'ok','true','Primeira leitura da referência nova pode não ter timestamp') from reconnect_case;
reset role;
select is((select balance_cents from private.accounts where id=(select account_id from reconnect_case)),95025::bigint,'Nova referência sem timestamp também preserva saldo conhecido');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',import_payload,1,gen_random_uuid(),'Lote da conta reconectada')->>'ok','true','Nova conta pode importar os dados disponíveis') from reconnect_case;
reset role;
select is((select balance_cents from private.accounts where id=(select account_id from reconnect_case)),95025::bigint,'Snapshot mais antigo na nova referência não regride saldo');
select is((select transaction_id from private.external_transaction_refs where account_ref_id=(select (result->'data'->>'id')::uuid from reconnect_case) and external_id='new-transaction-id'),(select transaction_id from reconnect_case),'Referência forte na reconexão conserva UUID do movimento');
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from reconnect_case)),1,'Nova identidade externa não duplica compra histórica');
update reconnect_case set import_payload=jsonb_set(import_payload,'{account}',import_payload->'account'||'{"balanceCents":"96000","balanceDate":"2026-11-10","providerUpdatedAt":"2026-11-10T03:00:00Z"}');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',import_payload,1,gen_random_uuid(),'Snapshot atualizado na nova conta')->>'ok','true','Novo snapshot válido é recebido') from reconnect_case;
reset role;
select is((select balance_cents from private.accounts where id=(select account_id from reconnect_case)),96000::bigint,'Snapshot realmente mais recente atualiza saldo');
update reconnect_case set import_payload=jsonb_set(import_payload,'{account}',import_payload->'account'||'{"balanceCents":"1","providerUpdatedAt":null}');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',import_payload,1,gen_random_uuid(),'Snapshot sem data de atualização')->>'ok','true','Ausência de timestamp não destrói histórico') from reconnect_case;
reset role;
select is((select balance_cents from private.accounts where id=(select account_id from reconnect_case)),96000::bigint,'Snapshot sem timestamp não substitui saldo conhecido');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($$select public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2','{}',1,gen_random_uuid(),'Prova inventada')$$,'42501',null,'JWT humano não fabrica prova externa');
reset role;
create temp table reconnect_other(id uuid default gen_random_uuid(),item_id uuid default gen_random_uuid(),alias_id uuid default gen_random_uuid(),mode text,owner_id uuid,slot text);
insert into reconnect_other(mode,owner_id,slot) select 'sandbox',actor_id,'A' from reconnect_case;
insert into reconnect_other(mode,owner_id,slot) select 'mock',id,'B' from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select id,'11111111-1111-4111-8111-111111111111',owner_id,slot,mode,item_id,10,true,'UPDATED' from reconnect_other;
grant select on reconnect_other to service_role;
set local role service_role;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',c.payload||jsonb_build_object('oldAliasId',c.result->'data'->>'id','oldAliasVersion',1,'connectionId',o.id,'itemId',o.item_id,'mode','sandbox'),1,gen_random_uuid(),'Mudar modo indevidamente')->>'code','FORBIDDEN','Conta reconectada não é promovida entre modos') from reconnect_case c cross join reconnect_other o where o.mode='sandbox';
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',c.payload||jsonb_build_object('oldAliasId',c.result->'data'->>'id','oldAliasVersion',1,'connectionId',o.id,'itemId',o.item_id),1,gen_random_uuid(),'Mudar titular indevidamente')->>'code','FORBIDDEN','Reconexão não transfere titularidade ao outro integrante') from reconnect_case c cross join reconnect_other o where o.slot='B';
reset role;
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from reconnect_case)),1,'Tentativa cruzada conserva histórico');
select ok(not has_function_privilege('anon','public.reconnect_external_account(uuid,text,jsonb,integer,uuid,text)','EXECUTE'),'Anônimo não executa reconexão');
select ok(has_function_privilege('service_role','public.reconnect_external_account(uuid,text,jsonb,integer,uuid,text)','EXECUTE'),'Ingresso de servidor tem execução explícita');
create temp table reconnect_edges(connection_id uuid default gen_random_uuid(),item_id uuid default gen_random_uuid(),alias_one uuid default gen_random_uuid(),alias_two uuid default gen_random_uuid(),other_account uuid default gen_random_uuid(),payload jsonb,result jsonb);
insert into reconnect_edges default values;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select e.other_account,'11111111-1111-4111-8111-111111111111','Outra conta '||e.other_account,'BANK','INDIVIDUAL',c.actor_id from reconnect_edges e cross join reconnect_case c;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select e.connection_id,'11111111-1111-4111-8111-111111111111',c.actor_id,'A','mock',e.item_id,10,true,'UPDATED' from reconnect_edges e cross join reconnect_case c;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select v.id,'11111111-1111-4111-8111-111111111111',e.connection_id,c.account_id,v.external_id from reconnect_edges e cross join reconnect_case c cross join lateral(values(e.alias_one,'edge-one'),(e.alias_two,'edge-two')) v(id,external_id);
insert into private.external_account_refs(household_id,connection_id,account_id,external_account_id)
  select '11111111-1111-4111-8111-111111111111',c.new_connection,e.other_account,'occupied-account' from reconnect_edges e cross join reconnect_case c;
update reconnect_edges e set payload=c.payload||jsonb_build_object('oldAliasId',e.alias_one,'externalAccountId','occupied-account') from reconnect_case c;
grant select,update on reconnect_edges to service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Referência já usada por outra conta')->>'code','VERSION_CONFLICT','Referência de outra conta interna não é reassociada') from reconnect_edges;
reset role;
select is((select count(*)::int from private.external_account_refs where id=(select alias_one from reconnect_edges) and valid_until is null),1,'Conflito de destino não encerra a referência anterior');
update reconnect_edges set payload=payload||'{"externalAccountId":"new-bank-account"}';
set local role service_role;
update reconnect_edges set result=public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Confirmar correspondência já preparada');
select is(result->>'ok','true','Correspondência já preparada para a mesma conta pode ser reutilizada') from reconnect_edges;
select is((select result->'data'->>'id' from reconnect_edges),(select result->'data'->>'id' from reconnect_case),'Reuso mantém alias de destino existente');
reset role;
select is((select status from private.bank_connections where id=(select connection_id from reconnect_edges)),'ACTIVE','Conexão anterior com outra referência ativa permanece ativa');
update reconnect_edges set payload=payload||jsonb_build_object('oldAliasId',alias_two,'connectionId',connection_id,'itemId',item_id,'externalAccountId','edge-replacement');
set local role service_role;
update reconnect_edges set result=public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Substituir referência na mesma conexão');
select is(result->>'ok','true','Mudança de referência na mesma conexão é explícita e permitida') from reconnect_edges;
reset role;
select is((select status from private.bank_connections where id=(select connection_id from reconnect_edges)),'ACTIVE','Substituição dentro da conexão não a arquiva');
select is((select account_id from private.external_account_refs where id=(select (result->'data'->>'id')::uuid from reconnect_edges)),(select account_id from reconnect_case),'Substituição na mesma conexão conserva a conta interna');
create temp table personal_reconnect(old_id uuid default gen_random_uuid(),new_id uuid default gen_random_uuid(),old_alias uuid default gen_random_uuid(),old_item uuid default gen_random_uuid(),new_item uuid default gen_random_uuid(),payload jsonb,result jsonb);
insert into personal_reconnect default values;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select v.id,'11111111-1111-4111-8111-111111111111',c.actor_id,'A','personal',v.item,10,false,'UPDATED' from personal_reconnect p cross join reconnect_case c cross join lateral(values(p.old_id,p.old_item),(p.new_id,p.new_item)) v(id,item);
insert into private.bank_connections(household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select household_id,id,'B','personal',gen_random_uuid(),10,false,'UPDATED' from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select p.old_alias,'11111111-1111-4111-8111-111111111111',p.old_id,c.account_id,'personal-old' from personal_reconnect p cross join reconnect_case c;
update personal_reconnect set payload=jsonb_build_object('oldAliasId',old_alias,'oldAliasVersion',1,'connectionId',new_id,'externalAccountId','personal-new','itemId',new_item,'connectorId',10,'isSandbox',false,'mode','personal','type','BANK','currency','BRL');
update public.households set pluggy_family_status='UNVERIFIED' where id='11111111-1111-4111-8111-111111111111';
grant select,update on personal_reconnect to service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Contrato local sem API pessoal')->>'code','FORBIDDEN','Gate familiar é revalidado atomicamente na reconexão') from personal_reconnect;
reset role;
update public.households set pluggy_family_status='APPROVED' where id='11111111-1111-4111-8111-111111111111';
set local role service_role;
update personal_reconnect set result=public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Contrato local sem API pessoal');
select is(result->>'ok','true','Prova SQL sintética aprovada satisfaz o gate familiar') from personal_reconnect;
reset role;
update public.households set pluggy_family_status='UNVERIFIED' where id='11111111-1111-4111-8111-111111111111';
update personal_reconnect p set payload=c.import_payload||jsonb_build_object('connectionId',p.new_id,'aliasId',p.result->'data'->>'id','mode','personal','itemId',p.new_item,'isSandbox',false,
  'account',c.import_payload->'account'||jsonb_build_object('externalId','personal-new','itemId',p.new_item),'transactions','[]'::jsonb) from reconnect_case c;
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Gate retirado entre consulta e lote')->>'code','FORBIDDEN','Gate familiar também é revalidado sob lock antes do lote') from personal_reconnect;
reset role;
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from reconnect_case)),1,'Contrato de gate não cria movimento pessoal');
select is((select balance_cents from private.accounts where id=(select account_id from reconnect_case)),96000::bigint,'Gate recusado não altera saldo');
set local role service_role;
select is(public.link_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_build_object('connectionId',p.new_id,'accountId',c.account_id,'externalAccountId','personal-extra','itemId',p.new_item,'type','BANK','currency','BRL'),0,gen_random_uuid(),'Gate retirado antes de vincular conta')->>'code','FORBIDDEN','Gate familiar é revalidado atomicamente também no vínculo inicial') from personal_reconnect p cross join reconnect_case c;
reset role;
select is((select count(*)::int from private.external_account_refs where connection_id=(select new_id from personal_reconnect)),1,'Vínculo recusado não cria outro alias');
select is((select count(*)::int from public.audit_events where action='connection.alias' and changes->'after'->>'connectionId'=(select new_id::text from personal_reconnect)),0,'Vínculo recusado não produz auditoria de sucesso');
update public.households set pluggy_family_status='APPROVED' where id='11111111-1111-4111-8111-111111111111';
set local role service_role;
select is(public.link_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_build_object('connectionId',p.new_id,'accountId',c.account_id,'externalAccountId','personal-extra','itemId',p.new_item,'type','BANK','currency','BRL'),0,gen_random_uuid(),'Contrato SQL com gate aprovado')->>'ok','true','Gate aprovado permite correspondência sintética válida') from personal_reconnect p cross join reconnect_case c;
reset role;
update public.households set pluggy_family_status='UNVERIFIED' where id='11111111-1111-4111-8111-111111111111';
update private.accounts set ownership='JOINT',owner_id=null where id=(select account_id from reconnect_case);
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select o.alias_id,'11111111-1111-4111-8111-111111111111',o.id,c.account_id,'isolated-'||o.slot from reconnect_other o cross join reconnect_case c;
alter table reconnect_other add column payload jsonb;
update reconnect_other o set payload=c.import_payload||jsonb_build_object('connectionId',o.id,'aliasId',o.alias_id,'aliasVersion',1,'mode',o.mode,'itemId',o.item_id,
  'account',c.import_payload->'account'||jsonb_build_object('externalId','isolated-'||o.slot,'itemId',o.item_id,'balanceCents',null,'balanceDate',null),
  'transactions',jsonb_build_array(c.import_payload->'transactions'->0||jsonb_build_object('externalAccountId','isolated-'||o.slot))) from reconnect_case c;
set local role service_role;
select is(public.import_connection_batch(case slot when 'A' then 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid else 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid end,'aal2',payload,1,gen_random_uuid(),'Identidade isolada por modo e titular')->>'ok','true','Contrato de identidade forte isolada: '||slot||'/'||mode) from reconnect_other order by slot;
reset role;
select is((select count(distinct r.transaction_id)::int from private.external_transaction_refs r join reconnect_other o on o.alias_id=r.account_ref_id),2,'Mesmo providerId em outro modo ou titular não une identidades');
select is((select count(*)::int from private.external_transaction_refs r join reconnect_other o on o.alias_id=r.account_ref_id where r.transaction_id=(select transaction_id from reconnect_case)),0,'Identidade original não recebe aliases de outro modo ou titular');
select lives_ok($$set constraints all immediate$$,'Reconexões mantêm todas as constraints adiadas');
select * from finish();
rollback;
