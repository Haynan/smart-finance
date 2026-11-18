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
reset role;
create temp table real_purchases (
  label text primary key, period date not null, a text not null, b text not null, movement uuid default gen_random_uuid(),
  obligation_id uuid, approved jsonb, request jsonb
);
insert into real_purchases(label,period,a,b) values
  ('adotar','2057-03-01','10000','10000'),('corrigir','2057-03-01','10001','9999'),('última','2057-08-01','10001','9999');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,
  direction,economic_type,status,reported_by,original_cents,original_currency)
  select p.movement,c.household_id,c.account,'PLUGGY',(p.period+14)::text,p.period+14,'Compra importada '||p.label,
    20000,'OUT','UNCLASSIFIED','POSTED',c.actor,20000,'BRL' from real_purchases p cross join match_case c;
update real_purchases p set request=jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,
  'records',jsonb_build_array(jsonb_build_object('id',p.movement,'version',1,'obligationId',null,'obligationVersion',null,
  'purchase',jsonb_build_object('description','Classificação existente '||label,'period',period,'dueDate',period+14,'total','20000',
  'components',jsonb_build_array(jsonb_build_object('description','Item pessoal de A','kind','BASE','cents',a,
  'categoryId',c.category,'policy','{"mode":"PERSONAL_A"}'::jsonb),jsonb_build_object('description','Item pessoal de B','kind','BASE',
  'cents',b,'categoryId',null,'policy','{"mode":"PERSONAL_B"}'::jsonb)))))) from match_case c;
grant select,update on real_purchases to authenticated;
set local role authenticated;
select is(public.classify_transactions(request,public.preview_transaction_classification(request)->'data',0,gen_random_uuid(),
  'Aprovar componentes originais sintéticos')->>'ok','true','Classificação prévia multicomponente '||label) from real_purchases;
update real_purchases p set (obligation_id,approved)=(select o.id,o.snapshot from public.transaction_obligation_links_read l
  join public.obligations_read o on o.id=l.obligation_id where l.transaction_id=p.movement);
select ok(approved is not null and jsonb_array_length(approved->'components')=2,'Obrigação real aprovada tem dois componentes '||label) from real_purchases;
update match_case c set payload=jsonb_build_object('occurrenceId',c.occurrence_id,'transactionId',p.movement,'transactionVersion',2,
  'decision','CONFIRM_MATCH') from real_purchases p where p.label='adotar';
update match_case set preview=public.preview_card_purchase_match(payload);
select is(preview->>'ok','true','É possível adotar classificação mista existente de valor/competência/shares compatíveis') from match_case;
update match_case set receipt=public.save_card_purchase_match(payload,preview->'data',1,key,'Adotar classificação existente');
select is(receipt->>'ok','true','Adotar substitui apenas a previsão original') from match_case;
select is((select effective_obligation_id from public.card_purchase_occurrences_read r where r.id=c.occurrence_id),p.obligation_id,
  'A efetiva é a obrigação real original') from match_case c cross join real_purchases p where p.label='adotar';
select is((select snapshot from public.obligations_read where id=p.obligation_id),p.approved,
  'Adoção preserva snapshot integral, categorias e política dos componentes reais') from real_purchases p where label='adotar';
select is((select count(*) from public.obligations_read o where o.id=c.forecast_id),0::bigint,'Previsão aposentada sai do gasto ativo') from match_case c;
select is((select replacement_obligation_id from public.obligations_history_read o where o.id=c.forecast_id),p.obligation_id,
  'Histórico da previsão identifica sua substituta') from match_case c cross join real_purchases p where label='adotar';
update match_case c set match_id=(select id from public.card_purchase_matches_read m where m.occurrence_id=c.occurrence_id and m.state='ACTIVE');
update match_case set preview=public.preview_release_card_purchase_match(match_id);
update match_case set receipt=public.release_card_purchase_match(match_id,preview->'data',2,key,'Liberar evidência de adoção');
select is(receipt->>'ok','true','Evidência de adoção liberada') from match_case;
select is((select count(*) from public.obligations_read o where o.id=c.forecast_id),0::bigint,'Release não reativa despesa aposentada') from match_case c;
update match_case c set payload=jsonb_build_object('occurrenceId',c.occurrence_id,'transactionId',p.movement,'transactionVersion',2,
  'decision','CONFIRM_MATCH') from real_purchases p where p.label='corrigir';
update match_case set preview=public.preview_card_purchase_match(payload);
select is(public.save_card_purchase_match(payload,preview->'data',3,gen_random_uuid(),'Conferir rateio divergente')->>'ok','false',
  'Um centavo de divergência bloqueia adoção sem opt-in') from match_case;
update match_case set payload=payload||'{"decision":"ADOPT_EXISTING_AND_REPLAN_OPEN"}';
update match_case set preview=public.preview_card_purchase_match(payload);
select is(preview->>'ok','true','Opt-in admite recomposição de previsões futuras livres para o centavo divergente') from match_case;
update match_case set receipt=public.save_card_purchase_match(payload,preview->'data',3,gen_random_uuid(),'Preservar obrigação corrigida e recompor centavo');
select is(receipt->>'ok','true','Correção da efetiva e recomposição são atômicas') from match_case;
select is((select effective_obligation_id from public.card_purchase_occurrences_read r where r.id=c.occurrence_id),p.obligation_id,
  'Nova obrigação real aprovada torna-se efetiva') from match_case c cross join real_purchases p where p.label='corrigir';
