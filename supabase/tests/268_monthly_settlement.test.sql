begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();
create temp table bank_case as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'bank-a-'||gen_random_uuid()||'@example.test' email_a,'bank-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref;
select private.initialize_household(household_id,'Conciliação bancária sintética isolada',email_a,email_b) from bank_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from bank_case
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from bank_case;
update bank_case c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from bank_case)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético para quitação','BANK','INDIVIDUAL',actor_a from bank_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Despesa sintética para quitação','CONSUMPTION' from bank_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from bank_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'bank-synthetic-reconciliation' from bank_case;

select has_function('public','read_monthly_settlement',array['date'],'US-10-01 expõe saldo mensal bilateral');
select has_function('public','list_monthly_settlement_lines',array['date','text','integer'],'US-10-01 pagina bases por bloco');
create function pg_temp.monthly_summary(p_period date) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_monthly_settlement(date)') is null then return null;end if;
  return public.read_monthly_settlement(p_period);
end;$$;
create function pg_temp.monthly_lines(p_period date,p_block text,p_page integer default 1) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.list_monthly_settlement_lines(date,text,integer)') is null then return null;end if;
  return public.list_monthly_settlement_lines(p_period,p_block,p_page);
end;$$;
alter table bank_case add column cash uuid default gen_random_uuid(),add column card uuid default gen_random_uuid(),
  add column opening_id uuid,add column card_plan_id uuid;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select b.cash,b.household_id,'Caixa sintético mensal','CASH','JOINT',null from bank_case b
  union all select b.card,b.household_id,'Cartão mensal aberto sintético','CREDIT_CARD','INDIVIDUAL',b.actor_a from bank_case b;
create temp table settlement_fixture (
  label text primary key,description text,period date,day date,amount bigint,share_a bigint,share_b bigint,payer_a boolean,
  provision boolean default false,obligation_id uuid,transaction_id uuid,payment_id uuid,original_posting uuid,terms jsonb
);
insert into settlement_fixture(label,description,period,day,amount,share_a,share_b,payer_a,provision) values
  ('market','Supermercado E01','2041-03-01','2041-03-15',100000,70000,30000,true,false),
  ('dinner','Jantar E01','2041-03-01','2041-03-15',20000,10000,10000,false,false),
  ('personal','Compra pessoal de B E01','2041-03-01','2041-03-15',30000,0,30000,true,false),
  ('internet','Internet E01','2041-03-01','2041-03-15',10000,7000,3000,false,false),
  ('provisional','Compra informada sem comprovação','2041-07-01','2041-07-10',10000,5000,5000,true,true);
grant select,update on bank_case,settlement_fixture to authenticated;

