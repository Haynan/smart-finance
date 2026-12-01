begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table match_case as select household_id,id as actor,gen_random_uuid() as account,gen_random_uuid() as category,
  gen_random_uuid() as key,gen_random_uuid() as connection,gen_random_uuid() as alias,gen_random_uuid() as item,
  null::uuid as plan_id,null::uuid as occurrence_id,null::uuid as forecast_id,null::uuid as movement,null::uuid as match_id,
  null::jsonb as terms,null::jsonb as payload,null::jsonb as preview,null::jsonb as receipt
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account,household_id,'Cartão de teste '||account,'CREDIT_CARD','INDIVIDUAL',actor from match_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Categoria de compra '||category,'CONSUMPTION' from match_case;
update match_case set terms=jsonb_build_object('accountId',account,'categoryId',category,'description','Aquisição de teste',
  'contractDate','2057-02-15','totalCents','120000','installmentCount',6,'firstPeriod','2057-03-01','firstDueDate','2057-03-15',
  'responsibility','{"mode":"HALF"}'::jsonb,'adoptOccurrences','[]'::jsonb);
grant select,update on match_case to authenticated,service_role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update match_case set plan_id=(public.create_card_purchase_plan(terms,public.preview_card_purchase_plan(terms)->'data',0,gen_random_uuid(),
  'Confirmar plano sintético')#>>'{data,id}')::uuid;
update match_case c set (occurrence_id,forecast_id)=(select r.id,r.original_obligation_id from public.card_purchase_occurrences_read r
  where r.commitment_id=c.plan_id and r.sequence=1);
select ok(occurrence_id is not null and forecast_id is not null,'A primeira parcela já tem obrigação antes da importação') from match_case;
select is((select o.card_purchase_account_id from public.obligations_read o where o.id=c.forecast_id),c.account,
  'A leitura informa o único cartão disponível para vínculo da obrigação') from match_case c;
reset role;
create temp table wrong_origin as
  select gen_random_uuid() account_id,gen_random_uuid() movement_id,kind
  from (values ('BANK'),('CREDIT_CARD')) as t(kind);
grant select on wrong_origin to authenticated;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select w.account_id,c.household_id,'Outra conta '||w.account_id,w.kind,'INDIVIDUAL',c.actor from match_case c cross join wrong_origin w;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,
  direction,economic_type,status,reported_by,original_cents,original_currency)
  select w.movement_id,c.household_id,w.account_id,'PLUGGY','2057-03-15','2057-03-15','Movimento de outra conta',20000,'OUT',
    'UNCLASSIFIED','POSTED',c.actor,20000,'BRL' from match_case c cross join wrong_origin w;
set local role authenticated;
select is(public.record_manual_entry(jsonb_build_object('accountId',w.account_id,'date','2057-03-15',
  'description','Vínculo manual de outra conta','cents','20000','direction','OUT','economicType','EXPENSE',
  'payerId',case when w.kind='BANK' then c.actor else null end,'operatorId',null,'categoryId',c.category,'obligationId',c.forecast_id),
  0,gen_random_uuid(),'Vincular diretamente a parcela')->>'code','VALIDATION_ERROR','Movimento manual deve usar o cartão contratado: '||w.kind)
  from match_case c cross join wrong_origin w;
select is(public.preview_transaction_classification(jsonb_build_object('economicType','EXPENSE','categoryId',c.category,'operatorId',null,
  'records',jsonb_build_array(jsonb_build_object('id',w.movement_id,'version',1,'obligationId',c.forecast_id,'obligationVersion',1,'purchase',null))))->>'code',
  'VALIDATION_ERROR','Classificação não ocupa a parcela com outra conta: '||w.kind) from match_case c cross join wrong_origin w;
