begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table fingerprint_case(connection_id uuid default gen_random_uuid(),other_connection uuid default gen_random_uuid(),foreign_connection uuid default gen_random_uuid(),first jsonb,second jsonb,foreign_result jsonb);
insert into fingerprint_case default values;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select c.id,m.household_id,m.id,'A','mock',gen_random_uuid(),10,true,'UPDATED'
    from fingerprint_case f cross join lateral unnest(array[f.connection_id,f.other_connection]) c(id) join public.household_members m on m.user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select f.foreign_connection,m.household_id,m.id,'A','mock',gen_random_uuid(),10,true,'UPDATED' from fingerprint_case f join public.household_members m on m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
grant select,update on fingerprint_case to service_role,authenticated;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update fingerprint_case set first=public.fingerprint_transaction_counterparties(connection_id,'[null,{"type":"CPF","value":"01234567890"},{"type":"CNPJ","value":"01234567000189"}]'),
  second=public.fingerprint_transaction_counterparties(other_connection,'[null,{"type":"CPF","value":"01234567890"},{"type":"CNPJ","value":"01234567000189"}]'),
  foreign_result=public.fingerprint_transaction_counterparties(foreign_connection,'[null,{"type":"CPF","value":"01234567890"},{"type":"CNPJ","value":"01234567000189"}]');
select is(first->>'ok','true','RPC de HMAC usa conexão registrada') from fingerprint_case;
select is(first->'data'->'fingerprints'->0,'null'::jsonb,'Documento ausente continua sem identidade presumida') from fingerprint_case;
select matches(first->'data'->'fingerprints'->>1,'^[a-f0-9]{64}$','CPF completo produz chave opaca não nula') from fingerprint_case;
select matches(first->'data'->'fingerprints'->>2,'^[a-f0-9]{64}$','CNPJ completo produz chave opaca não nula') from fingerprint_case;
select is(first->'data'->'fingerprints',second->'data'->'fingerprints','Conexões da mesma família conservam identidade estável') from fingerprint_case;
select isnt(first->'data'->'fingerprints'->1,foreign_result->'data'->'fingerprints'->1,'Famílias distintas não compartilham pseudônimo do CPF') from fingerprint_case;
select isnt(first->'data'->'fingerprints'->2,foreign_result->'data'->'fingerprints'->2,'Famílias distintas não compartilham pseudônimo do CNPJ') from fingerprint_case;
select is(public.fingerprint_transaction_counterparties(connection_id,'[{"type":"CPF","value":"***34567890"},{"type":"CPF","value":"00000000000"},{"type":"CPF","value":"123"},{"type":"OTHER","value":"01234567890"}]')->'data'->'fingerprints','[null,null,null,null]'::jsonb,'Máscara, repetição, comprimento e tipo inválidos não identificam contraparte') from fingerprint_case;
select is(public.fingerprint_transaction_counterparties(gen_random_uuid(),'[]')->>'code','FORBIDDEN','Família não é aceita arbitrariamente do chamador');
select is(public.fingerprint_transaction_counterparties(connection_id,jsonb_build_array(select_null))->>'ok','true','Lista de ausentes é estável') from fingerprint_case cross join (select null::jsonb select_null) n;
reset role;
select is((select count(*)::int from private.classification_identity_keys where household_id in('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222')),2,'Uma chave aleatória por família, sem copiar segredos entre contas');
select ok((select bool_and(octet_length(key)=32) from private.classification_identity_keys),'HMAC usa chave aleatória de 32 bytes');
select ok(not has_table_privilege('authenticated','private.classification_identity_keys','SELECT'),'Navegador não lê chave HMAC');
select ok(not has_function_privilege('authenticated','public.fingerprint_transaction_counterparties(uuid,jsonb)','EXECUTE'),'Navegador não executa ingresso de identidade');
select is((select count(*)::int from information_schema.columns where table_schema='public' and table_name in('classification_rules_read','classification_rule_applications_read','review_transactions_read') and column_name='counterparty_key'),0,'Views não publicam fingerprint privado');
select is((select count(*)::int from private.operation_keys where operation='fingerprint_transaction_counterparties'),0,'Documentos transitórios não entram em chave de idempotência');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select throws_ok($$select public.fingerprint_transaction_counterparties(gen_random_uuid(),'[]')$$,'42501',null,'Sessão humana não pede pseudônimos de outras conexões');
reset role;
select * from finish();
rollback;
