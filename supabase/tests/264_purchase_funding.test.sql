begin;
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

create temp table funding_loans(label text primary key,source_id uuid default gen_random_uuid(),amount bigint,received_on date,loan_id uuid,policy jsonb);
insert into funding_loans(label,amount,received_on,policy) values
  ('main',120000,'2024-03-02','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'),
  ('extra',10000,'2024-03-02','{"mode":"HALF"}'),
  ('later',20000,'2024-04-01','{"mode":"HALF"}');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select l.source_id,c.household_id,c.bank,'PLUGGY',l.received_on::text,l.received_on,'Entrada sintética de origem '||l.label,l.amount,'IN',
    'UNCLASSIFIED','POSTED',c.actor_a,l.amount,'BRL' from funding_loans l cross join bank_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,l.source_id::text,l.source_id,'{}'::jsonb from funding_loans l cross join bank_case c;
create temp table funding_purchases(label text primary key,total bigint,obligation_id uuid,component_id uuid,payload jsonb,preview jsonb,result jsonb,
  request_key uuid default gen_random_uuid());
insert into funding_purchases(label,total) values ('full',120000),('partial',10000),('other',1000),('discount',2000),('paid',1000);
create temp table known_purchase_payment as select gen_random_uuid() transaction_id,null::uuid payment_id from bank_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select p.transaction_id,b.household_id,b.bank,'PLUGGY','2024-03-04',date '2024-03-04','Pagamento sintético de compra própria',1000,'OUT',
    'UNCLASSIFIED','POSTED',b.actor_a,-1000,'BRL' from known_purchase_payment p cross join bank_case b;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,l.transaction_id::text,l.transaction_id,'{}'::jsonb from known_purchase_payment l cross join bank_case c;

create function pg_temp.get_funding(p_id uuid) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_purchase_funding(uuid)') is null then return null;end if;
  return public.read_purchase_funding(p_id);
end;$$;
create function pg_temp.preview_funding(p_payload jsonb) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.preview_purchase_funding(jsonb)') is null then return null;end if;
  return public.preview_purchase_funding(p_payload);
end;$$;
create function pg_temp.record_funding(p_payload jsonb,p_preview jsonb,p_key uuid,p_reason text) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.record_purchase_funding(jsonb,jsonb,integer,uuid,text)') is null then return null;end if;
  return public.record_purchase_funding(p_payload,p_preview,(p_payload->>'fundingVersion')::integer,p_key,p_reason);
end;$$;
create function pg_temp.list_funding(p_period date,p_page integer) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.list_purchase_funding_pending(date,integer)') is null then return null;end if;
  return public.list_purchase_funding_pending(p_period,p_page);