reset role;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor,'A','mock',item::text,10,true,'UPDATED' from match_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select alias,household_id,connection,account,'card-purchase-synthetic' from match_case;
update match_case set payload=jsonb_build_object('connectionId',connection,'aliasId',alias,'aliasVersion',1,'mode','mock','itemId',item,
  'connectorId',10,'isSandbox',true,'account',jsonb_build_object('externalId','card-purchase-synthetic','itemId',item,
  'type','CREDIT_CARD','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt',null),'bills','[]'::jsonb,
  'transactions',jsonb_build_array(jsonb_build_object('externalId','first-source','externalAccountId','card-purchase-synthetic',
  'accountType','CREDIT_CARD','sourceDateRaw','2057-03-15','dateSemantic','CIVIL','civilDate','2057-03-15','instant',null,
  'description','Aquisição de teste','cents','20000','originalCents','20000','originalCurrency','BRL','direction','OUT',
  'economicType','UNCLASSIFIED','status','POSTED','providerUpdatedAt','2057-03-15T12:00:00Z',
  'cardMetadata','{"installmentNumber":null,"totalInstallments":6,"totalAmount":null}'::jsonb)));
set local role authenticated;
select is(public.save_classification_rule(jsonb_build_object('name','Regra sintética de compra','priority',20,'mode','AUTO','dateBasisConfirmed',true,
  'criteria',jsonb_build_object('description','Aquisição de teste','accountId',account,'counterpartyTransactionId',null,'minCents','20000','maxCents','20000'),
  'classification',jsonb_build_object('economicType','EXPENSE','categoryId',category,'operatorId',null,'policy','{"mode":"HALF"}'::jsonb)),
  0,gen_random_uuid(),'Aprovar regra sintética antes da importação')->>'ok','true','Regra AUTO de despesa compatível existe antes da importação') from match_case;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update match_case set receipt=public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Importar parcela sem número');
select is(receipt->>'ok','true','Ingresso real aceita parcela com número e valor contratado desconhecidos') from match_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,key,'Importar parcela sem número'),receipt,
  'Replay da importação conserva o recibo') from match_case;
reset role;
update match_case c set movement=(select transaction_id from private.external_transaction_refs where account_ref_id=c.alias and external_id='first-source');
select is((select state from private.classification_rule_applications where transaction_id=c.movement),'SUGGESTED',
  'Regra AUTO compatível deixa a compra parcelada em revisão sem gerar outra obrigação') from match_case c;
select ok(movement is not null,'Compra importada preserva identidade do provedor') from match_case;
select is((select count(*) from private.transaction_obligation_links where transaction_id=c.movement),0::bigint,
  'Texto, data, valor e total de parcelas coincidentes não confirmam identidade') from match_case c;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select sum(total::bigint)::bigint from public.obligations_read where commitment_id=c.plan_id),120000::bigint,
  'Importação conserva o total das seis obrigações') from match_case c;
update match_case c set payload=jsonb_build_object('occurrenceId',occurrence_id,'transactionId',movement,
  'transactionVersion',(select t.version from public.review_transactions_read t where t.id=c.movement),'decision','CONFIRM_MATCH');
select has_function('public','preview_card_purchase_match',array['jsonb'],'US-06-02: prévia da associação explícita');
select has_function('public','save_card_purchase_match',array['jsonb','jsonb','integer','uuid','text'],'US-06-02: confirmar evidência');
update match_case set preview=public.preview_card_purchase_match(payload);
select is(preview->>'ok','true','Usuário seleciona uma ocorrência apesar da ausência de número') from match_case;
reset role;
update private.external_transaction_refs set data=jsonb_set(data,'{cardMetadata,billId}','"metadata-changed"')
  where transaction_id=(select movement from match_case);
set local role authenticated;
select is(public.save_card_purchase_match(payload,preview->'data',1,key,'Associar parcela importada')->>'code','VERSION_CONFLICT',
  'Mudança de metadado sem mudança financeira invalida a prévia') from match_case;
update match_case set preview=public.preview_card_purchase_match(payload);
select is(public.save_card_purchase_match(payload,preview->'data',99,key,'Associar parcela importada')->>'code','VERSION_CONFLICT',
  'Versão da ocorrência é obrigatória') from match_case;
update match_case set receipt=public.save_card_purchase_match(payload,preview->'data',1,key,'Associar parcela importada');
select is(receipt->>'ok','true','Operação classifica e associa a obrigação prevista') from match_case;
select is(public.save_card_purchase_match(payload,preview->'data',1,key,'Associar parcela importada'),receipt,'Replay da confirmação é estável') from match_case;
update match_case c set match_id=(select id from public.card_purchase_matches_read m
  where m.occurrence_id=c.occurrence_id and m.transaction_id=c.movement and m.state='ACTIVE');
