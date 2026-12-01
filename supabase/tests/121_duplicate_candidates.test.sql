begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table duplicate_case(connection_id uuid,alias_id uuid,account_id uuid,actor_id uuid,payload jsonb,result jsonb,transaction_id uuid);
insert into duplicate_case select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),id,null,null,null from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,'11111111-1111-4111-8111-111111111111','Coincidência sintética '||account_id,'BANK','INDIVIDUAL',actor_id from duplicate_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection_id,'11111111-1111-4111-8111-111111111111',actor_id,'A','mock',gen_random_uuid(),10,true,'UPDATED' from duplicate_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select alias_id,'11111111-1111-4111-8111-111111111111',connection_id,account_id,'33333333-3333-4333-8333-333333333333' from duplicate_case;
update duplicate_case c set payload=jsonb_build_object('connectionId',c.connection_id,'aliasId',c.alias_id,'aliasVersion',1,'mode','mock','itemId',b.item_id,'connectorId',10,'isSandbox',true,
  'account',jsonb_build_object('externalId','33333333-3333-4333-8333-333333333333','itemId',b.item_id,'type','BANK','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt','2026-11-09T02:00:00Z'),
  'transactions',jsonb_build_array(jsonb_build_object('externalId','old-provider-id','providerId','stable-bank-id','providerCode','NSU-A','externalAccountId','33333333-3333-4333-8333-333333333333','accountType','BANK',
    'sourceDateRaw','2026-11-09T01:00:00Z','dateSemantic','INSTANT','civilDate','2026-11-08','instant','2026-11-09T01:00:00Z',
    'description','Compra original','cents','1490','originalCents','-1490','originalCurrency','BRL','direction','OUT','status','PENDING','economicType','UNCLASSIFIED','providerUpdatedAt','2026-11-09T02:00:00Z')),'bills','[]'::jsonb)
  from private.bank_connections b where b.id=c.connection_id;
grant select,update on duplicate_case to service_role,authenticated;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Primeira compra sintética')->>'ok','true','US-04-03: primeira compra importada') from duplicate_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"legit-second","providerId":"distinct-bank-id","providerCode":"NSU-other"}'),1,gen_random_uuid(),'Segunda compra real igual')->>'ok','true','Segunda compra com outro ID é preservada') from duplicate_case;
reset role;
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from duplicate_case)),2,'CT-15: duas compras iguais continuam distintas');
select has_view('public','duplicate_candidates_read','Possíveis coincidências têm leitura protegida');
select is((select count(*)::int from private.duplicate_candidates where account_id=(select account_id from duplicate_case)),1,'Coincidência gera sugestão em vez de exclusão');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Repetir compra sintética')->>'ok','true','Página repetida pode sugerir revisão sem duplicar') from duplicate_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"providerCode":"NSU-B","providerUpdatedAt":"2026-11-09T03:00:00Z"}'),1,gen_random_uuid(),'Referência atualizada')->>'ok','true','Nova referência do mesmo ID é recebida') from duplicate_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"third-reference","providerId":"third-bank-id","providerCode":"NSU-A","description":"Identificação mudou","cents":"1600","originalCents":"-1600","sourceDateRaw":"2026-11-10","civilDate":"2026-11-10","dateSemantic":"CIVIL","instant":null,"providerUpdatedAt":"2026-11-10T03:00:00Z"}'),1,gen_random_uuid(),'Referência antiga com dados alterados')->>'ok','true','Referência antiga informa possível associação, sem merge automático') from duplicate_case;
reset role;
select is((select count(*)::int from private.duplicate_candidates where account_id=(select account_id from duplicate_case)),2,'Repetição conserva uma sugestão por par');
select is((select count(*)::int from private.duplicate_candidates where account_id=(select account_id from duplicate_case) and match_kind='BANK_REFERENCE' and matched_value='NSU-A'),1,'Referência anterior permanece disponível para candidaturas');
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from duplicate_case)),3,'Coincidência de referência também preserva registros distintos');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions}',jsonb_build_array(
  payload->'transactions'->0||'{"externalId":"usd-1","providerId":"usd-bank-1","providerCode":null,"originalCurrency":"USD","cents":null,"originalCents":"-1000"}',
  payload->'transactions'->0||'{"externalId":"eur-1","providerId":"eur-bank-1","providerCode":null,"originalCurrency":"EUR","cents":null,"originalCents":"-1000"}',
  payload->'transactions'->0||'{"externalId":"usd-2","providerId":"usd-bank-2","providerCode":null,"originalCurrency":"USD","cents":null,"originalCents":"-1000"}')),1,gen_random_uuid(),'Moedas estrangeiras em revisão')->>'ok','true','Registros estrangeiros sem conversão são recebidos') from duplicate_case;
reset role;
select is((select count(*)::int from private.duplicate_candidates where account_id=(select account_id from duplicate_case)),3,'Moedas iguais podem coincidir sem serem mescladas');
select is((select count(*)::int from private.duplicate_candidates c join private.bank_transactions a on a.id=c.first_transaction_id join private.bank_transactions b on b.id=c.second_transaction_id where c.account_id=(select account_id from duplicate_case) and a.cents is null and b.cents is null and a.original_currency<>b.original_currency),0,'Ausência de BRL não confunde USD com EUR');
insert into private.bank_transactions(household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,reported_by)
  select '11111111-1111-4111-8111-111111111111',account_id,'2026-11-10','2026-11-10','Identificação mudou',1600,'OUT','UNCLASSIFIED',actor_id from duplicate_case;
update duplicate_case set payload=jsonb_set(payload,'{transactions,0}',(select data from private.external_transaction_refs where account_ref_id=alias_id and external_id='third-reference'));
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Conferir relato manual coincidente')->>'ok','true','Importação pode sinalizar relato manual coincidente') from duplicate_case;
reset role;
select is((select count(*)::int from private.duplicate_candidates where account_id=(select account_id from duplicate_case)),4,'Relato manual ganha sugestão própria, sem ser apagado');
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from duplicate_case)),7,'Todas as origens financeiras legítimas permanecem no histórico');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.duplicate_candidates_read where account_id=(select account_id from duplicate_case)),4,'Integrante autorizado confere sugestões localmente');
select ok((select bool_and(jsonb_typeof(first_record->'cents') in('string','null') and jsonb_typeof(second_record->'cents') in('string','null')) from public.duplicate_candidates_read where account_id=(select account_id from duplicate_case)),'Valores do DTO são texto ou ausência explícita');
select throws_ok($$delete from private.duplicate_candidates$$,'42501',null,'Sugestão não é removida diretamente por JWT');
select throws_ok($$select private.remember_transaction_identifiers(null,'inventado',null)$$,'42501',null,'JWT não forja aliases bancários');
reset role;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.duplicate_candidates_read where account_id=(select account_id from duplicate_case)),0,'Outra família não lê candidatos');
select is((select count(*)::int from private.transaction_identity_aliases where ref_id in(select id from private.external_account_refs where account_id=(select account_id from duplicate_case))),0,'Outra família não lê aliases');
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
set local role authenticated;
-- [MFA removido na 0054] select is((select count(*)::int from public.duplicate_candidates_read where account_id=(select account_id from duplicate_case)),0,'AAL1 não lê candidatos financeiros');
reset role;
select * from finish();
rollback;
