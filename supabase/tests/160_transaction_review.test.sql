begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_view('public','review_transactions_read','US-05-01: fila separa revisão e estado bancário');
select has_function('public','preview_transaction_classification',array['jsonb'],'US-05-01: prévia real de classificação');
select has_function('public','classify_transactions',array['jsonb','jsonb','integer','uuid','text'],'US-05-01: gravação atômica de selecionados');
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table review_case(a uuid,b uuid,foreign_member uuid,account_id uuid default gen_random_uuid(),category_id uuid default gen_random_uuid(),
  first_id uuid default gen_random_uuid(),second_id uuid default gen_random_uuid(),untouched_id uuid default gen_random_uuid(),
  connection_id uuid default gen_random_uuid(),alias_id uuid default gen_random_uuid(),payload jsonb,preview jsonb,result jsonb,sync_payload jsonb,snapshot jsonb);
insert into review_case(a,b,foreign_member) select
  (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (select id from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  (select id from public.household_members where user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account_id,'11111111-1111-4111-8111-111111111111','Banco de revisão '||account_id,'BANK','INDIVIDUAL',a from review_case;
insert into private.categories(id,household_id,name,kind)
  select category_id,'11111111-1111-4111-8111-111111111111','Categoria de revisão '||category_id,'CONSUMPTION' from review_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection_id,'11111111-1111-4111-8111-111111111111',a,'A','mock',gen_random_uuid(),10,true,'UPDATED' from review_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select alias_id,'11111111-1111-4111-8111-111111111111',connection_id,account_id,'33333333-3333-4333-8333-333333333333' from review_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select movement,'11111111-1111-4111-8111-111111111111',c.account_id,'PLUGGY','2041-03-15','2041-03-15','Compra sintética original',1490,'OUT','UNCLASSIFIED','PENDING',c.a,-1490,'BRL'
  from review_case c cross join lateral unnest(array[first_id,second_id,untouched_id]) movement;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data,provider_updated_at)
  select '11111111-1111-4111-8111-111111111111',alias_id,'review-original',first_id,'{}','2041-03-15T12:00:00Z' from review_case;
update review_case set payload=jsonb_build_object('records',jsonb_build_array(
  jsonb_build_object('id',first_id,'version',1,'purchase',jsonb_build_object('description','Compra aprovada sintética','period','2041-03-01','dueDate','2041-03-15','total','1490','components',jsonb_build_array(
    jsonb_build_object('description','Parte A','kind','BASE','cents','1000','policy',jsonb_build_object('mode','PERSONAL_A')),
    jsonb_build_object('description','Parte B','kind','BASE','cents','490','policy',jsonb_build_object('mode','PERSONAL_B'),'categoryId',category_id))),
    'obligationId',null,'obligationVersion',null)),
  'economicType','EXPENSE','categoryId',category_id,'operatorId',b);
grant select,update on review_case to authenticated,service_role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select review_state from public.review_transactions_read where id=c.first_id),'UNREVIEWED','Movimento importado começa sem revisão') from review_case c;
update review_case set preview=public.preview_transaction_classification(payload);
select is(preview->>'ok','true','Prévia aprova componentes sem gravar') from review_case;
select is((select count(*)::int from public.transaction_obligation_links_read where transaction_id=c.first_id),0,'Prévia não cria compromisso/vínculo') from review_case c;
select is(preview->'data'->'records'->0->'purchase'->'shares','["1000","490"]'::jsonb,'Prévia preserva divisão mista exata') from review_case;
select is(preview->'data'->'records'->0->'purchase'->'components'->0->>'categoryId',category_id::text,'Categoria comum chega ao componente sem categoria própria') from review_case;
update review_case set result=public.classify_transactions(payload,preview->'data',0,'16000000-0000-4000-8000-000000000001','Revisão sintética explícita');
select is(result->>'ok','true','Classificação aprovada é gravada') from review_case;
select is(public.classify_transactions(payload,preview->'data',0,'16000000-0000-4000-8000-000000000001','Revisão sintética explícita'),result,'Retry retorna recibo antes de conferir versão') from review_case;
select is(public.classify_transactions(payload,preview->'data',0,'16000000-0000-4000-8000-000000000001','Outra justificativa')->>'code','IDEMPOTENCY_CONFLICT','Mesmo comando com payload diferente não altera histórico') from review_case;
select is((select count(*)::int from public.review_transactions_read where id=c.first_id and review_state='CONFIRMED' and status='PENDING' and economic_type='EXPENSE' and operational_member_id=c.b and responsibility='MIXED'),1,'Revisão financeira é distinta de status bancário e responsável operacional') from review_case c;
select is((select count(*)::int from public.review_transactions_read where id=c.untouched_id and review_state='UNREVIEWED' and version=1),1,'Registro não selecionado permanece idêntico') from review_case c;
select is((select description from public.review_transactions_read where id=c.first_id),'Compra sintética original','Classificação preserva descrição original') from review_case c;
select is((select original_cents from public.review_transactions_read where id=c.first_id),'-1490','Magnitude/sinal original preservados') from review_case c;
select is((select count(*)::int from public.payments_read where transaction_id=c.first_id),0,'Classificar não confirma nem cria pagamento') from review_case c;
select is((select count(*)::int from public.transaction_obligation_links_read where transaction_id=c.first_id),1,'Nova compra tem um único vínculo à origem') from review_case c;
select is((select count(*)::int from public.audit_events where entity_id=c.first_id and action='transaction.classify'),1,'Revisão deixa evento imutável') from review_case c;
select is(public.classify_transactions(payload,preview->'data',0,gen_random_uuid(),'Segunda edição concorrente')->>'code','VERSION_CONFLICT','CT-44: versão antiga não sobrescreve classificação') from review_case;
reset role;
set constraints all immediate;
set constraints all deferred;
update review_case c set snapshot=(select o.snapshot from private.obligations o join private.transaction_obligation_links l on l.obligation_id=o.id where l.transaction_id=c.first_id);
select is((select count(*)::int from private.obligation_components o join private.transaction_obligation_links l on l.obligation_id=o.obligation_id where l.transaction_id=c.first_id and o.category_id=c.category_id),2,'Categorias persistidas em cada componente') from review_case c;
select is((select count(*)::int from private.component_shares s join private.obligation_components o on o.id=s.component_id join private.transaction_obligation_links l on l.obligation_id=o.obligation_id where l.transaction_id=c.first_id),4,'Shares reais persistidos para os dois integrantes') from review_case c;
select set_config('request.jwt.claims','{"sub":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update review_case set payload=jsonb_set(payload,'{records}',jsonb_build_array(jsonb_build_object('id',first_id,'version',2,'purchase',null,'obligationId',null,'obligationVersion',null)));
update review_case set preview=public.preview_transaction_classification(payload);
select is(preview->>'ok','true','Outro integrante pode revisar metadados sem refazer a compra') from review_case;
select is(public.classify_transactions(payload,preview->'data',0,gen_random_uuid(),'Conferir revisão compartilhada')->>'ok','true','Revisão de vínculo existente preserva base') from review_case;
reset role;
select is((select o.snapshot from private.obligations o join private.transaction_obligation_links l on l.obligation_id=o.id where l.transaction_id=c.first_id),snapshot,'Revisão mantém snapshot financeiro aprovado idêntico') from review_case c;
update review_case set payload=jsonb_set(payload,'{records,0,version}','3');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.preview_transaction_classification(jsonb_set(payload,'{economicType}','"INCOME"'))->>'code','VALIDATION_ERROR','Não transforma despesa vinculada em receita') from review_case;
select is(public.preview_transaction_classification(jsonb_set(payload,'{operatorId}',to_jsonb(foreign_member)))->>'code','FORBIDDEN','Integrante de outra família não entra na classificação') from review_case;
select is(public.preview_transaction_classification(payload||jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',second_id,'version',1,'purchase',null,'obligationId',null,'obligationVersion',null))))->>'code','VALIDATION_ERROR','Despesa sem componentes/vínculo não recebe classificação incompleta') from review_case;
select is(public.preview_transaction_classification(payload||jsonb_build_object('records',jsonb_build_array(payload->'records'->0,payload->'records'->0)))->>'code','VALIDATION_ERROR','Seleção repetida não duplica operação') from review_case;
reset role;
update review_case c set sync_payload=jsonb_build_object('connectionId',connection_id,'aliasId',alias_id,'aliasVersion',1,'mode','mock','itemId',b.item_id,'connectorId',10,'isSandbox',true,
  'account',jsonb_build_object('externalId','33333333-3333-4333-8333-333333333333','itemId',b.item_id,'type','BANK','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt','2041-03-16T12:00:00Z'),
  'transactions',jsonb_build_array(jsonb_build_object('externalId','review-original','externalAccountId','33333333-3333-4333-8333-333333333333','accountType','BANK',
    'sourceDateRaw','2041-03-15','dateSemantic','CIVIL','civilDate','2041-03-15','instant',null,'description','Descrição atualizada pela sincronização',
    'cents','1490','originalCents','-1490','originalCurrency','BRL','direction','OUT','status','POSTED','economicType','UNCLASSIFIED','providerUpdatedAt','2041-03-16T12:00:00Z')),'bills','[]'::jsonb)
  from private.bank_connections b where b.id=c.connection_id;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',sync_payload,1,gen_random_uuid(),'Atualização sintética após classificar')->>'ok','true','CT-17: ingresso de sincronização real executado após RPC de classificação') from review_case;
reset role;
select is((select count(*)::int from private.bank_transactions where id=c.first_id and review_state='CONFIRMED' and economic_type='EXPENSE' and category_id=c.category_id and operational_member_id=c.b and original_description='Descrição atualizada pela sincronização' and status='POSTED'),1,'CT-17: sync muda descrição/status mas conserva classificação revisada') from review_case c;
select is((select o.snapshot from private.obligations o join private.transaction_obligation_links l on l.obligation_id=o.id where l.transaction_id=c.first_id),snapshot,'CT-17: snapshot, componentes/categorias e shares aprovados permanecem idênticos') from review_case c;
select is((select count(*)::int from private.obligation_components o join private.transaction_obligation_links l on l.obligation_id=o.obligation_id where l.transaction_id=c.first_id and o.category_id=c.category_id),2,'CT-17: categoria real dos dois componentes conservada') from review_case c;
select is((select count(*)::int from private.component_shares s join private.obligation_components o on o.id=s.component_id join private.transaction_obligation_links l on l.obligation_id=o.obligation_id where l.transaction_id=c.first_id and s.cents::text=o.snapshot->'shares'->>(case when s.member_id=c.a then 0 else 1 end)),4,'CT-17: quatro shares reais continuam idênticos ao snapshot') from review_case c;
select is((select count(*)::int from private.transaction_obligation_links where transaction_id=c.first_id),1,'CT-17: sync não cria segundo consumo nem remove vínculo') from review_case c;
update review_case set sync_payload=jsonb_set(sync_payload,'{transactions,0}',sync_payload->'transactions'->0||'{"cents":"1500","originalCents":"-1500","providerUpdatedAt":"2041-03-17T12:00:00Z"}');
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',sync_payload,1,gen_random_uuid(),'Mudança financeira sintética posterior')->'data'->>'review','1','Alteração financeira externa permanece pendente') from review_case;
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
update review_case set payload=jsonb_set(payload,'{records,0,version}','5');
set local role authenticated;
update review_case set preview=public.preview_transaction_classification(payload);
select is(preview->>'ok','true','Metadados da base aprovada ainda podem ser conferidos') from review_case;
select is(public.classify_transactions(payload,preview->'data',0,gen_random_uuid(),'Conferir base sem aceitar mudança externa')->>'ok','true','Conferência simples não representa aceitação do delta externo') from review_case;
select is((select count(*)::int from public.review_transactions_read where id=c.first_id and needs_review and review_state='CONFIRMED' and cents='1490'),1,'NEEDS_REVIEW financeira não é limpa pela confirmação da classificação') from review_case c;
reset role;
select is((select o.snapshot from private.obligations o join private.transaction_obligation_links l on l.obligation_id=o.id where l.transaction_id=c.first_id),snapshot,'Delta externo não altera componentes nem rateio aprovado') from review_case c;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
set local role authenticated;
-- [MFA removido na 0054] select is(public.preview_transaction_classification(payload)->>'code','MFA_REQUIRED','AAL1 não gera prévia financeira') from review_case;
-- [MFA removido na 0054] select is((select count(*)::int from public.review_transactions_read where account_id=c.account_id),0,'AAL1 não lê fila financeira') from review_case c;
reset role;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from public.review_transactions_read where account_id=c.account_id),0,'CT-38: família externa não lê a fila') from review_case c;
select is(public.preview_transaction_classification(payload)->>'code','FORBIDDEN','CT-38: família externa não classifica transação') from review_case;
reset role;
select * from finish();
rollback;