select ok(match_id is not null,'Há uma evidência ativa para a ocorrência e o movimento') from match_case;
select is((select l.obligation_id from public.transaction_obligation_links_read l where l.transaction_id=c.movement),forecast_id,
  'Classificação liga o movimento à obrigação prevista existente') from match_case c;
select is((select count(*) from public.obligations_read where description='Aquisição de teste' and commitment_id=c.plan_id),6::bigint,
  'As seis obrigações persistem após a associação') from match_case c;
reset role;
select ok(private.duplicate_block(household_id,movement,gen_random_uuid())->>'reason' like '%parcela%','Merge explica a evidência ativa da parcela') from match_case;
set local role authenticated;
select has_function('public','preview_release_card_purchase_match',array['uuid'],'US-06-02: prévia de liberação');
select has_function('public','release_card_purchase_match',array['uuid','jsonb','integer','uuid','text'],'US-06-02: liberar evidência');
update match_case set preview=public.preview_release_card_purchase_match(match_id);
select is(preview->>'ok','true','Evidência ativa admite prévia de liberação') from match_case;
update match_case set receipt=public.release_card_purchase_match(match_id,preview->'data',2,key,'Liberar somente a evidência sintética');
select is(receipt->>'ok','true','Liberação explícita concluída') from match_case;
select is((select state from public.card_purchase_matches_read m where m.id=c.match_id),'RELEASED','Histórico conserva a evidência liberada') from match_case c;
select is((select l.obligation_id from public.transaction_obligation_links_read l where l.transaction_id=c.movement),forecast_id,
  'Liberar evidência preserva a classificação e o vínculo financeiro') from match_case c;
reset role;
select ok(coalesce(private.duplicate_block(household_id,movement,gen_random_uuid())->>'reason','') not like '%parcela%',
  'Identidade depois da liberação só depende dos vínculos financeiros que ainda existem') from match_case;
set local role authenticated;
select is((select version from public.card_purchase_occurrences_read r where r.id=c.occurrence_id),3,'A liberação exige nova versão') from match_case c;
update match_case c set payload=jsonb_set(payload,'{transactionVersion}',to_jsonb((select t.version from public.review_transactions_read t where t.id=c.movement)));
update match_case set preview=public.preview_card_purchase_match(payload)->'data';
select is(public.save_card_purchase_match(payload,preview,3,gen_random_uuid(),'Reconfirmar evidência compatível')->>'ok','true',
  'Nova confirmação é possível sem reaplicar classificação') from match_case;
select is((select count(*) from public.card_purchase_matches_read m where m.occurrence_id=c.occurrence_id and m.state='ACTIVE'),1::bigint,
  'Apenas a evidência reconfirmada está ativa') from match_case c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from public.card_purchase_matches_read where occurrence_id=c.occurrence_id),0::bigint,'Outra família não lê evidências') from match_case c;
select is(public.preview_card_purchase_match(payload)->>'code','FORBIDDEN','Outra família não associa a parcela') from match_case;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is(public.preview_card_purchase_match(payload)->>'code','MFA_REQUIRED','AAL1 não obtém prévia financeira') from match_case;
reset role;
insert into public.period_closures(household_id,period,snapshot) select household_id,'2057-03-01','{}' from match_case;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.preview_card_purchase_match(payload)->>'code','PERIOD_CLOSED','Competência fechada não aceita nova evidência') from match_case;
reset role;
update public.household_members set accepted_policy_version='obsolete' where id=(select actor from match_case);
set local role authenticated;
select is(public.preview_card_purchase_match(payload)->>'code','FORBIDDEN','Aceite revogado impede nova associação') from match_case;
reset role;
set local role anon;
select throws_ok($$select public.preview_card_purchase_match('{}')$$,'42501',null,'Anon não executa RPC de associação');
reset role;
set constraints all immediate;
select * from finish();
rollback;
