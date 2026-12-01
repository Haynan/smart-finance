begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table responsibility_case(account_id uuid default gen_random_uuid(),a uuid,b uuid);
insert into responsibility_case(a,b) select
  (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (select id from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account_id,'11111111-1111-4111-8111-111111111111','Pesos sintéticos '||account_id,'BANK','INDIVIDUAL',a from responsibility_case;
create temp table responsibility_policy(label text,id uuid default gen_random_uuid(),policy jsonb,cents text,expected text,weights jsonb,payload jsonb,preview jsonb,result jsonb);
insert into responsibility_policy(label,policy,cents,expected,weights) values
  ('CUSTOM_AMOUNT 100% A','{"mode":"CUSTOM_AMOUNT","amounts":["10000","0"]}','10000','PERSONAL_A','["10000","0"]'),
  ('CUSTOM_PERCENT 100% A','{"mode":"CUSTOM_PERCENT","points":["10000","0"]}','10000','PERSONAL_A','["10000","0"]'),
  ('CUSTOM_AMOUNT 100% B','{"mode":"CUSTOM_AMOUNT","amounts":["0","10000"]}','10000','PERSONAL_B','["0","10000"]'),
  ('CUSTOM_PERCENT 100% B','{"mode":"CUSTOM_PERCENT","points":["0","10000"]}','10000','PERSONAL_B','["0","10000"]'),
  ('INCOME_RATIO com renda de A zero','{"mode":"INCOME_RATIO"}','10000','PERSONAL_B','["0","300000"]'),
  ('HALF de um centavo com residual de A','{"mode":"HALF"}','1','SHARED','["1","1"]');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select p.id,'11111111-1111-4111-8111-111111111111',c.account_id,'PLUGGY','2045-03-15','2045-03-15','Responsabilidade sintética '||p.label,p.cents::bigint,'OUT','UNCLASSIFIED','POSTED',c.a,-p.cents::bigint,'BRL'
  from responsibility_case c cross join responsibility_policy p;
update responsibility_policy set payload=jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',id,'version',1,'obligationId',null,'obligationVersion',null,
  'purchase',jsonb_build_object('description','Política sintética '||label,'period','2045-03-01','dueDate','2045-03-15','total',cents,'components',jsonb_build_array(jsonb_build_object('description','Componente de responsabilidade','kind','BASE','cents',cents,'policy',policy))))),
  'economicType','EXPENSE','categoryId',null,'operatorId',null);
grant select on responsibility_case to authenticated;
grant select,update on responsibility_policy to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.set_income_period(a,'2045-03-01','0',0,gen_random_uuid(),'Confirmar renda sintética zero de A',true)->>'ok','true','Renda zero de A explicitamente confirmada') from responsibility_case;
select is(public.set_income_period(b,'2045-03-01','300000',0,gen_random_uuid(),'Confirmar renda sintética positiva de B',true)->>'ok','true','Renda positiva de B explicitamente confirmada') from responsibility_case;
update responsibility_policy set preview=public.preview_transaction_classification(payload);
select is(preview->>'ok','true',label||': prévia aprovada pelo motor real') from responsibility_policy;
select is(preview->'data'->'records'->0->'purchase'->'components'->0->'snapshot'->'weights',weights,label||': pesos aprovados exatos') from responsibility_policy;
update responsibility_policy set result=public.classify_transactions(payload,preview->'data',0,gen_random_uuid(),'Classificar responsabilidade pelos pesos aprovados');
select is(result->>'ok','true',label||': classificação gravada') from responsibility_policy;
select is((select responsibility from public.review_transactions_read where id=p.id),expected,label||': rótulo segue pesos, não nome da política nem shares arredondados') from responsibility_policy p;
reset role;
select is((select s.cents from private.component_shares s join private.obligation_components c on c.id=s.component_id join private.transaction_obligation_links l on l.obligation_id=c.obligation_id
  where l.transaction_id=p.id and s.member_id=(select b from responsibility_case)),0::bigint,'HALF continua com share de B zero por residual sem virar responsabilidade pessoal') from responsibility_policy p where policy->>'mode'='HALF';
select lives_ok($$set constraints all immediate$$,'Rótulos derivados dos pesos não alteram a conservação dos shares reais');
select * from finish();
rollback;