end;$$;
grant select,update on bank_case,funding_loans,funding_purchases,known_purchase_payment to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
with requests as (
  select l.label,jsonb_build_object('description','Empréstimo sintético de origem '||l.label,'creditor',jsonb_build_object('kind','NEW','name','Credor '||l.label),
    'contractDate',l.received_on,'principalCents',l.amount::text,'chargesCents','0','totalToRepayCents',l.amount::text,'forgiveness',null,
    'responsibility',l.policy,'firstDueDate','2024-05-10','installmentCount',1,
    'receipt',jsonb_build_object('kind','NEW','transactionId',l.source_id,'transactionVersion',1,'confirmCash',false)) payload
  from funding_loans l
)
update funding_loans l set loan_id=(public.create_cash_loan(r.payload,public.preview_cash_loan(r.payload)->'data',0,
  gen_random_uuid(),'Registrar origem real sintética')#>>'{data,id}')::uuid from requests r where r.label=l.label;
with requests as (
  select p.label,jsonb_build_object('description','Compra sintética '||p.label,'period','2024-03-01','dueDate','2024-03-10',
    'total',p.total::text,'components',case when p.label='discount' then
      '[{"kind":"BASE","description":"Principal A","cents":"10000","policy":{"mode":"PERSONAL_A"}},
      {"kind":"FEE","description":"Encargo B","cents":"1000","policy":{"mode":"PERSONAL_B"}},
      {"kind":"DISCOUNT","description":"Desconto A","cents":"9000","policy":{"mode":"PERSONAL_A"}}]'::jsonb
    else jsonb_build_array(jsonb_build_object('kind','BASE','description','Aquisição','cents',p.total::text,
      'policy','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'::jsonb)) end) payload
  from funding_purchases p
)
update funding_purchases p set obligation_id=(public.create_commitment(r.payload,public.preview_commitment(r.payload)->'data',0,
  gen_random_uuid(),'Criar aquisição sintética com cotas aprovadas')#>>'{data,id}')::uuid from requests r where r.label=p.label;
update funding_purchases p set component_id=(select c.id from private.obligation_components c
  where c.obligation_id=p.obligation_id and c.position=1);
select is((select count(*) from funding_loans where loan_id is not null),3::bigint,'Três recebimentos em empréstimos são comprovados');
select is((select count(*) from funding_purchases where component_id is not null),5::bigint,'Cinco compras com componentes aprovados');
select is(pg_temp.get_funding(p.obligation_id)#>>'{data,originStatus}','PENDING','Recebimento prévio suscita revisão, sem inferir vínculo por conta')
from funding_purchases p where p.label='full';
select is((select count(*) from jsonb_array_elements(pg_temp.get_funding(p.obligation_id)#>'{data,loans}') l(value)
  where l.value->>'id'=(select loan_id::text from funding_loans where label='later')),0::bigint,
  'Empréstimo recebido depois da aquisição não é opção') from funding_purchases p where p.label='full';
select is((pg_temp.list_funding('2024-03-01',1)#>>'{data,total}')::integer,5,
  'Antes do fechamento todos os cinco casos precisam revisão explícita');
update funding_purchases p set payload=jsonb_build_object('obligationId',p.obligation_id,'obligationVersion',1,'fundingVersion',0,
  'action','LINK','componentId',p.component_id,'loanId',l.loan_id,'loanVersion',1,'cents',
  case p.label when 'full' then '120000' when 'partial' then '5000' when 'discount' then '2000' else '1000' end,
  'confirmShareDifference',false)
  from funding_loans l where l.label=(case when p.label in('full','other') then 'main' else 'extra' end);
update funding_purchases p set preview=pg_temp.preview_funding(p.payload)->'data' where p.label in('full','partial');
select is(jsonb_build_array(p.preview->'shareDifference',p.preview#>'{after,originStatus}',p.preview#>'{after,fundedCents}',
  p.preview#>'{after,ownCents}',p.preview#>'{after,links,0,purchaseShares}',p.preview#>'{after,links,0,loanShares}'),
  '[false,"LINKED","120000","0",["84000","36000"],["84000","36000"]]'::jsonb,
  'E06: prévia reserva principal integral e congela as duas responsabilidades') from funding_purchases p where p.label='full';
select is(jsonb_build_array(p.preview->'shareDifference',p.preview#>'{after,links,0,purchaseShares}',p.preview#>'{after,links,0,loanShares}'),
  '[true,["3500","1500"],["2500","2500"]]'::jsonb,'Divergência aparece na prévia sem consentimento') from funding_purchases p where p.label='partial';
select is(pg_temp.record_funding(p.payload,p.preview,p.request_key,'Registrar sem aceitar cotas diferentes')->>'code','VALIDATION_ERROR',
  'Writer exige aceite explícito da divergência') from funding_purchases p where p.label='partial';
select is(pg_temp.preview_funding(p.payload||'{"confirmShareDifference":true}')->>'code','VALIDATION_ERROR',
  'Desconto de A impede financiar cota maior que sua responsabilidade líquida')
from funding_purchases p where p.label='discount';
update funding_purchases p set result=pg_temp.record_funding(p.payload,p.preview,p.request_key,'Reservar principal integral sintético') where p.label='full';
select is(p.result->>'version','1','Primeiro vínculo grava versão 1') from funding_purchases p where p.label='full';
select is(pg_temp.record_funding(p.payload,p.preview,p.request_key,'Reservar principal integral sintético'),result,'Replay mantém reserva única')
from funding_purchases p where p.label='full';
select is(pg_temp.record_funding(p.payload||'{"cents":"119999"}',p.preview,p.request_key,'Reservar principal integral sintético')->>'code',
  'IDEMPOTENCY_CONFLICT','Mesma chave e outros centavos não altera reserva anterior') from funding_purchases p where p.label='full';
select is(pg_temp.preview_funding(p.payload)->>'code','VALIDATION_ERROR','Outra compra não reutiliza principal já reservado')
  from funding_purchases p where p.label='other';
update funding_purchases p set payload=p.payload||'{"confirmShareDifference":true}',
  preview=pg_temp.preview_funding(p.payload||'{"confirmShareDifference":true}')->'data' where p.label='partial';
update funding_purchases p set result=pg_temp.record_funding(p.payload,p.preview,p.request_key,'Aceitar e documentar cotas de origens diferentes')
  where p.label='partial';
select is(jsonb_build_array(r.data->'originStatus',r.data->'fundingVersion',r.data->'fundedCents',r.data->'ownCents'),
  '["LINKED",1,"5000","5000"]'::jsonb,'Financiamento parcial conserva a parcela própria') from funding_purchases p
  cross join lateral(select pg_temp.get_funding(p.obligation_id)->'data' data) r where p.label='partial';
select is((pg_temp.list_funding('2024-03-01',1)#>>'{data,total}')::integer,3,'Vínculos explícitos resolvem pendências correspondentes');
select is((select count(*) from public.settlement_postings_read),0::bigint,'Vincular origem não cria nenhum acerto por si só');

with request as (select jsonb_build_object('transactionId',s.transaction_id,'transactionVersion',1,'contributions','["1000","0"]'::jsonb,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',p.obligation_id,'obligationVersion',1,'cents','1000','reportVersion',null))) payload
  from funding_purchases p cross join known_purchase_payment s where p.label='paid')
update known_purchase_payment s set payment_id=(public.record_bank_reconciliation(r.payload,public.preview_bank_reconciliation(r.payload)->'data',
  0,gen_random_uuid(),'Confirmar pagamento sintético anterior à revisão')#>>'{data,id}')::uuid from request r;
select ok(payment_id is not null,'Fixture possui pagamento ativo') from known_purchase_payment;
select is(pg_temp.get_funding(p.obligation_id)#>>'{data,blockedReason}','PAYMENT_HISTORY','Compra paga exige estorno antes de alterar base')
from funding_purchases p where p.label='paid';
select is(pg_temp.preview_funding(p.payload||'{"confirmShareDifference":true}')->>'code','VALIDATION_ERROR',
  'Mesmo payload direto não cria vínculo em compra com pagamento ativo') from funding_purchases p where p.label='paid';
update funding_purchases p set payload=(p.payload-array['componentId','loanId','loanVersion','cents','confirmShareDifference'])||'{"action":"OWN_FUNDS"}'
  where p.label='paid';
update funding_purchases p set preview=pg_temp.preview_funding(p.payload)->'data' where p.label='paid';
select is(pg_temp.record_funding(p.payload,p.preview,p.request_key,'Revisar compra paga com recursos próprios')->>'ok','true',
  'Revisão sem mudança de base confirma compra paga com recursos próprios') from funding_purchases p where p.label='paid';

update funding_purchases p set payload=(p.payload-array['loanId','loanVersion','cents','confirmShareDifference'])
  ||'{"action":"CLEAR","fundingVersion":1}',request_key=gen_random_uuid() where p.label='partial';
update funding_purchases p set preview=pg_temp.preview_funding(p.payload)->'data' where p.label='partial';
select is(pg_temp.record_funding(p.payload,p.preview,p.request_key,'Liberar reserva após corrigir origem')->>'version','2',
  'Retirada explícita gera histórico e libera a reserva') from funding_purchases p where p.label='partial';
select is(pg_temp.get_funding(p.obligation_id)#>>'{data,originStatus}','PENDING','Retirar a única origem volta à revisão pendente')
  from funding_purchases p where p.label='partial';
select is((select count(*) from public.audit_events e where e.action like 'funding.%'),4::bigint,'Cada decisão tem um evento auditado');
select is(public.record_bank_reconciliation_reversal(request,public.preview_bank_reconciliation_reversal(request)->'data',
  1,gen_random_uuid(),'Reverter pagamento para corrigir origem')->>'version','2','Estorno total preserva pagamento velho e permite corrigir origem')
from (select jsonb_build_object('paymentId',s.payment_id,'paymentVersion',1,'postingDate','2024-03-10','allocations',
  jsonb_build_array(jsonb_build_object('obligationId',p.obligation_id,'cents','1000'))) request
  from known_purchase_payment s cross join funding_purchases p where p.label='paid') reversal;
select is(pg_temp.preview_funding(p.payload||jsonb_build_object('action','LINK','fundingVersion',1,'componentId',p.component_id,
  'loanId',l.loan_id,'loanVersion',1,'cents','1000','confirmShareDifference',true))->>'ok',
  'true','Compra com pagamento só histórico volta a aceitar vínculo')
from funding_purchases p cross join funding_loans l where p.label='paid' and l.label='extra';

select is(public.record_debt_agreement(request,public.preview_debt_agreement(request)->'data',1,gen_random_uuid(),
  'Renegociar dívida sem recarregar principal')->>'version','2','Renegociação usa novo calendário sem modificar o recebimento original')
from (select jsonb_build_object('debtId',l.loan_id,'debtVersion',1,'action','RENEGOTIATE','adjustmentDate','2024-04-10',
  'firstDueDate','2024-07-10','installmentCount',1,'chargesCents','1','discountCents','0') request from funding_loans l where l.label='main') q;
select is((select l.value->>'availableCents' from jsonb_array_elements(pg_temp.get_funding(p.obligation_id)#>'{data,loans}') l(value)
  where l.value->>'id'=(select loan_id::text from funding_loans where label='main')),
  '0','Novo acordo não recarrega principal já reservado')
from funding_purchases p where p.label='full';
select is(pg_temp.preview_funding(p.payload||'{"loanVersion":2}')->>'code','VALIDATION_ERROR',
  'Outra compra continua impedida de reutilizar os centavos mesmo na nova geração da dívida')
from funding_purchases p where p.label='other';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from bank_case;
-- [MFA removido na 0054] select is(pg_temp.list_funding('2024-03-01',1)->>'code','MFA_REQUIRED','Fila de pendências requer segundo fator');
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(pg_temp.get_funding(p.obligation_id)->>'code','FORBIDDEN','Outro casal não lê o vínculo') from funding_purchases p where p.label='full';
reset role;
select to_regprocedure('public.preview_purchase_funding(jsonb)') is not null as funding_ready \gset
\if :funding_ready
select throws_ok(format('update private.obligations set due_date=due_date+1 where id=%L',p.obligation_id),
  '22023','Retire a origem financiada antes de alterar esta compra.','Base da compra vinculada não pode mudar por outro caminho')
from funding_purchases p where p.label='full';
insert into public.period_closures(household_id,period,snapshot) select household_id,date '2024-03-01','{}'::jsonb from bank_case;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
select is(pg_temp.preview_funding(p.payload||'{"loanVersion":2}')->>'code','PERIOD_CLOSED','Competência fechada recusa nova fonte')
from funding_purchases p where p.label='other';
reset role;
\endif
select lives_ok('set constraints all immediate','Reservas e provas preservam as chaves e o grafo original');
select * from finish();
rollback;
