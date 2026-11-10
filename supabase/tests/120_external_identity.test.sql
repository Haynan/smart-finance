begin;
create extension if not exists pgtap with schema extensions;
select plan(24);
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table identity_case(connection_id uuid,alias_id uuid,account_id uuid,actor_id uuid,payload jsonb,result jsonb,transaction_id uuid);
insert into identity_case select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),id,null,null,null from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,'11111111-1111-4111-8111-111111111111','Identidade sintética '||account_id,'BANK','INDIVIDUAL',actor_id from identity_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection_id,'11111111-1111-4111-8111-111111111111',actor_id,'A','mock',gen_random_uuid(),10,true,'UPDATED' from identity_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select alias_id,'11111111-1111-4111-8111-111111111111',connection_id,account_id,'33333333-3333-4333-8333-333333333333' from identity_case;
update identity_case c set payload=jsonb_build_object('connectionId',c.connection_id,'aliasId',c.alias_id,'aliasVersion',1,'mode','mock','itemId',b.item_id,'connectorId',10,'isSandbox',true,
  'account',jsonb_build_object('externalId','33333333-3333-4333-8333-333333333333','itemId',b.item_id,'type','BANK','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt','2026-11-09T02:00:00Z'),
  'transactions',jsonb_build_array(jsonb_build_object('externalId','old-provider-id','providerId','stable-bank-id','providerCode','NSU-A','externalAccountId','33333333-3333-4333-8333-333333333333','accountType','BANK',
    'sourceDateRaw','2026-11-09T01:00:00Z','dateSemantic','INSTANT','civilDate','2026-11-08','instant','2026-11-09T01:00:00Z',
    'description','Compra original','cents','1490','originalCents','-1490','originalCurrency','BRL','direction','OUT','status','PENDING','economicType','UNCLASSIFIED','providerUpdatedAt','2026-11-09T02:00:00Z')),'bills','[]'::jsonb)
  from private.bank_connections b where b.id=c.connection_id;
create temp table identity_original as select payload->'transactions'->0 as entry from identity_case;
grant select,update on identity_case to service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update identity_case set result=public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Primeira identidade sintética');
select is(result->>'ok','true','US-04-03: identidade inicial importada') from identity_case;
reset role;
update identity_case set transaction_id=(select transaction_id from private.external_transaction_refs where account_ref_id=alias_id and external_id='old-provider-id');
update private.bank_transactions set economic_type='EXPENSE',payer_id=(select actor_id from identity_case) where id=(select transaction_id from identity_case);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"providerId":"renamed-bank-id","providerCode":"NSU-B","providerUpdatedAt":"2026-11-09T03:00:00Z"}'),1,gen_random_uuid(),'Referência atualizada pelo provedor')->>'ok','true','ID principal conhecido pode informar outra referência sem apagar a anterior') from identity_case;
reset role;
update identity_case set payload=jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"new-provider-id","description":"Legenda atualizada","status":"POSTED","providerUpdatedAt":"2026-11-09T03:00:00Z"}');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Novo ID da mesma referência')->>'ok','true','Novo ID com referência bancária forte é recebido') from identity_case;
reset role;
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from identity_case)),1,'Referência forte mantém uma única identidade interna');
select is((select transaction_id from private.external_transaction_refs where account_ref_id=(select alias_id from identity_case) and external_id='new-provider-id'),(select transaction_id from identity_case),'Novo ID vira alias da identidade interna original');
select is((select count(*)::int from public.imported_transactions_read where connection_id=(select connection_id from identity_case)),1,'Histórico não conta aliases como compras separadas');
select is((select instant from public.imported_transactions_read where connection_id=(select connection_id from identity_case) and transaction_id=(select transaction_id from identity_case)),'2026-11-09T01:00:00.000Z','DTO conserva instante ISO após criar novo alias');
select is((select original_description from private.bank_transactions where id=(select transaction_id from identity_case)),'Legenda atualizada','Descrição atualiza pela referência forte');
select is((select count(*)::int from private.bank_transactions where id=(select transaction_id from identity_case) and economic_type='EXPENSE' and payer_id=(select actor_id from identity_case) and status='POSTED'),1,'PENDING para POSTED conserva classificação e pagador');
select is((select version from private.bank_transactions where id=(select transaction_id from identity_case)),2,'Mudança de conteúdo invalida a versão anterior da classificação');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
create temp table identity_purchase as select public.create_commitment(p,public.preview_commitment(p)->'data',0,gen_random_uuid(),'Compra sintética para verificar preservação') as result from
  (select '{"description":"Compra preservada na sincronização","period":"2026-11-01","dueDate":"2026-11-08","total":"1490","components":[{"description":"Componente aprovado","kind":"BASE","cents":"1490","policy":{"mode":"HALF"}}]}'::jsonb p) input;
select is((select result->>'ok' from identity_purchase),'true','Compra real da fixture aprova componentes e shares');
alter table identity_case add column obligation_id uuid,add column payment_id uuid default gen_random_uuid();
update identity_case set obligation_id=(select (result->'data'->>'id')::uuid from identity_purchase);
insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents) select '11111111-1111-4111-8111-111111111111',transaction_id,obligation_id,1490 from identity_case;
insert into private.payments(id,household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at)
  select c.payment_id,'11111111-1111-4111-8111-111111111111',c.transaction_id,1490,'2026-11-08','2026-11-08','CONFIRMED',c.actor_id,m.id,c.actor_id,c.actor_id,now()
  from identity_case c join public.household_members m on m.household_id='11111111-1111-4111-8111-111111111111' and m.member_order=1;
insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents)
  select '11111111-1111-4111-8111-111111111111',c.payment_id,1,m.id,case m.member_order when 0 then 1490 else 0 end
  from identity_case c cross join public.household_members m where m.household_id='11111111-1111-4111-8111-111111111111';
insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents)
  select '11111111-1111-4111-8111-111111111111',payment_id,1,obligation_id,1490,745,745 from identity_case;
insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
  select '11111111-1111-4111-8111-111111111111',c.payment_id,1,m.id,case m.member_order when 0 then 745 else -745 end,'2026-11-08','APPLY'
  from identity_case c cross join public.household_members m where m.household_id='11111111-1111-4111-8111-111111111111';
select lives_ok($$set constraints all immediate$$,'Fixture conciliada satisfaz as constraints financeiras reais');
set constraints all deferred;
create temp view identity_graph as select jsonb_build_object(
  'obligation',(select to_jsonb(o) from private.obligations o where o.id=c.obligation_id),
  'components',(select jsonb_agg(to_jsonb(b) order by b.id) from private.obligation_components b where b.obligation_id=c.obligation_id),
  'shares',(select jsonb_agg(to_jsonb(s) order by s.component_id,s.member_id) from private.component_shares s join private.obligation_components b on b.id=s.component_id where b.obligation_id=c.obligation_id),
  'payment',(select to_jsonb(p) from private.payments p where p.id=c.payment_id),
  'allocations',(select jsonb_agg(to_jsonb(a) order by a.id) from private.payment_allocations a where a.payment_id=c.payment_id),
  'postings',(select jsonb_agg(to_jsonb(s) order by s.id) from private.settlement_postings s where s.payment_id=c.payment_id)) as snapshot from identity_case c;
create temp table identity_before as select * from identity_graph;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
update identity_case set payload=jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"changed-provider-id","originalCents":"-1000","originalCurrency":"USD","cents":null,"providerUpdatedAt":"2026-11-09T04:00:00Z"}');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Revisão financeira com ID novo')->'data'->>'review','1','Mudança financeira com ID novo não substitui a identidade aprovada') from identity_case;
reset role;
select is((select count(*)::int from public.imported_transactions_read where connection_id=(select connection_id from identity_case) and transaction_id=(select transaction_id from identity_case) and cents='1490' and original_cents='-1490' and original_currency='BRL' and needs_review),1,'Histórico mostra base anterior e revisão pendente sem misturar moedas');
select is((select version from private.bank_transactions where id=(select transaction_id from identity_case)),3,'Nova revisão financeira também invalida prévias antigas');
select is((select snapshot from identity_graph),(select snapshot from identity_before),'CT-17/56: componentes, shares, pagamento e postings persistidos ficam idênticos');
select lives_ok($$set constraints all immediate$$,'Revisão recebida conserva integridade do grafo confirmado');
set constraints all deferred;
update identity_case set payload=jsonb_set(payload,'{transactions,0}',(select entry from identity_original)||'{"externalId":"new-provider-id","description":"Legenda atualizada","status":"PENDING","providerUpdatedAt":"2026-11-09T05:00:00Z"}');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Banco voltou a informar pendência')->'data'->>'review','1','Retorno POSTED para PENDING requer revisão') from identity_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Repetir a mesma pendência')->>'ok','true','Repetição da revisão é idempotente pelos dados de origem') from identity_case;
reset role;
select is((select status from private.bank_transactions where id=(select transaction_id from identity_case)),'POSTED','Estado bancário aprovado permanece até a revisão explícita');
select is((select version from private.bank_transactions where id=(select transaction_id from identity_case)),4,'Mesma revisão repetida não avança novamente a versão');
select is((select snapshot from identity_graph),(select snapshot from identity_before),'Retorno a PENDING não reverte pagamento, componentes ou postings');
create temp table identity_reconnection(id uuid default gen_random_uuid(),item_id uuid default gen_random_uuid(),payload jsonb);
insert into identity_reconnection default values;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select r.id,'11111111-1111-4111-8111-111111111111',c.actor_id,'A','mock',r.item_id,10,true,'UPDATED' from identity_reconnection r cross join identity_case c;
update identity_reconnection r set payload=jsonb_build_object('oldAliasId',c.alias_id,'oldAliasVersion',1,'connectionId',r.id,'externalAccountId','reconnected-bank-account','itemId',r.item_id,'connectorId',10,'isSandbox',true,'mode','mock','type','BANK','currency','BRL') from identity_case c;
grant select on identity_reconnection to service_role;
set local role service_role;
select is(public.reconnect_external_account('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Reconectar conta com pagamento confirmado')->>'ok','true','Conta com pagamento confirmado pode ser reconectada') from identity_reconnection;
reset role;
select is((select snapshot from identity_graph),(select snapshot from identity_before),'CT-52/56: reconexão preserva integralmente componentes, shares, pagamento e postings');
select * from finish();
rollback;
