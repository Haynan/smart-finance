begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','read_financial_report',array['date','integer'],'US-10-04 expõe relatório financeiro e categorias por página');
select has_function('public','list_financial_report_category',array['date','text','integer'],'US-10-04 abre itens da mesma base econômica');

create function pg_temp.report(p_period date,p_page integer default 1) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_financial_report(date,integer)') is not null then
    return public.read_financial_report(p_period,p_page);
  end if;
  return null;
end;$$;

create function pg_temp.category_report(p_period date,p_category text,p_page integer default 1) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.list_financial_report_category(date,text,integer)') is not null then
    return public.list_financial_report_category(p_period,p_category,p_page);
  end if;
  return null;
end;$$;
create temp table difference_context as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'difference-a-'||gen_random_uuid()||'@example.test' email_a,'difference-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,gen_random_uuid() refinancing,
  gen_random_uuid() connection,gen_random_uuid() ref,
  (now() at time zone 'America/Fortaleza')::date today,
  date_trunc('month',now() at time zone 'America/Fortaleza')::date period,
  (date_trunc('month',now() at time zone 'America/Fortaleza')+interval '1 month')::date next_period;
select private.initialize_household(household_id,'Conciliação de divergência sintética',email_a,email_b) from difference_context;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from difference_context
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from difference_context;
update difference_context c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and h.id=(select household_id from difference_context);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético da diferença','BANK','INDIVIDUAL',actor_a from difference_context;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Consumo sintético da diferença','CONSUMPTION' from difference_context
  union all select refinancing,household_id,'Prestação sintética não decomposta','UNDECOMPOSED' from difference_context;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from difference_context;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'bank-synthetic-difference' from difference_context;
create temp table difference_items (
  label text primary key,e bigint not null,bank_value bigint,allocated bigint,
  transaction_id uuid default gen_random_uuid(),recurrence_id uuid,occurrence_id uuid,obligation_id uuid,
  bank_input jsonb,bank_receipt jsonb,payload jsonb,preview jsonb,receipt jsonb,operation_key uuid default gen_random_uuid()
);
insert into difference_items(label,e,bank_value,allocated) values
  ('house',250000,268000,250000),('condo',60000,60000,60000),('internet',12000,11500,11500),('insurance',18000,null,null);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select i.transaction_id,c.household_id,c.bank,'PLUGGY',c.today::text,c.today,
    'Pagamento sintético '||i.label,i.bank_value,'OUT','UNCLASSIFIED','POSTED',c.actor_a,-i.bank_value,'BRL'
    from difference_items i cross join difference_context c where i.bank_value is not null;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,i.transaction_id::text,i.transaction_id,'{}' from difference_items i cross join difference_context c
    where i.bank_value is not null;