create temp table outside_family as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'other-a-'||gen_random_uuid()||'@example.test' email_a,'other-b-'||gen_random_uuid()||'@example.test' email_b;
select private.initialize_household(household_id,'Família sintética independente',email_a,email_b) from outside_family;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from outside_family
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from outside_family;
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h join outside_family f on f.household_id=h.id where m.household_id=h.id;
grant select on outside_family to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update bank_case b set opening_id=(public.propose_opening_balance('{"date":"2041-02-10","credits":["7000","-7000"]}',0,
  gen_random_uuid(),'Propor saldo inicial sintético anterior a E01')#>>'{data,id}')::uuid;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_b,'aal','aal2','role','authenticated')::text,true) from bank_case;
select is(public.accept_opening_balance(b.opening_id,1,gen_random_uuid(),'Aceitar saldo do outro integrante')->>'ok',
  'true','Fixture: A propõe e B aceita saldo inicial') from bank_case b;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
update settlement_fixture f set terms=jsonb_build_object('description',f.description,'period',f.period,'dueDate',f.day,'total',f.amount::text,
  'components',jsonb_build_array(jsonb_build_object('description','Consumo sintético','kind','BASE','cents',f.amount::text,
    'policy',jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',jsonb_build_array(f.share_a::text,f.share_b::text)))));
update settlement_fixture f set obligation_id=(public.create_commitment(f.terms,public.preview_commitment(f.terms)->'data',0,
  gen_random_uuid(),'Confirmar rateio sintético de E01')#>>'{data,id}')::uuid;
update settlement_fixture f set transaction_id=(public.record_manual_entry(jsonb_build_object('accountId',case when f.provision then b.bank else b.cash end,
  'date',f.day,'direction','OUT','cents',f.amount::text,'description',f.description,'economicType','EXPENSE',
  'payerId',case when f.payer_a then b.actor_a else b.actor_b end,'operatorId',null,'categoryId',null,'obligationId',f.obligation_id),
  0,gen_random_uuid(),'Registrar saída sintética já vinculada')#>>'{data,id}')::uuid from bank_case b;
update settlement_fixture f set terms=jsonb_build_object('transactionId',f.transaction_id,'date',f.day,'confirmed',not f.provision,
  'contributions',case when f.payer_a then jsonb_build_array(f.amount::text,'0') else jsonb_build_array('0',f.amount::text) end);
update settlement_fixture f set payment_id=(public.record_payment(f.terms,public.preview_payment(f.terms)->'data',0,
  gen_random_uuid(),'Aplicar alocação sintética da fixture')#>>'{data,id}')::uuid;
select is((select count(*) from settlement_fixture where payment_id is not null),5::bigint,'Fixture tem quatro pagamentos e uma provisão');
select is((select sum(s.cents::bigint) from public.settlement_postings_read s join settlement_fixture f on f.payment_id=s.payment_id
  cross join bank_case b where s.member_id=b.actor_a and not f.provision),43000::numeric,'Base canônica de E01 já comprova crédito 430');

select is(jsonb_build_array(d->'previousCredit',d#>'{confirmed,contributions}',d#>'{confirmed,responsibility}',d#>'{confirmed,advance}',
  d#>'{confirmed,opening}',d#>'{confirmed,reimbursed}',d#>'{confirmed,periodCredit}',d#>'{confirmed,endingCredit}'),
  '[["7000","-7000"],["130000","30000"],["87000","73000"],["43000","-43000"],
    ["0","0"],["0","0"],["43000","-43000"],["50000","-50000"]]'::jsonb,
  'CT-09: E01 explica 430 com saldo inicial em coluna separada')
from (select pg_temp.monthly_summary('2041-03-01')->'data' d) summary;
select is(jsonb_build_array(d->'previousCredit',d#>'{confirmed,opening}',d#>'{confirmed,contributions}',d#>'{confirmed,endingCredit}'),
  '[["0","0"],["7000","-7000"],["0","0"],["7000","-7000"]]'::jsonb,
  'Abertura confirmada entra no mês sem criar pagamento de consumo')
from (select pg_temp.monthly_summary('2041-02-01')->'data' d) summary;
select is(jsonb_build_array(l.d->'total',jsonb_array_length(l.d->'rows')),'[4,4]'::jsonb,
  'Quatro pagamentos de março aparecem como quatro bases, não oito postings')
from (select pg_temp.monthly_lines('2041-03-01','CONFIRMED')->'data' d) l;
select is((select count(*) from jsonb_array_elements(pg_temp.monthly_lines('2041-02-01','CONFIRMED')#>'{data,rows}') x
  where x->>'kind'='OPENING_APPLY' and x->>'referenceId'=b.opening_id::text),1::bigint,'Detalhe aponta à abertura original')
from bank_case b;

select is(jsonb_build_array(s.value#>'{data,forecast,approvedDue}',l.value#>'{data,total}'),
  '[["0","0"],0]'::jsonb,'E01 liquidado não reaparece como previsão em aberto')
from (select pg_temp.monthly_summary('2041-03-01') value) s
cross join (select pg_temp.monthly_lines('2041-03-01','FORECAST') value) l;
select is(public.reverse_payment(f.payment_id,'2041-04-12',1,gen_random_uuid(),'Reverter em mês posterior',
  public.preview_payment_reversal(f.payment_id,'2041-04-12',1)->'data')->>'ok','true','Fixture grava estorno em abril preservando março')
from settlement_fixture f where f.label='personal';
select is(public.reverse_opening_balance(b.opening_id,'2041-04-02',2,gen_random_uuid(),'Reverter abertura em mês posterior')->>'ok',
  'true','Fixture grava reversão do saldo inicial em abril') from bank_case b;
select is(pg_temp.monthly_summary('2041-03-01')#>'{data,confirmed,endingCredit}','["50000","-50000"]'::jsonb,
  'Reversões em outro mês não reescrevem o saldo histórico de março');
select is(jsonb_build_array(d->'previousCredit',d#>'{confirmed,contributions}',d#>'{confirmed,responsibility}',d#>'{confirmed,advance}',
  d#>'{confirmed,opening}',d#>'{confirmed,periodCredit}',d#>'{confirmed,endingCredit}'),
  '[["50000","-50000"],["-30000","0"],["0","-30000"],["-30000","30000"],
    ["-7000","7000"],["-37000","37000"],["13000","-13000"]]'::jsonb,
  'Abril carrega o saldo fechado e separa estorno do pagamento e da abertura')
from (select pg_temp.monthly_summary('2041-04-01')->'data' d) summary;
select is((select jsonb_build_array(l.row->'postingDate',l.row->'paidOn',l.row->'version',l.row->'reversesId') from
  jsonb_array_elements(pg_temp.monthly_lines('2041-04-01','CONFIRMED')#>'{data,rows}') as l(row)
  where l.row->>'kind'='PAYMENT_REVERSE' and l.row->>'referenceId'=f.payment_id::text),
  jsonb_build_array('2041-04-12','2041-03-15',2,s.id),
  'Detalhe do estorno usa mês contábil e aponta à geração original')
from settlement_fixture f cross join bank_case b join public.settlement_postings_read s on s.member_id=b.actor_a and s.kind='APPLY'
where f.label='personal' and s.payment_id=f.payment_id;

select has_function('public','read_settlement_event',array['uuid'],'Detalhe consulta uma geração imutável do ledger');
create function pg_temp.monthly_event(p_id uuid) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_settlement_event(uuid)') is null then return null;end if;
  return public.read_settlement_event(p_id);
end;$$;
update settlement_fixture f set original_posting=(select s.id from public.settlement_postings_read s cross join bank_case b
  where s.payment_id=f.payment_id and s.member_id=b.actor_a and s.kind='APPLY') where f.label='personal';
select is(jsonb_build_array(e.d->'members',e.d#>'{line,id}',e.d#>'{line,postingDate}',
  e.d#>'{line,kind}',e.d#>'{line,version}',e.d#>'{line,credits}'),
  jsonb_build_array(to_jsonb(array[b.actor_a,b.actor_b]),f.original_posting,'2041-03-15','PAYMENT_APPLY',1,'["30000","-30000"]'::jsonb),
  'Detalhe de março continua na geração paga original depois do estorno de abril')
from settlement_fixture f cross join bank_case b
cross join lateral (select pg_temp.monthly_event(f.original_posting)->'data' d) e where f.label='personal';
select is(jsonb_build_array(e.d#>'{line,reversesId}',e.d#>'{line,paid}',e.d#>'{line,kind}',e.d#>'{line,version}'),
  jsonb_build_array(s.reverses,'["0","0"]'::jsonb,'OPENING_REVERSE',3),'Abertura revertida liga à geração original sem mostrar pagamento')
from bank_case b join public.settlement_postings_read s on s.opening_id=b.opening_id and s.member_id=b.actor_a and s.kind='REVERSE'
cross join lateral (select pg_temp.monthly_event(s.id)->'data' d) e;
select is(pg_temp.monthly_event(s.id)->>'code','FORBIDDEN','Posting de B não é uma segunda base navegável')
from settlement_fixture f cross join bank_case b join public.settlement_postings_read s on s.member_id=b.actor_b and s.kind='APPLY'
where f.label='personal' and s.payment_id=f.payment_id;
with requests as (
  select jsonb_build_object('accountId',b.card,'categoryId',b.category,'description','Cartão aberto sintético',
    'contractDate','2041-05-07','totalCents','15000','installmentCount',1,
    'firstPeriod','2041-05-01','firstDueDate','2041-05-10','responsibility','{"mode":"HALF"}'::jsonb,'adoptOccurrences','[]'::jsonb) terms
  from bank_case b)
update bank_case b set card_plan_id=(public.create_card_purchase_plan(r.terms,public.preview_card_purchase_plan(r.terms)->'data',
  0,gen_random_uuid(),'Manter compra aprovada sem pagamento')#>>'{data,id}')::uuid from requests r;
select ok(b.card_plan_id is not null,'Fixture aprova compra do cartão sem presumir pagamento') from bank_case b;
select is(jsonb_build_array(d#>'{forecast,approvedDue}',d#>'{confirmed,periodCredit}',d#>'{provisional,credits}'),
  '[["7500","7500"],["0","0"],["0","0"]]'::jsonb,'CT-28: cartão aberto acrescenta somente previsão')
from (select pg_temp.monthly_summary('2041-05-01')->'data' d) summary;
select is((select count(*) from jsonb_array_elements(pg_temp.monthly_lines('2041-05-01','FORECAST')#>'{data,rows}') x
  where x->>'kind'='CARD_PURCHASE' and x->>'commitmentId'=b.card_plan_id::text),1::bigint,
  'CT-28: previsão rastreia obrigação da compra uma vez')
from bank_case b;
select is(jsonb_build_array(d#>'{provisional,credits}',d#>'{provisional,count}',d#>'{confirmed,periodCredit}',d#>'{confirmed,endingCredit}'),
  '[["5000","-5000"],1,["0","0"],["13000","-13000"]]'::jsonb,
  'Pagamento informado só entra em provisório e conserva saldo confirmado transportado')
from (select pg_temp.monthly_summary('2041-07-01')->'data' d) summary;
select is((select count(*) from jsonb_array_elements(pg_temp.monthly_lines('2041-07-01','PROVISIONAL')#>'{data,rows}') x
  where x->>'id'=f.payment_id::text and x->'credits'='["5000","-5000"]'::jsonb),1::bigint,
  'Provisório detalha o pagamento vigente e suas cotas projetadas') from settlement_fixture f where f.provision;

select is((select count(*) from generate_series(1,21) g(n) where public.create_recurrence(jsonb_build_object(
  'description','Vencimento sintético '||g.n,'kind','FIXED','categoryId',b.category,'accountId',b.bank,'operationalPayerId',b.actor_a,
  'firstPeriod','2041-06-01','firstDueDate','2041-06-18','intervalMonths',1,'occurrenceCount',1,'regularCents','20',
  'responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())->>'ok'='true'),21::bigint,'Fixture tem mais de uma página de previsões')
from bank_case b;
select is(jsonb_build_array(d->'total',jsonb_array_length(d->'rows')),'[21,20]'::jsonb,'Página 1 mantém contagem completa estável')
from (select pg_temp.monthly_lines('2041-06-01','FORECAST',1)->'data' d) l;
select is(jsonb_build_array(d->'total',jsonb_array_length(d->'rows')),'[21,1]'::jsonb,'Página 2 traz o último item da mesma competência')
from (select pg_temp.monthly_lines('2041-06-01','FORECAST',2)->'data' d) l;
select is(public.create_recurrence(jsonb_build_object(
  'description','Recorrência sintética sem renda confirmada','kind','FIXED','categoryId',b.category,'accountId',b.bank,
  'operationalPayerId',b.actor_a,'firstPeriod','2041-08-01','firstDueDate','2041-08-18','intervalMonths',1,
  'occurrenceCount',1,'regularCents','1234','responsibility','{"mode":"INCOME_RATIO"}'::jsonb),gen_random_uuid())->>'ok','true',
  'Fixture com total conhecido e cotas em revisão') from bank_case b;
select is(jsonb_build_array(q.row->'status',q.row->'dueCents',q.row->'shares',q.row->'occurrenceId'=q.row->'id'),
  '["UNKNOWN","1234",null,true]'::jsonb,'Previsão desconhecida conserva o total conhecido e permite rastrear ocorrência sem obrigação')
from (select pg_temp.monthly_lines('2041-08-01','FORECAST')#>'{data,rows,0}' row) q;
select is(pg_temp.monthly_summary('2041-06-02')->>'code','VALIDATION_ERROR','Competência exige primeiro dia');
select is(pg_temp.monthly_lines('2041-06-01','FORECAST',0)->>'code','VALIDATION_ERROR','Pagina zero não é aceita');
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from bank_case;
-- [MFA removido na 0054] select is(pg_temp.monthly_summary('2041-03-01')->>'code','MFA_REQUIRED','AAL1 não vê o saldo do mês');
-- [MFA removido na 0054] select is(pg_temp.monthly_lines('2041-03-01','CONFIRMED')->>'code','MFA_REQUIRED','AAL1 não vê detalhe do mês');
-- [MFA removido na 0054] select is(pg_temp.monthly_event(f.original_posting)->>'code','MFA_REQUIRED','AAL1 não lê uma base financeira pelo id')
-- [MFA removido na 0054] from settlement_fixture f where f.label='personal';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from outside_family;
select is(jsonb_array_length(pg_temp.monthly_lines('2041-03-01','CONFIRMED')#>'{data,rows}'),0,
  'Na competência sem vendas ou pagamentos próprios, outra família não enxerga E01');
select is(pg_temp.monthly_event(f.original_posting)->>'code','FORBIDDEN','Outra família não lê uma base financeira pelo id')
from settlement_fixture f where f.label='personal';
reset role;
select ok(case when to_regprocedure('public.read_settlement_event(uuid)') is null then false
  else not has_function_privilege('anon','public.read_settlement_event(uuid)','EXECUTE')
    and not has_function_privilege('service_role','public.read_settlement_event(uuid)','EXECUTE') end,
  'Detalhe não abre execução anônima nem via conta de serviço');
select lives_ok('set constraints all immediate','Grafo sintético de pagamentos e aberturas fecha');
select * from finish();
rollback;
