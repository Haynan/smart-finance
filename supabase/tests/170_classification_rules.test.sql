begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_table('private','classification_rules','US-05-02: regras locais persistidas');
select has_table('private','classification_rule_applications','US-05-02: aplicações e desfazer preservados');
select has_function('public','save_classification_rule',array['jsonb','integer','uuid','text','uuid'],'US-05-02: comando de regra local');
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table rule_case(a uuid,b uuid,account_id uuid default gen_random_uuid(),rule_id uuid,second_rule_id uuid,transaction_id uuid,old_id uuid,application_id uuid,
  payload jsonb,entry jsonb,preview jsonb,result jsonb,snapshot jsonb);
insert into rule_case(a,b) select
  (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (select id from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account_id,'11111111-1111-4111-8111-111111111111','Regras sintéticas '||account_id,'BANK','INDIVIDUAL',a from rule_case;
update rule_case set payload=jsonb_build_object('name','Mercado sintético','priority',10,'mode','SUGGESTION','dateBasisConfirmed',false,
  'criteria',jsonb_build_object('description','  MERCADO   SINTÉTICO  ','accountId',account_id,'counterpartyTransactionId',null,'minCents','100','maxCents','10000'),
  'classification',jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',b,'policy',jsonb_build_object('mode','HALF'))),
  entry=jsonb_build_object('accountId',account_id,'date','2046-03-15','description','Mercado sintético mensal','cents','10000','direction','OUT','economicType','UNCLASSIFIED','payerId',a,'operatorId',null,'categoryId',null,'obligationId',null);
grant select,update on rule_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update rule_case set result=public.record_manual_entry(entry,0,gen_random_uuid(),'Movimento anterior à regra');
update rule_case set old_id=(result->'data'->>'id')::uuid;
update rule_case set result=public.save_classification_rule(payload,0,'17000000-0000-4000-8000-000000000001','Criar sugestão sintética');
select is(result->>'ok','true','Regra nasce como sugestão') from rule_case;
update rule_case set rule_id=(result->'data'->>'id')::uuid;
select is(public.save_classification_rule(payload,0,'17000000-0000-4000-8000-000000000001','Criar sugestão sintética'),result,'Replay da regra não duplica') from rule_case;
select is((select criteria->>'description' from public.classification_rules_read where id=c.rule_id),'mercado sintético','Descrição normalizada para comparação literal') from rule_case c;
select is((select count(*)::int from public.classification_rule_applications_read where transaction_id=c.old_id),0,'Criar regra não retroage sobre movimento anterior') from rule_case c;
update rule_case set result=public.record_manual_entry(entry,0,gen_random_uuid(),'Novo movimento com sugestão');
update rule_case set transaction_id=(result->'data'->>'id')::uuid;
select is((select state from public.classification_rule_applications_read where transaction_id=c.transaction_id),'SUGGESTED','Novo movimento mostra sugestão da regra') from rule_case c;
select is((select review_state from public.review_transactions_read where id=c.transaction_id),'UNREVIEWED','Sugestão não confirma classificação') from rule_case c;
select is((select count(*)::int from public.transaction_obligation_links_read where transaction_id=c.transaction_id),0,'Sugestão não cria consumo') from rule_case c;
update rule_case set preview=public.preview_classification_rule_application(rule_id,jsonb_build_array(jsonb_build_object('id',transaction_id,'version',1)));
select is(preview->>'ok','true','Aplicação explícita produz prévia financeira') from rule_case;
update rule_case set result=public.apply_classification_rule(rule_id,jsonb_build_array(jsonb_build_object('id',transaction_id,'version',1)),preview->'data',1,gen_random_uuid(),'Aplicar sugestão selecionada');
select is(result->>'ok','true','Prévia selecionada cria classificação financeira') from rule_case;
select is((select count(*)::int from public.transaction_obligation_links_read where transaction_id=c.transaction_id),1,'Aplicação cria uma obrigação com rateio real') from rule_case c;
select is((select count(*)::int from public.payments_read where transaction_id=c.transaction_id),0,'Regra nunca cria pagamento') from rule_case c;
select is((select review_state from public.review_transactions_read where id=c.old_id),'UNREVIEWED','Movimento fora da seleção não recebe revisão') from rule_case c;
update rule_case set application_id=(select id from public.classification_rule_applications_read where transaction_id=rule_case.transaction_id and state='APPLIED');
update rule_case set preview=public.preview_undo_classification_rule_application(application_id);
select is(preview->>'ok','true','Desfazer tem prévia do efeito financeiro') from rule_case;
select is(preview->'data'->'purchase'->'shares','["5000","5000"]'::jsonb,'Desfazer explica o rateio cancelado') from rule_case;
update rule_case set result=public.undo_classification_rule_application(application_id,preview->'data',1,gen_random_uuid(),'Desfazer regra incorreta');
select is(result->>'ok','true','Desfazer explícito reabre revisão') from rule_case;
select is((select review_state from public.review_transactions_read where id=c.transaction_id),'UNREVIEWED','Revisão original restaurada') from rule_case c;
select is((select count(*)::int from public.transaction_obligation_links_read where transaction_id=c.transaction_id),0,'Vínculo cancelado não conserva efeito ativo') from rule_case c;
reset role;
select is((select count(*)::int from private.transaction_obligation_links where transaction_id=c.transaction_id),1,'Vínculo físico permanece no histórico') from rule_case c;
select is((select count(*)::int from private.obligation_components o join private.transaction_obligation_links l on l.obligation_id=o.obligation_id where l.transaction_id=c.transaction_id),1,'Componente físico preservado') from rule_case c;
select is((select count(*)::int from private.component_shares s join private.obligation_components o on o.id=s.component_id join private.transaction_obligation_links l on l.obligation_id=o.obligation_id where l.transaction_id=c.transaction_id),2,'Shares físicos preservados') from rule_case c;
select is((select count(*)::int from private.classification_rule_applications where transaction_id=c.transaction_id and state='UNDONE'),1,'Cancelamento tem autoridade única e persistida') from rule_case c;
set local role authenticated;
select is((select count(*)::int from public.obligations_read o where o.id=(select generated_obligation_id from public.classification_rule_applications_read where id=c.application_id)),0,'Obrigação cancelada não aparece como consumo ativo') from rule_case c;
select is((select count(*)::int from public.obligations_history_read o where o.id=(select generated_obligation_id from public.classification_rule_applications_read where id=c.application_id) and cancelled and snapshot->>'total'='10000'),1,'Detalhe histórico continua acessível com cancelamento e snapshot explícitos') from rule_case c;
select is(public.record_manual_entry(entry||jsonb_build_object('economicType','EXPENSE','obligationId',(select generated_obligation_id from public.classification_rule_applications_read where id=application_id)),0,gen_random_uuid(),'Não reutilizar obrigação cancelada')->>'code','FORBIDDEN','Origem manual não consegue reativar consumo cancelado') from rule_case;
update rule_case set preview=public.preview_transaction_classification(jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',transaction_id,'version',3,'obligationId',null,'obligationVersion',null,
  'purchase',jsonb_build_object('description','Correção humana da regra desfeita','period','2046-03-01','dueDate','2046-03-15','total','10000','components',jsonb_build_array(jsonb_build_object('description','Responsabilidade corrigida','kind','BASE','cents','10000','policy',jsonb_build_object('mode','PERSONAL_B')))))),
  'economicType','EXPENSE','categoryId',null,'operatorId',b));
