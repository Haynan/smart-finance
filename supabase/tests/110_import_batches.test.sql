begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_table('private','external_transaction_refs','US-04-02: identidade forte de importação');
select has_table('private','imported_bills','Faturas importadas sem presumir quitação');
select has_view('public','imported_transactions_read','Histórico financeiro importado protegido');
select has_view('public','imported_bills_read','Leitura local de metadados de fatura');
select has_column('private','external_account_refs','provider_snapshot','Saldo informado separado de limite de crédito');
select has_function('public','import_connection_batch',array['uuid','text','jsonb','integer','uuid','text'],'Lote só ingressa após verificação no servidor');
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table import_case(connection_id uuid,alias_id uuid,account_id uuid,actor_id uuid,payload jsonb,result jsonb,transaction_id uuid);
insert into import_case select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),id,null,null,null from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,'11111111-1111-4111-8111-111111111111','Importação sintética '||account_id,'BANK','INDIVIDUAL',actor_id from import_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection_id,'11111111-1111-4111-8111-111111111111',actor_id,'A','mock',gen_random_uuid(),10,true,'UPDATED' from import_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select alias_id,'11111111-1111-4111-8111-111111111111',connection_id,account_id,'33333333-3333-4333-8333-333333333333' from import_case;
update import_case c set payload=jsonb_build_object('connectionId',c.connection_id,'aliasId',c.alias_id,'aliasVersion',1,'mode','mock','itemId',b.item_id,'connectorId',10,'isSandbox',true,
  'account',jsonb_build_object('externalId','33333333-3333-4333-8333-333333333333','itemId',b.item_id,'type','BANK','currency','BRL','balanceCents','95025','balanceDate','2026-11-08','providerUpdatedAt','2026-11-09T02:00:00Z'),
  'transactions',jsonb_build_array(jsonb_build_object('externalId','txn-synthetic-1','externalAccountId','33333333-3333-4333-8333-333333333333','accountType','BANK',
    'sourceDateRaw','2026-11-09T01:00:00Z','dateSemantic','INSTANT','civilDate','2026-11-08','instant','2026-11-09T01:00:00Z',
    'description','Compra sintética','cents','1490','originalCents','-1490','originalCurrency','BRL','direction','OUT','status','POSTED','economicType','UNCLASSIFIED','providerUpdatedAt','2026-11-09T02:00:00Z')),'bills','[]'::jsonb)
  from private.bank_connections b where b.id=c.connection_id;
