begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table ingress_case as select gen_random_uuid() as account,gen_random_uuid() as connection,gen_random_uuid() as alias,gen_random_uuid() as item,
 coalesce((nullif(current_setting('test.card_transaction_input',true),'')::jsonb->>'externalAccountId')::uuid,gen_random_uuid()) as external_account,gen_random_uuid() as key,null::uuid as bill,null::uuid as source,null::jsonb as payload,null::jsonb as receipt,null::jsonb as grouped,
 (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') as actor,
 (select count(*) from private.payments) as payments,(select count(*) from private.settlement_postings) as postings;
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account,'11111111-1111-4111-8111-111111111111','Ingresso sintético '||account,'CREDIT_CARD','INDIVIDUAL',actor from ingress_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status) select connection,'11111111-1111-4111-8111-111111111111',actor,'A','mock',item::text,0,true,'UPDATED' from ingress_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id) select alias,'11111111-1111-4111-8111-111111111111',connection,account,external_account::text from ingress_case;
update ingress_case set payload=jsonb_build_object('connectionId',connection,'aliasId',alias,'aliasVersion',1,'mode','mock','itemId',item,'connectorId',0,'isSandbox',true,
 'account',jsonb_build_object('externalId',external_account,'itemId',item,'type','CREDIT_CARD','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt',null),
 'transactions',case when nullif(current_setting('test.card_transaction_input',true),'') is null then '[]'::jsonb else jsonb_build_array(current_setting('test.card_transaction_input')::jsonb) end,'bills',jsonb_build_array(coalesce(nullif(current_setting('test.card_bill_input',true),'')::jsonb,
 '{"externalId":"incomplete","dueDate":null,"closingDate":null,"totalCents":null,"originalTotalCents":null,"currency":"BRL","payments":null,"financeCharges":null}'::jsonb)));
grant select,update on ingress_case to authenticated,service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update ingress_case set receipt=public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Importar fatura sintética incompleta');
select is(receipt->>'ok','true','Ingresso autorizado real aceita ausência explícita') from ingress_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Importar fatura sintética incompleta'),receipt,'Replay incompleto devolve recibo exato') from ingress_case;
-- [MFA removido na 0054] select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal1',payload,1,gen_random_uuid(),'Sem segundo fator')->>'code','MFA_REQUIRED','Ausências não relaxam autorização') from ingress_case;
select is(public.import_connection_batch('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aal2',payload,1,gen_random_uuid(),'Outro titular')->>'code','FORBIDDEN','Titularidade continua obrigatória') from ingress_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{bills,0,dueDate}','"2058-02-30"'),1,gen_random_uuid(),'Data inválida')->>'code','VALIDATION_ERROR','Data presente inválida recusada') from ingress_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{bills,0,closingDate}','"2058-02-30"'),1,gen_random_uuid(),'Fechamento inválido')->>'code','VALIDATION_ERROR','Fechamento presente inválido recusado') from ingress_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(jsonb_set(payload,'{bills,0,originalTotalCents}','123'),'{bills,0,totalCents}','123'),1,gen_random_uuid(),'Número JSON recusado')->>'code','VALIDATION_ERROR','Dinheiro do ingresso precisa ser string') from ingress_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(jsonb_set(payload,'{bills,0,originalTotalCents}','"1000000000000000"'),'{bills,0,totalCents}','"1000000000000000"'),1,gen_random_uuid(),'Limite excedido')->>'code','VALIDATION_ERROR','Limite monetário preservado') from ingress_case;
reset role;
update ingress_case set source=(select id from private.imported_bills where account_ref_id=alias);
select ok(source is not null,'Fonte existe após ingresso real; null não encobre falha') from ingress_case;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select due_date from public.card_bill_sources_read where imported_bill_id=c.source),null::date,'Fonte realmente importada preserva vencimento desconhecido') from ingress_case c;
select is((select total_cents from public.card_bill_sources_read where imported_bill_id=c.source),null::text,'Fonte realmente importada não vira total zero') from ingress_case c;
update ingress_case set grouped=jsonb_build_object('id',null,'accountId',account,'importedBillId',source,'closingDate',null,'dueDate',null,'totalCents',null,'addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
update ingress_case set bill=(public.save_card_bill(grouped,public.preview_card_bill(grouped)->'data',0,gen_random_uuid(),'Conferir fonte incompleta real')->'data'->>'id')::uuid;
select ok(bill is not null,'Fonte incompleta atravessa o agrupamento real') from ingress_case;
select is((select coverage_state from public.card_bills_read where id=c.bill),'UNKNOWN','Cobertura desconhecida continua visível') from ingress_case c;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{bills,0}',payload->'bills'->0||'{"dueDate":"2058-04-10","closingDate":"2058-04-01","originalTotalCents":"10000","totalCents":"10000"}'),1,gen_random_uuid(),'Reimportar metadados completos')->>'ok','true','Reimportação completa posterior aceita') from ingress_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Importar fatura sintética incompleta'),receipt,'Replay antigo não reimporta fonte incompleta sobre fonte nova') from ingress_case;
reset role;
select is((select count(*)::int from private.imported_bills where account_ref_id=c.alias),1,'Identidade da fatura preservada') from ingress_case c;
select is((select data->>'totalCents' from private.imported_bills where id=c.source),'10000','Fonte mais completa permanece depois de replay') from ingress_case c;
select is((select total_cents from public.card_bills_read where id=c.bill),null::text,'Reimportação não sobrescreve confirmação humana') from ingress_case c;
select is((select source_changed from public.card_bills_read where id=c.bill),true,'Fonte nova exige reconferência') from ingress_case c;
select is((select count(*) from private.payments),payments,'Ingresso e agrupamento não criam pagamentos') from ingress_case;
select is((select count(*) from private.settlement_postings),postings,'Ingresso e agrupamento não criam adiantamentos') from ingress_case;
select * from finish();
rollback;