select is(preview->>'ok','true','Origem reaberta aceita uma nova decisão humana') from rule_case;
update rule_case set result=public.classify_transactions(jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',transaction_id,'version',3,'obligationId',null,'obligationVersion',null,
  'purchase',jsonb_build_object('description','Correção humana da regra desfeita','period','2046-03-01','dueDate','2046-03-15','total','10000','components',jsonb_build_array(jsonb_build_object('description','Responsabilidade corrigida','kind','BASE','cents','10000','policy',jsonb_build_object('mode','PERSONAL_B')))))),
  'economicType','EXPENSE','categoryId',null,'operatorId',b),preview->'data',0,gen_random_uuid(),'Salvar nova classificação sem apagar a anterior');
select is(result->>'ok','true','Classificação corrigida usa a mesma persistência compartilhada') from rule_case;
select is((select count(*)::int from public.transaction_obligation_links_read where transaction_id=c.transaction_id),1,'Origem corrigida conserva somente um vínculo ativo') from rule_case c;
reset role;
select is((select count(*)::int from private.transaction_obligation_links where transaction_id=c.transaction_id),2,'Vínculo cancelado e novo vínculo permanecem fisicamente rastreáveis') from rule_case c;
set local role authenticated;
update rule_case set payload=jsonb_set(jsonb_set(payload,'{mode}','"AUTO"'),'{dateBasisConfirmed}','true');
update rule_case set result=public.save_classification_rule(payload,1,gen_random_uuid(),'Opt-in explícito de automação financeira',rule_id);
select is(result->>'ok','true','AUTO exige confirmação explícita da política e datas') from rule_case;
update rule_case set result=public.record_manual_entry(entry,0,gen_random_uuid(),'Novo movimento para regra automática');
update rule_case set transaction_id=(result->'data'->>'id')::uuid;
select is((select review_state from public.review_transactions_read where id=c.transaction_id),'CONFIRMED','AUTO classifica somente registro novo elegível') from rule_case c;
select is((select count(*)::int from public.transaction_obligation_links_read where transaction_id=c.transaction_id),1,'AUTO de despesa cria obrigação e shares') from rule_case c;
select is((select count(*)::int from public.payments_read where transaction_id=c.transaction_id),0,'AUTO não confirma pagamento') from rule_case c;
select is(public.set_classification_rule_active(rule_id,false,2,gen_random_uuid(),'Desligar automação sintética')->>'ok','true','Regra pode ser desligada') from rule_case;
select is((select review_state from public.review_transactions_read where id=c.transaction_id),'CONFIRMED','Desligar não altera aplicação anterior') from rule_case c;
update rule_case set result=public.record_manual_entry(entry,0,gen_random_uuid(),'Movimento após desligar regra');
select is((select review_state from public.review_transactions_read where id=(c.result->'data'->>'id')::uuid),'UNREVIEWED','Regra desligada não classifica novos registros') from rule_case c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*)::int from public.classification_rules_read where id=c.rule_id),0,'Outra família não lê regras') from rule_case c;
select is((select count(*)::int from public.classification_rule_applications_read where transaction_id=c.transaction_id),0,'Outra família não lê aplicações') from rule_case c;
select is((select count(*)::int from public.obligations_history_read where id=(select generated_obligation_id from private.classification_rule_applications where id=c.application_id)),0,'RLS protege a leitura histórica cancelada') from rule_case c;
select is(public.set_classification_rule_active(rule_id,true,3,gen_random_uuid(),'Regra de outra família')->>'code','FORBIDDEN','Outra família não altera regra') from rule_case;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is((select count(*)::int from public.classification_rules_read where id=c.rule_id),0,'AAL1 não lê regras financeiras') from rule_case c;
-- [MFA removido na 0054] select is(public.save_classification_rule(payload,0,gen_random_uuid(),'AAL1 não cria regra')->>'code','MFA_REQUIRED','AAL1 não grava regra') from rule_case;
reset role;
select lives_ok($$set constraints all immediate$$,'Regras, undo e AUTO mantêm integridade monetária real');
select * from finish();
rollback;
