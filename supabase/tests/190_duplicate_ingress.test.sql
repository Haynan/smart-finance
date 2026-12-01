begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','preview_duplicate_merge',array['jsonb'],'US-05-04: associação explícita exige prévia');
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table merge_case(a uuid,account_id uuid default gen_random_uuid(),canonical uuid default gen_random_uuid(),shadow uuid default gen_random_uuid(),third uuid default gen_random_uuid(),candidate uuid,other_candidate uuid,merge_id uuid,payload jsonb,preview jsonb,result jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into merge_case(a) select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,'11111111-1111-4111-8111-111111111111','Sobreposição sintética '||account_id,'BANK','INDIVIDUAL',a from merge_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
 select id,'11111111-1111-4111-8111-111111111111',account_id,case when id=canonical then 'MANUAL' else 'PLUGGY' end,'2055-03-15','2055-03-15',case when id=canonical then 'Compra informada' else 'Compra no extrato' end,1000,'IN','UNCLASSIFIED','PENDING',a,case when id=canonical then null else 1000 end,case when id=canonical then null else 'BRL' end from merge_case cross join lateral unnest(array[canonical,shadow,third]) id;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind) select '11111111-1111-4111-8111-111111111111',account_id,least(canonical,shadow),greatest(canonical,shadow),'ATTRIBUTES' from merge_case returning id;
update merge_case c set candidate=(select id from private.duplicate_candidates where first_transaction_id=least(c.canonical,c.shadow) and second_transaction_id=greatest(c.canonical,c.shadow));
update merge_case set payload=jsonb_build_object('candidateId',candidate,'first',jsonb_build_object('id',least(canonical,shadow),'version',1),'second',jsonb_build_object('id',greatest(canonical,shadow),'version',1),'effectiveFirst',jsonb_build_object('id',least(canonical,shadow),'version',1),'effectiveSecond',jsonb_build_object('id',greatest(canonical,shadow),'version',1),'canonicalId',canonical);
grant select,update on merge_case to authenticated,service_role;
create function pg_temp.pair(p_id uuid,p_canonical uuid default null) returns jsonb language sql as $$
 select jsonb_build_object('candidateId',d.id,'first',jsonb_build_object('id',a.id,'version',a.version),'second',jsonb_build_object('id',b.id,'version',b.version),
 'effectiveFirst',jsonb_build_object('id',x.id,'version',x.version),'effectiveSecond',jsonb_build_object('id',y.id,'version',y.version))||case when p_canonical is null then '{}'::jsonb else jsonb_build_object('canonicalId',p_canonical) end
 from private.duplicate_candidates d join private.bank_transactions a on a.id=d.first_transaction_id join private.bank_transactions b on b.id=d.second_transaction_id
 join private.bank_transactions x on x.id=private.effective_transaction_id(d.household_id,a.id) join private.bank_transactions y on y.id=private.effective_transaction_id(d.household_id,b.id) where d.id=p_id;$$;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
reset role;
alter table merge_case add column connection_id uuid default gen_random_uuid(),add column alias_id uuid default gen_random_uuid(),add column item_id uuid default gen_random_uuid(),add column entry jsonb,add column sync_payload jsonb,add column rule_id uuid;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status) select connection_id,'11111111-1111-4111-8111-111111111111',a,'A','mock',item_id,10,true,'UPDATED' from merge_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id) select alias_id,'11111111-1111-4111-8111-111111111111',connection_id,account_id,'overlay-source' from merge_case;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,data) select '11111111-1111-4111-8111-111111111111',alias_id,id::text,id,'strong-overlay','{}' from merge_case cross join lateral unnest(array[shadow,third]) id;
select private.remember_transaction_identifiers(r.id,r.provider_id,null) from private.external_transaction_refs r where r.account_ref_id=(select alias_id from merge_case);
update private.bank_transactions set direction='IN',original_cents=case when source='MANUAL' then null else 1000 end where account_id=(select account_id from merge_case);
set local role authenticated;
update merge_case set payload=jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',canonical,'version',1,'purchase',null,'obligationId',null,'obligationVersion',null)),'economicType','INCOME','categoryId',null,'operatorId',null);
update merge_case set preview=public.preview_transaction_classification(payload);
select is(public.classify_transactions(payload,preview->'data',0,gen_random_uuid(),'Classificação manual confirmada antes do extrato')->>'ok','true','Manual é classificado antes de reunir origens') from merge_case;
update merge_case set payload=pg_temp.pair(candidate,canonical);
update merge_case set preview=public.preview_duplicate_merge(payload);
update merge_case set result=public.merge_duplicate_transactions(payload,preview->'data',1,gen_random_uuid(),'Primeira origem física para canônico manual');
update merge_case set merge_id=(result->'data'->>'id')::uuid;
reset role;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind) select '11111111-1111-4111-8111-111111111111',account_id,least(shadow,third),greatest(shadow,third),'ATTRIBUTES' from merge_case;
update merge_case c set other_candidate=(select id from private.duplicate_candidates where first_transaction_id=least(c.shadow,c.third) and second_transaction_id=greatest(c.shadow,c.third));
set local role authenticated;
update merge_case set payload=pg_temp.pair(other_candidate,canonical);
update merge_case set preview=public.preview_duplicate_merge(payload);
select is(public.merge_duplicate_transactions(payload,preview->'data',1,gen_random_uuid(),'Terceira origem associa ao efetivo sem cadeia')->>'ok','true','Terceira origem física B associa diretamente a C') from merge_case;
update merge_case set result=public.save_classification_rule(jsonb_build_object('name','AUTO não alcança aliases','priority',1000000,'mode','AUTO','dateBasisConfirmed',false,
 'criteria',jsonb_build_object('description','Auto Shadow','accountId',account_id,'counterpartyTransactionId',null,'minCents',null,'maxCents',null),
 'classification',jsonb_build_object('economicType','INCOME','categoryId',null,'operatorId',null,'policy',null)),0,gen_random_uuid(),'Autorizar somente novos movimentos elegíveis');