select is((select snapshot from public.obligations_read where id=p.obligation_id),p.approved,
  'Correção preserva aprovação real integral '||p.label) from real_purchases p where p.label in('adotar','corrigir');
select is((select jsonb_build_array(sum((r.snapshot#>>'{shares,0}')::bigint)::text,sum((r.snapshot#>>'{shares,1}')::bigint)::text)
  from public.card_purchase_occurrences_read r where r.commitment_id=c.plan_id),'["60000","60000"]'::jsonb,
  'A soma efetiva por integrante preserva os shares contratados após recomposição') from match_case c;
select is((select jsonb_agg(r.snapshot->'shares' order by sequence) from public.card_purchase_occurrences_read r where r.commitment_id=c.plan_id),
  '[["10001","9999"],["10000","10000"],["10000","10000"],["9999","10001"],["10000","10000"],["10000","10000"]]'::jsonb,
  'Somente previsões futuras recebem o residual da recomposição cumulativa') from match_case c;

update match_case c set payload=jsonb_build_object('occurrenceId',(select id from public.card_purchase_occurrences_read where commitment_id=c.plan_id and sequence=6),
  'transactionId',p.movement,'transactionVersion',2,'decision','ADOPT_EXISTING_AND_REPLAN_OPEN') from real_purchases p where p.label='última';
update match_case set preview=public.preview_card_purchase_match(payload);
select is(public.save_card_purchase_match(payload,preview->'data',(select version from public.card_purchase_occurrences_read where id=(c.payload->>'occurrenceId')::uuid),
  gen_random_uuid(),'Tentativa sem parcela futura')->>'ok','false','A última ocorrência não transfere diferença para o passado') from match_case c;
select is((select count(*) from public.card_purchase_matches_read m where m.occurrence_id=(c.payload->>'occurrenceId')::uuid),0::bigint,
  'Tentativa impossível não grava correspondência') from match_case c;
select is((select snapshot from public.obligations_read where id=p.obligation_id),p.approved,
  'Tentativa impossível conserva a aprovação importada') from real_purchases p where p.label='última';

update match_case c set terms=terms||jsonb_build_object('description','Compra já importada','totalCents','20000','installmentCount',1,
  'firstPeriod','2057-08-01','firstDueDate','2057-08-15','responsibility','{"mode":"CUSTOM_AMOUNT","amounts":["10001","9999"]}'::jsonb,
  'adoptOccurrences',jsonb_build_array(jsonb_build_object('number',1,'transactionId',p.movement,'transactionVersion',2,
  'obligationId',p.obligation_id,'obligationVersion',1))) from real_purchases p where p.label='última';
update match_case set preview=public.preview_card_purchase_plan(terms);
select is(preview->>'ok','true','Plano pode nascer adotando uma obrigação já classificada') from match_case;
update match_case set receipt=public.create_card_purchase_plan(terms,preview->'data',0,gen_random_uuid(),'Adotar obrigação desde a contratação');
select is(receipt->>'ok','true','Plano registra adoção inicial sem gerar previsão duplicada') from match_case;
select is((select effective_obligation_id from public.card_purchase_occurrences_read where commitment_id=(c.receipt#>>'{data,id}')::uuid),p.obligation_id,
  'Plano desde a criação usa a obrigação real pré-existente') from match_case c cross join real_purchases p where p.label='última';
select is((select count(*) from public.obligations_history_read where commitment_id=(c.receipt#>>'{data,id}')::uuid),0::bigint,
  'Adoção inicial também evita criar e aposentar previsão fictícia no histórico') from match_case c;
reset role;
select throws_ok(format('update private.obligations set version=version+1 where id=%L',forecast_id),'23514',null,
  'Obrigação aposentada só admite leitura') from match_case;
select throws_ok(format('update private.obligation_components set description=description where obligation_id=%L',forecast_id),'23514',null,
  'Componentes aposentados conservam seu histórico') from match_case;
select throws_ok(format('update private.component_shares set cents=cents where component_id in(select id from private.obligation_components where obligation_id=%L)',forecast_id),
  '23514',null,'Shares de previsão aposentada são imutáveis') from match_case;
select throws_ok(format('insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents) values(%L,%L,%L,1)',c.household_id,p.movement,c.forecast_id),
  '23514',null,'FK física não permite vincular uma previsão aposentada') from match_case c cross join real_purchases p where p.label='última';
select throws_ok(format('select private.approve_manual_entry(%L,%L)',c.household_id,jsonb_build_object('accountId',c.account,'date','2057-03-15','direction','OUT','cents','1',
  'description','Tentativa sintética','economicType','EXPENSE','categoryId',c.category,'payerId',null,'operatorId',null,'obligationId',c.forecast_id)::text),
  '22023',null,'Entrada manual recusa seleção direta da previsão aposentada') from match_case c;
set constraints all immediate;
select * from finish();
rollback;