grant select,update on import_case to service_role,authenticated;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
-- [MFA removido na 0054] select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal1',payload,1,gen_random_uuid(),'Lote sintético')->>'code','MFA_REQUIRED','AAL1 não importa') from import_case;
select is(public.import_connection_batch('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aal2',payload,1,gen_random_uuid(),'Lote alheio')->>'code','FORBIDDEN','Outro titular não importa conexão alheia') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"isSandbox":false}',1,gen_random_uuid(),'Modo inválido')->>'code','VALIDATION_ERROR','Prova de ambiente divergente bloqueia importação') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,2,gen_random_uuid(),'Versão divergente')->>'code','VERSION_CONFLICT','Versão de conexão é validada') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload||'{"aliasVersion":2}',1,gen_random_uuid(),'Alias divergente')->>'code','VERSION_CONFLICT','Versão da correspondência é validada') from import_case;
update import_case set result=public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,'72000000-0000-4000-8000-000000000001','Lote sintético');
select is(result->>'ok','true','Primeiro lote entra atomicamente') from import_case;
select is(result->'data'->>'inserted','1','Um movimento importado') from import_case;
select lives_ok($$set constraints all immediate$$,'Constraint adiada funciona no commit do ingresso service-only');
set constraints all deferred;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,'72000000-0000-4000-8000-000000000001','Lote sintético'),result,'Retry da mesma chave devolve resultado idêntico') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,'72000000-0000-4000-8000-000000000001','Outro motivo')->>'code','IDEMPOTENCY_CONFLICT','Chave não aceita outro comando') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Repetir página')->'data'->>'unchanged','1','Página repetida encontra identidade forte') from import_case;
reset role;
update import_case set transaction_id=(select transaction_id from private.external_transaction_refs where account_ref_id=alias_id and external_id='txn-synthetic-1');
select is((select count(*)::int from private.bank_transactions where id=(select transaction_id from import_case) and source='PLUGGY' and cents=1490 and confirmed_at is null and confirmed_by is null and payer_id is null and economic_type='UNCLASSIFIED'),1,'POSTED bancário não inventa pagador ou confirmação humana');
select is((select count(*)::int from private.payments where transaction_id=(select transaction_id from import_case)),0,'Importação não cria pagamento');
select is((select balance_cents::text from private.accounts where id=(select account_id from import_case)),'95025','Saldo importado não soma cheque especial');
select throws_ok($$update private.bank_transactions set source='MANUAL',status='PENDING',cents=null,date_semantic='CIVIL' where id=(select transaction_id from import_case)$$,'23514',null,'Movimento manual continua exigindo valor');
update private.bank_transactions set economic_type='EXPENSE',payer_id=(select actor_id from import_case) where id=(select transaction_id from import_case);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0,description}','"Descrição atualizada"'),1,gen_random_uuid(),'Descrição nova')->>'ok','true','Descrição externa pode atualizar sem reclassificar') from import_case;
reset role;
select is((select economic_type from private.bank_transactions where id=(select transaction_id from import_case)),'EXPENSE','Classificação do aplicativo preservada');
select is((select payer_id from private.bank_transactions where id=(select transaction_id from import_case)),(select actor_id from import_case),'Pagador explícito preservado');
select is((select original_description from private.bank_transactions where id=(select transaction_id from import_case)),'Descrição atualizada','Descrição atualizada pela identidade estável');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(jsonb_set(jsonb_set(payload,'{transactions,0,cents}','"1500"'),'{transactions,0,originalCents}','"-1500"'),'{transactions,0,providerUpdatedAt}','"2026-11-09T04:00:00Z"'),1,gen_random_uuid(),'Mudança financeira')->'data'->>'review','1','Mudança de valor vai para revisão') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Replay antigo')->>'ok','true','Replay antigo é tolerado') from import_case;
reset role;
select is((select cents::text from private.bank_transactions where id=(select transaction_id from import_case)),'1490','Mudança externa não reescreve valor aprovado');
select ok((select pending_revision is not null from private.external_transaction_refs where transaction_id=(select transaction_id from import_case)),'Replay antigo não apaga revisão mais nova');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(jsonb_set(payload,'{account,balanceCents}','"99999"'),'{transactions}',jsonb_build_array(payload->'transactions'->0||'{"externalId":"novo-valido"}',payload->'transactions'->0||'{"externalId":"invalido","cents":"1.5"}')),1,gen_random_uuid(),'Lote inválido')->>'code','VALIDATION_ERROR','Erro em uma linha recusa lote completo') from import_case;
reset role;
select is((select count(*)::int from private.external_transaction_refs where account_ref_id=(select alias_id from import_case)),1,'Lote inválido não grava linha anterior');
select is((select balance_cents::text from private.accounts where id=(select account_id from import_case)),'95025','Lote inválido também reverte o saldo alterado antes das linhas');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',payload->'transactions'->0||'{"externalId":"foreign-currency","cents":null,"originalCents":"-1000","originalCurrency":"USD"}'),1,gen_random_uuid(),'Moeda não convertida')->>'ok','true','Valor estrangeiro não convertido é preservado como pendência') from import_case;
reset role;
select is((select count(*)::int from public.imported_transactions_read where account_ref_id=(select alias_id from import_case) and cents is null and original_cents='-1000' and original_currency='USD'),1,'Moeda original disponível sem zero BRL fictício');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
create temp table import_obligation as select public.create_commitment(p,public.preview_commitment(p)->'data',0,gen_random_uuid(),'Compra sintética para prova de integridade') as result from
  (select '{"description":"Compra sintética vinculável","period":"2047-03-01","dueDate":"2047-03-15","total":"1000","components":[{"description":"Componente sintético","kind":"BASE","cents":"1000","policy":{"mode":"HALF"}}]}'::jsonb as p) payload;