grant select,update on difference_context,difference_items to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from difference_context;
set local role authenticated;
update difference_items m set recurrence_id=(public.create_recurrence(jsonb_build_object(
  'description','Obrigação sintética '||m.label,'kind',case when m.label='house' then 'ADJUSTABLE' else 'FIXED' end,
  'categoryId',case when m.label='house' then c.refinancing else c.category end,'accountId',c.bank,
  'operationalPayerId',c.actor_a,'firstPeriod',c.period,'firstDueDate',c.today,'intervalMonths',1,
  'occurrenceCount',case when m.label='house' then 3 else 1 end,'regularCents',m.e::text,
  'responsibility','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid from difference_context c;
update difference_items m set (occurrence_id,obligation_id)=(select o.id,o.obligation_id from public.recurrence_occurrences_read o
  where o.recurrence_id=m.recurrence_id and o.sequence=1);
select is((select count(*) from difference_items where obligation_id is not null),4::bigint,'Fixture E02/E03 tem quatro parcelas aprovadas');
update difference_items m set bank_input=jsonb_build_object('transactionId',m.transaction_id,'transactionVersion',1,
  'contributions',jsonb_build_array(m.bank_value::text,'0'),
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',m.obligation_id,'obligationVersion',1,
    'cents',m.allocated::text,'reportVersion',null))) where m.allocated is not null;
update difference_items m set bank_receipt=public.record_bank_reconciliation(m.bank_input,
  public.preview_bank_reconciliation(m.bank_input)->'data',0,gen_random_uuid(),'Aplicação bancária inicial sintética') where m.bank_input is not null;
select is((select count(*) from difference_items where bank_receipt->>'ok'='true'),3::bigint,'Fixture E03 tem três desembolsos ativos sem inventar o quarto');
update difference_items m set payload=jsonb_build_object('paymentId',m.bank_receipt#>>'{data,id}','paymentVersion',1,
  'obligationId',m.obligation_id,'obligationVersion',1,'explanationVersion',0,'decision','EXPLAIN',
  'regularCents',case when m.label='house' then '262500' end,
  'future',case when m.label='house' then jsonb_build_object('period',c.next_period,'version',1,'customAmounts',null) end,
  'adjustments',jsonb_build_array(case when m.label='house' then
    jsonb_build_object('kind','LATE_FEE','signedCents','5500','avoidable',true,'reason','Multa de atraso informada','policy','{"mode":"PERSONAL_A"}'::jsonb,'categoryId',c.category)
    else jsonb_build_object('kind','DISCOUNT','signedCents','-500','avoidable',false,'reason','Desconto explicitamente confirmado',
      'policy','{"mode":"MATCH_REGULAR"}'::jsonb,'categoryId',null) end),
  'applyPendingCents',case when m.label='house' then '18000' else '0' end,'settle',true)
from difference_context c where m.label in('house','internet');

select is(jsonb_build_array(r.d#>'{competence,unexplainedCount}',r.d#>'{competence,unexplainedCents}'),
  '[1,"18000"]'::jsonb,'Sobra ainda sem motivo é diferença pendente, sem presumir tarifa')
from difference_context c cross join lateral(select pg_temp.report(c.period)#>'{data,report}' d) r;
update difference_items m set preview=public.preview_bank_difference(m.payload) where m.payload is not null;
update difference_items m set receipt=public.record_bank_difference(m.payload,m.preview->'data',0,m.operation_key,'Explicar diferença sintética')
where m.payload is not null;
select is((select count(*) from difference_items where receipt->>'ok'='true'),2::bigint,'Fixture confirma multa e desconto separadamente');
select is((select sum(o.paid_cents::bigint) from public.calendar_occurrences_read o join difference_items m on m.occurrence_id=o.id),
  339500::numeric,'Fixture possui R$ 3.395 de baixa conciliada em centavos');

select is(jsonb_build_array(r.d#>'{competence,expectedCents}',r.d#>'{competence,paidCents}',r.d#>'{competence,notLocatedCents}',
  r.d#>'{competence,avoidableCents}',r.d#>'{competence,discountCents}',r.d#>'{competence,adjustmentCents}',
  r.d#>'{competence,unexplainedCents}'),
  '["352500","339500","18000","5500","500","12500","0"]'::jsonb,
  'CT-12: E03 expõe 3525 previsto, 3395 pago, 180 não localizado, 55 evitável, 5 de desconto e reajuste à parte')
from difference_context c cross join lateral(select pg_temp.report(c.period)#>'{data,report}' d) r;
select is(jsonb_build_array(r.d#>'{income,status}',r.d#>'{income,confirmedCents}',r.d#>'{income,committedBasisPoints}'),
  '["MISSING",null,null]'::jsonb,'Renda ausente não produz porcentagem ou nota')
from difference_context c cross join lateral(select pg_temp.report(c.period)#>'{data,report}' d) r;
select is(pg_temp.report(c.period)#>'{data,report,punctuality}','{"eligible":3,"onTime":3}'::jsonb,
  'Pontualidade usa três quitações comprovadas e não presume atraso do seguro') from difference_context c;
select is((select count(*) from jsonb_array_elements(pg_temp.report(c.period)#>'{data,report,upcoming,rows}') x
  join difference_items i on x->>'id'=i.obligation_id::text where i.label='insurance'),1::bigint,
  'Vencimentos incluem uma única obrigação sem pagamento') from difference_context c;
select is((select count(*) from jsonb_array_elements(pg_temp.report(c.period)#>'{data,report,ending,rows}') x
  join difference_items i on x->>'id'=i.recurrence_id::text where i.label in('condo','insurance','internet')),3::bigint,
  'Término identifica contratos finitos independentemente de situação de quitação') from difference_context c;
select is((select r->>'expenseCents' from jsonb_array_elements(pg_temp.report(c.period)#>'{data,categories,rows}') r
  where r->>'id'=c.category::text),
  (select sum((r->>'cents')::bigint)::text from jsonb_array_elements(pg_temp.category_report(c.period,c.category::text)#>'{data,rows}') r),
  'Tabela e detalhe usam a mesma base aprovada de categoria') from difference_context c;
select ok((select coalesce(sum((r->>'cents')::bigint),0)>0
  from jsonb_array_elements(pg_temp.category_report(c.period,c.category::text)#>'{data,rows}') r),
  'Categoria expõe suas bases positivas e não um extrato de caixa') from difference_context c;
select is(pg_temp.category_report(c.period,c.category::text,2)#>'{data,rows}','[]'::jsonb,
  'Detalhe tem paginação, com tamanho e total independentes') from difference_context c;

reset role;
insert into private.accounts(id,household_id,name,type,ownership,owner_id,balance_cents,balance_date)
  select gen_random_uuid(),household_id,'Cartão sintético com limite','CREDIT_CARD','INDIVIDUAL',actor_a,90000000,today from difference_context;
update private.accounts a set balance_cents=150000,balance_date=c.today from difference_context c where a.id=c.bank;
insert into private.bank_transactions(household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select c.household_id,c.bank,'PLUGGY',c.today::text,c.today,x.description,x.cents,x.direction,x.kind,'POSTED',c.actor_a,
    case when x.direction='IN' then x.cents else -x.cents end,'BRL'
  from difference_context c cross join(values
    ('Entrada sintética de empréstimo',80000,'IN','LOAN_RECEIPT'),('Ponta própria sintética de saída',10000,'OUT','OWN_TRANSFER'),
    ('Ponta própria sintética de entrada',10000,'IN','OWN_TRANSFER')) x(description,cents,direction,kind);
set local role authenticated;
select is(jsonb_build_array(r.d#>'{cash,inCents}',r.d#>'{cash,outCents}',r.d#>'{cash,internalInCents}',
  r.d#>'{cash,internalOutCents}',r.d#>'{projection,knownBalanceCents}',r.d#>'{income,status}'),
  '["80000","339500","10000","10000","150000","MISSING"]'::jsonb,
  'CT-51: caixa considera fluxo externo e interno separadamente, ignora limite de cartão e empréstimo não vira renda')
from difference_context c cross join lateral(select pg_temp.report(c.period)#>'{data,report}' d) r;

select is(public.set_income_period(c.actor_a,(c.period-interval '1 month')::date,'190000',0,gen_random_uuid(),
  'Confirmar primeira renda sintética anterior',true)->>'ok','true','Fixture tem renda anterior de A') from difference_context c;
select is(public.set_income_period(c.actor_b,(c.period-interval '1 month')::date,'90000',0,gen_random_uuid(),
  'Confirmar segunda renda sintética anterior',true)->>'ok','true','Fixture tem renda anterior de B') from difference_context c;
select is(jsonb_build_array(r.d#>'{income,status}',r.d#>'{income,consideredCents}',r.d#>'{income,confirmedCents}',r.d#>'{income,committedBasisPoints}'),
  '["PROJECTED","280000",null,null]'::jsonb,'CT-48: projeção rotulada não serve de denominador confirmado')
from difference_context c cross join lateral(select pg_temp.report(c.period)#>'{data,report}' d) r;
create temp table variable_charge as select c.next_period,c.category,
  (public.create_recurrence(jsonb_build_object('description','Cobrança sintética sem rateio confirmado',
    'kind','VARIABLE','categoryId',c.category,'accountId',c.bank,'operationalPayerId',c.actor_a,'firstPeriod',c.next_period,
    'firstDueDate',c.next_period+5,'intervalMonths',1,'occurrenceCount',1,'estimatedCents','5000',
    'responsibility','{"mode":"INCOME_RATIO"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid id
  from difference_context c;
select ok(id is not null,'Fixture cria obrigação variável antes de ter valor comprovado') from variable_charge;
select is(pg_temp.report(v.next_period)#>>'{data,report,competence,expensesCents}','0',
  'Previsões futuras e estimativa sem cobrança não viram despesa realizada') from variable_charge v;
select is(public.set_recurrence_charge(v.id,v.next_period,'9900',1,gen_random_uuid(),
  'Confirmar valor cobrado em extrato sintético')->>'ok','true','Fixture registra nominal com rateio apenas projetado')
from variable_charge v;
select is((select jsonb_build_array(o.obligation_id,o.responsibility_status,o.expected_cents) from public.recurrence_occurrences_read o
  where o.recurrence_id=v.id),'[null,"PROJECTED","9900"]'::jsonb,'Valor conhecido não materializa obrigação com renda projetada')
from variable_charge v;
select is(pg_temp.report(v.next_period)#>>'{data,report,competence,expensesCents}','9900',
  'Cobrança comprovada aparece como consumo pela competência mesmo sem rateio confirmado') from variable_charge v;
select is(public.set_income_period(c.actor_a,c.next_period,'0',0,gen_random_uuid(),'Confirmar renda zero sintética futura',true)->>'ok',
  'true','Fixture confirma zero de A') from difference_context c;
select is(public.set_income_period(c.actor_b,c.next_period,'0',0,gen_random_uuid(),'Confirmar renda zero sintética futura',true)->>'ok',
  'true','Fixture confirma zero de B') from difference_context c;
select is(jsonb_build_array(r.d#>'{income,status}',r.d#>'{income,confirmedCents}',r.d#>'{income,committedBasisPoints}'),
  '["ZERO","0",null]'::jsonb,'FIN-57: denominador zero deixa razão indisponível')
from difference_context c cross join lateral(select pg_temp.report(c.next_period)#>'{data,report}' d) r;

create temp table frozen_report as
  select c.period,c.category,public.read_period_closure(c.period)->'data' review,
    pg_temp.report(c.period)->'data' live,pg_temp.category_report(c.period,c.category::text)->'data' live_category
  from difference_context c;
select is(public.close_period(f.period,
  (select jsonb_agg(j->'kind') from jsonb_array_elements(f.review->'checks') j where j->>'required'='true'),
  f.review->>'stamp',0,gen_random_uuid(),'Fechar relatório financeiro com exceções explícitas')->>'ok',
  'true','Fixture fecha o mês por competência') from frozen_report f;
select is(public.set_income_period(c.actor_a,(c.period-interval '1 month')::date,'300000',1,gen_random_uuid(),
  'Atualizar renda de um mês anterior ainda aberto',true)->>'ok','true','Renda de outro mês pode ser atualizada') from difference_context c;
select is(pg_temp.report(f.period)#>>'{data,basis}','CLOSED','Relatório indica competência fechada') from frozen_report f;
select is(pg_temp.report(f.period)#>'{data,report}',f.live->'report','Snapshot preserva relatório inteiro após mudança da renda')
from frozen_report f;
select is(pg_temp.category_report(f.period,f.category::text)#>'{data,rows}',f.live_category->'rows',
  'Detalhe fechado usa as linhas congeladas do gráfico') from frozen_report f;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from difference_context;
-- [MFA removido na 0054] select is(pg_temp.report(c.period)->>'code','MFA_REQUIRED','AAL1 não lê relatório mensal') from difference_context c;
-- [MFA removido na 0054] select is(pg_temp.category_report(c.period,c.category::text)->>'code','MFA_REQUIRED','AAL1 não lê bases da categoria') from difference_context c;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from difference_context;
set local role authenticated;
select is(jsonb_typeof(pg_temp.report(c.next_period)#>'{data,report,settlement}'),'object',
  'Relatório da família com dois integrantes possui crédito bilateral') from difference_context c;
reset role;
update public.household_members m set active=false from difference_context c where m.id=c.actor_b;
insert into private.bank_transactions(household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
select c.household_id,c.bank,'PLUGGY',c.next_period::text,c.next_period,'Saída pendente de família com um integrante',
  100,'OUT','UNCLASSIFIED','PENDING',c.actor_a,-100,'BRL' from difference_context c;
set local role authenticated;
select is(jsonb_build_array(r.d->'settlement',r.d#>'{competence,expensesCents}',r.d#>'{income,status}'),
  '[null,"9900","MISSING"]'::jsonb,'Sem segundo membro, só o acerto fica indisponível e não aparece saldo fictício')
from difference_context c cross join lateral(select pg_temp.report(c.next_period)#>'{data,report}' d) r;
select is((select p->>'count' from jsonb_array_elements(pg_temp.report(c.next_period)#>'{data,report,pending}') p
  where p->>'kind'='UNCLASSIFIED'),'1','Família de um integrante mantém saída pendente no checklist')
from difference_context c;
reset role;
select lives_ok('set constraints all immediate','Relatório preserva os grafos de pagamentos existentes');
select * from finish();
rollback;