update merge_case set rule_id=(result->'data'->>'id')::uuid;
reset role;
update private.bank_transactions set counterparty_key=repeat('a',64),rules_evaluated_at=null where id=(select shadow from merge_case);
update private.bank_transactions set rules_evaluated_at=null where id=(select third from merge_case);
set local role authenticated;
select is((select has_counterparty from public.review_transactions_read where id=c.canonical),true,'Contraparte única do shadow serve ao contexto do canônico') from merge_case c;
select is(public.save_classification_rule(jsonb_build_object('name','Contraparte da identidade efetiva','priority',1,'mode','SUGGESTION','dateBasisConfirmed',false,
 'criteria',jsonb_build_object('description',null,'accountId',null,'counterpartyTransactionId',canonical,'minCents',null,'maxCents',null),
 'classification',jsonb_build_object('economicType','INCOME','categoryId',null,'operatorId',null,'policy',null)),0,gen_random_uuid(),'Usar contraparte efetiva identificada')->>'ok','true','Flag e gravação da regra usam a mesma contraparte efetiva') from merge_case;
reset role;
update private.bank_transactions set counterparty_key=repeat('b',64) where id=(select third from merge_case);
set local role authenticated;
select is((select has_counterparty from public.review_transactions_read where id=c.canonical),false,'Duas contrapartes incompatíveis não escolhem hash arbitrário') from merge_case c;
select is((select needs_review from public.review_transactions_read where id=c.canonical),true,'Contraparte ambígua exige revisão do grupo') from merge_case c;
reset role;
update private.bank_transactions set counterparty_key=null where id=(select third from merge_case);
set local role authenticated;
update merge_case set entry=jsonb_build_object('externalId','recreated-overlay','providerId','strong-overlay','externalAccountId','overlay-source','accountType','BANK','sourceDateRaw','2055-03-15','dateSemantic','CIVIL','civilDate','2055-03-15','instant',null,
 'description','Auto Shadow descrição bancária atualizada','cents','1000','originalCents','1000','originalCurrency','BRL','direction','IN','status','POSTED','economicType','UNCLASSIFIED','providerUpdatedAt','2055-03-16T12:00:00Z','counterpartyKey',repeat('a',64));
update merge_case set sync_payload=jsonb_build_object('connectionId',connection_id,'aliasId',alias_id,'aliasVersion',1,'mode','mock','itemId',item_id,'connectorId',10,'isSandbox',true,
 'account',jsonb_build_object('externalId','overlay-source','itemId',item_id,'type','BANK','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt','2055-03-16T12:00:00Z'),'transactions',jsonb_build_array(entry),'bills','[]'::jsonb);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',sync_payload,1,gen_random_uuid(),'ID recriado após duas origens mescladas')->>'ok','true','Ingresso real agrupa matches fortes por identidade efetiva') from merge_case;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',sync_payload,1,gen_random_uuid(),'Replay forte do ID recriado')->>'ok','true','Replay forte usa referência física existente') from merge_case;
reset role;
select is((select count(*)::int from private.bank_transactions where account_id=c.account_id),3,'Nenhuma quarta identidade física é criada pelo ID recriado') from merge_case c;
select ok((select transaction_id in(c.shadow,c.third) from private.external_transaction_refs where account_ref_id=c.alias_id and external_id='recreated-overlay'),'Referência nova aponta a uma origem importada, nunca ao MANUAL') from merge_case c;
select is((select original_description from private.bank_transactions where id=c.canonical),'Compra informada','Sync não sobrescreve descrição manual canônica') from merge_case c;
select is((select economic_type from private.bank_transactions where id=c.canonical),'INCOME','Sync real conserva classificação manual conhecida') from merge_case c;
select is((select review_state from private.bank_transactions where id=c.canonical),'CONFIRMED','Sync conserva confirmação manual após associação') from merge_case c;
select is((select count(*)::int from private.classification_rule_applications where rule_id=c.rule_id and state='APPLIED'),0,'AUTO não aplica em aliases mesmo se marcador ainda está vazio') from merge_case c;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select bool_and(origin_transaction_id=transaction_id and canonical_id=c.canonical) from public.imported_transactions_read where connection_id=c.connection_id),true,'Projeção importada navega para C e preserva origem física') from merge_case c;
select is((select needs_review from public.review_transactions_read where id=c.canonical),false,'Descrição e PENDING→POSTED benignos não abrem divergência no grupo') from merge_case c;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(sync_payload,'{transactions,0}',entry||'{"cents":"1200","originalCents":"1200","providerUpdatedAt":"2055-03-17T12:00:00Z"}'),1,gen_random_uuid(),'Delta financeiro da origem mesclada')->'data'->>'review','1','CT56: ingresso preserva base e registra delta financeiro') from merge_case;
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select needs_review from public.review_transactions_read where id=c.canonical),true,'Pendência de shadow é visível no canônico') from merge_case c;
select is((select cents from public.review_transactions_read where id=c.canonical),'1000','Delta não sobrescreve valor aprovado manual') from merge_case c;
reset role;
select lives_ok($$set constraints all immediate$$,'Matches fortes e overlay preservam FKs');
select * from finish();
rollback;