select throws_ok($$insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents)
  select '11111111-1111-4111-8111-111111111111',r.transaction_id,(o.result->'data'->>'id')::uuid,1
  from private.external_transaction_refs r cross join import_obligation o where r.external_id='foreign-currency' and r.account_ref_id=(select alias_id from import_case);set constraints all immediate;$$,'23514',null,'Movimento com valor BRL desconhecido não recebe vínculo financeiro');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{account,currency}','"USD"'),1,gen_random_uuid(),'Conta divergente')->>'code','VALIDATION_ERROR','Moeda da conta externa deve corresponder ao alias') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload-'isSandbox',1,gen_random_uuid(),'Prova ausente')->>'code','VALIDATION_ERROR','Sem prova de modo não há lote') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions}',(select jsonb_agg((payload->'transactions'->0)||jsonb_build_object('externalId','excessivo-'||n)) from generate_series(1,501) n)),1,gen_random_uuid(),'Lote excessivo')->>'code','VALIDATION_ERROR','Lotes maiores que 500 são recusados') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{bills}','[{"externalId":"bill-bank","dueDate":"2026-11-15","totalCents":"12095","originalTotalCents":"12095","currency":"BRL"}]'),1,gen_random_uuid(),'Fatura em conta banco')->>'code','VALIDATION_ERROR','Fatura só ingressa em cartão') from import_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(jsonb_set(jsonb_set(payload,'{account,balanceCents}','null'),'{account,balanceDate}','null'),'{transactions}','[]'),1,gen_random_uuid(),'Saldo não informado')->>'ok','true','Metadado ausente não impede registrar ausência') from import_case;
reset role;
select is((select balance_cents::text from private.accounts where id=(select account_id from import_case)),'95025','Saldo ausente não zera último saldo conhecido');
select is((select count(*)::int from private.external_transaction_refs where account_ref_id=(select alias_id from import_case)),2,'Página vazia não apaga histórico');
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select '74000000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','Cartão sintético '||account_id,'CREDIT_CARD','INDIVIDUAL',actor_id from import_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select '74000000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111',connection_id,'74000000-0000-4000-8000-000000000001','44444444-4444-4444-8444-444444444444' from import_case;
create temp table card_batch(payload jsonb);
insert into card_batch select jsonb_set(jsonb_set(jsonb_set(payload,'{aliasId}','"74000000-0000-4000-8000-000000000002"'),'{account}',(payload->'account')||'{"externalId":"44444444-4444-4444-8444-444444444444","type":"CREDIT_CARD","balanceCents":null,"balanceDate":null}'),'{transactions}','[]')||
  '{"bills":[{"externalId":"bill-card","dueDateRaw":"2026-11-15T00:00:00Z","dueDate":"2026-11-15","closingDate":null,"totalCents":"12095","originalTotalCents":"12095","currency":"BRL","payments":null,"financeCharges":null}]}' from import_case;
grant select on card_batch to service_role;
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Fatura sintética')->>'ok','true','Fatura do cartão armazenada localmente') from card_batch;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Repetir fatura')->>'ok','true','Repetição de fatura é tolerada') from card_batch;
reset role;
select is((select count(*)::int from private.imported_bills where account_ref_id='74000000-0000-4000-8000-000000000002'),1,'Fatura não duplica por página repetida');
select is((select data->'payments' from private.imported_bills where account_ref_id='74000000-0000-4000-8000-000000000002'),'null'::jsonb,'Pagamento ausente continua desconhecido');
select is((select balance_cents from private.accounts where id='74000000-0000-4000-8000-000000000001'),null::bigint,'Saldo de cartão não vira dinheiro disponível');
select is((select last_success_at from private.bank_connections where id=(select connection_id from import_case)),null::timestamptz,'Um lote não afirma importação completa da conexão');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.imported_transactions_read where account_ref_id=(select alias_id from import_case)),2,'Titular autorizado lê somente projeção local');
select throws_ok($$select public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2','{}',1,gen_random_uuid(),'Forjar prova')$$,'42501',null,'JWT humano não forja lote verificado');
select throws_ok($$update private.external_transaction_refs set data='{}'$$,'42501',null,'Sem escrita direta em importação');
reset role;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.imported_transactions_read where account_ref_id=(select alias_id from import_case)),0,'Outra família não lê importação');
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
set local role authenticated;
-- [MFA removido na 0054] select is((select count(*)::int from public.imported_transactions_read where account_ref_id=(select alias_id from import_case)),0,'AAL1 não lê importação');
reset role;
select * from finish();
rollback;
