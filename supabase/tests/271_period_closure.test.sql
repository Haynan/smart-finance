begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_function('public','read_period_closure',array['date'],'US-10-03 expõe checklist e histórico da competência');
select has_function('public','close_period',array['date','jsonb','text','integer','uuid','text'],'US-10-03 exige aceite e prévia íntegra');
select has_function('public','reopen_period',array['date','integer','uuid','text'],'US-10-03 reabre com justificativa e versão');

create function pg_temp.closure(p_period date) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_period_closure(date)') is not null then
    return public.read_period_closure(p_period);
  end if;
  return null;
end;$$;

create function pg_temp.close_month(p_period date,p_acceptances jsonb,p_stamp text,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.close_period(date,jsonb,text,integer,uuid,text)') is not null then
    return public.close_period(p_period,p_acceptances,p_stamp,p_version,p_key,p_reason);
  end if;
  return null;
end;$$;

create function pg_temp.reopen_month(p_period date,p_version integer,p_key uuid,p_reason text)
returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.reopen_period(date,integer,uuid,text)') is not null then
    return public.reopen_period(p_period,p_version,p_key,p_reason);
  end if;
  return null;
end;$$;

create function pg_temp.acceptances(p_data jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(r->>'kind' order by r->>'kind'),'[]')
  from jsonb_array_elements(p_data->'checks') r where (r->>'required')::boolean;
$$;

create function pg_temp.archived_exceptions(p_period date,p_version integer,p_kind text,p_page integer default 1)
returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.list_period_closure_exceptions(date,integer,text,integer)') is not null then
    return public.list_period_closure_exceptions(p_period,p_version,p_kind,p_page);
  end if;
  return null;
end;$$;

create temp table family as
  select gen_random_uuid() household,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
    'close-a-'||gen_random_uuid()||'@example.test' email_a,'close-b-'||gen_random_uuid()||'@example.test' email_b,
    null::uuid member_a,null::uuid member_b,gen_random_uuid() cash,gen_random_uuid() bank,gen_random_uuid() card,
    gen_random_uuid() card_purchase;
select private.initialize_household(household,'Fechamento sintético isolado',email_a,email_b) from family;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from family
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from family;
update family f set member_a=(select id from public.household_members where user_id=f.auth_a),
  member_b=(select id from public.household_members where user_id=f.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household from family)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select cash,household,'Caixa sintético do fechamento','CASH','JOINT',null from family
  union all select bank,household,'Banco sintético do fechamento','BANK','INDIVIDUAL',member_a from family
  union all select card,household,'Cartão sintético do fechamento','CREDIT_CARD','INDIVIDUAL',member_a from family;
insert into private.bank_transactions(household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,confirmed_by,confirmed_at,original_cents,original_currency)
  select household,bank,'MANUAL','2041-03-18','2041-03-18','Movimento sintético pendente de categoria',
    1234,'OUT','UNCLASSIFIED','POSTED',member_a,member_a,now(),-1234,'BRL' from family;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select card_purchase,household,card,'PLUGGY','2041-06-03','2041-06-03','Compra de cartão sintética sem pagamento',
    10000,'OUT','UNCLASSIFIED','POSTED',member_a,10000,'BRL' from family;

create temp table fixture(label text primary key,period date,paid boolean,obligation uuid,transaction_id uuid,payload jsonb,receipt jsonb);
insert into fixture(label,period,paid) values('quitada','2041-03-01',true),('pendente','2041-03-01',false),('abril','2041-04-01',false);
create temp table reviews(period date primary key,proposal jsonb,receipt jsonb,summary jsonb,lines jsonb,
  first_snapshot jsonb,first_stamp text,request_key uuid default gen_random_uuid());
insert into reviews(period) values('2041-03-01'),('2041-04-01');
grant select,update on family,fixture,reviews to authenticated;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from family;
set local role authenticated;
select is(public.set_income_period(member_a,'2041-02-01','70000',0,gen_random_uuid(),'Confirmar renda sintética anterior',true)->>'ok','true',
  'Fixture confirma renda de A em fevereiro') from family;
select is(public.set_income_period(member_b,'2041-02-01','30000',0,gen_random_uuid(),'Confirmar renda sintética anterior',true)->>'ok','true',
  'Fixture confirma renda de B em fevereiro') from family;
update fixture f set payload=jsonb_build_object('description','Compra sintética '||f.label,'period',f.period,
  'dueDate',f.period+14,'total','10000','components',jsonb_build_array(jsonb_build_object('kind','BASE','description','Compra',
    'cents','10000','policy',jsonb_build_object('mode','HALF'))));
update fixture f set obligation=(public.create_commitment(f.payload,public.preview_commitment(f.payload)->'data',0,
  gen_random_uuid(),'Aprovar compra sintética')#>>'{data,id}')::uuid;
select is((select count(obligation) from fixture),3::bigint,'Fixture tem compras canônicas para dois meses');
update fixture f set transaction_id=(public.record_manual_entry(jsonb_build_object('accountId',b.cash,'date',f.period+14,
  'direction','OUT','cents','10000','description','Saída sintética do fechamento','economicType','EXPENSE',
  'categoryId',null,'operatorId',null,'payerId',b.member_a,'obligationId',f.obligation),0,
  gen_random_uuid(),'Registrar pagamento sintético')#>>'{data,id}')::uuid from family b where f.paid;
update fixture f set payload=jsonb_build_object('transactionId',f.transaction_id,'date',f.period+14,'confirmed',true,
  'contributions',jsonb_build_array('10000','0')) where f.paid;
update fixture f set receipt=public.record_payment(payload,public.preview_payment(payload)->'data',0,
  gen_random_uuid(),'Confirmar saída sintética em espécie') where f.paid;
select is((select receipt->>'ok' from fixture where paid),'true','Fixture confirma a saída em espécie');
select is(public.read_monthly_settlement('2041-03-01')#>'{data,confirmed,endingCredit}','["5000","-5000"]'::jsonb,
  'Fixture parte de um crédito canônico de R$50');

update reviews r set proposal=pg_temp.closure(r.period)->'data';
select is(jsonb_build_array(r.proposal->'status',r.proposal->'version',r.proposal->'accepted',r.proposal->'snapshot'),
  '["OPEN",0,[],null]'::jsonb,'Mês aberto sem histórico ainda não tem aceites') from reviews r where r.period='2041-03-01';
select matches(r.proposal->>'stamp','^[0-9a-f]{64}$','Prévia gera fingerprint estável') from reviews r where r.period='2041-03-01';
select is(pg_temp.acceptances(r.proposal),'["INCOME","OPEN_OBLIGATIONS","UNCLASSIFIED"]'::jsonb,
  'CT-48 e FIN-58: renda projetada, conta não paga e saída sem categoria exigem aceites distintos')
from reviews r where r.period='2041-03-01';
select is((select c->>'cents' from jsonb_array_elements(r.proposal->'checks') c where c->>'kind'='OPEN_OBLIGATIONS'),
  '10000','Checklist conserva quantia em aberto sem presumir pagamento') from reviews r where r.period='2041-03-01';
select is(pg_temp.close_month(r.period,'[]',r.proposal->>'stamp',0,gen_random_uuid(),'Tentar sem aceitar as exceções')->>'code',
  'VALIDATION_ERROR','Não é possível omitir todos os aceites') from reviews r where r.period='2041-03-01';
select is(pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal)||'["INTEGRITY"]',r.proposal->>'stamp',0,gen_random_uuid(),
  'Tentar aceitar código não exigido')->>'code','VALIDATION_ERROR','Aceites não incluem códigos extras')
from reviews r where r.period='2041-03-01';
select is(public.set_income_period(member_a,'2041-02-01','80000',1,gen_random_uuid(),'Alterar base da projeção antes da confirmação',true)->>'ok',
  'true','Fixture altera origem da projeção depois da prévia') from family;
select is(pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal),r.proposal->>'stamp',0,gen_random_uuid(),
  'Tentar confirmar prévia desatualizada')->>'code','VERSION_CONFLICT','Mudança da renda projetada invalida o fingerprint')
from reviews r where r.period='2041-03-01';
update reviews r set proposal=pg_temp.closure(r.period)->'data',summary=public.read_monthly_settlement(r.period)->'data',
  lines=public.list_monthly_settlement_lines(r.period,'FORECAST',1)->'data';

update reviews r set receipt=pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal),r.proposal->>'stamp',0,r.request_key,
  'Conferir as exceções antes de fechar') where r.period='2041-03-01';
select is(r.receipt->>'version','1','Primeiro fechamento grava versão 1') from reviews r where r.period='2041-03-01';
select is(pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal),r.proposal->>'stamp',0,r.request_key,
  'Conferir as exceções antes de fechar'),r.receipt,'Replay devolve recibo original') from reviews r where r.period='2041-03-01';
select is(pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal),r.proposal->>'stamp',0,r.request_key,
  'Alterar motivo do comando gravado')->>'code','IDEMPOTENCY_CONFLICT','Mesma chave com outra decisão não reabre a competência')
from reviews r where r.period='2041-03-01';
select is(pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal),r.proposal->>'stamp',0,gen_random_uuid(),
  'Usar versão anterior ao fechar')->>'code','VERSION_CONFLICT','Outra confirmação com a versão inicial conflita')
from reviews r where r.period='2041-03-01';
update reviews r set first_snapshot=pg_temp.closure(r.period)#>'{data,snapshot}',first_stamp=r.proposal->>'stamp' where r.period='2041-03-01';
select is(jsonb_build_array(c.d->'status',c.d->'accepted',c.d#>'{snapshot,incomeBasis,status}',
  c.d#>'{snapshot,incomeBasis,weights}',c.d#>'{snapshot,settlement,confirmed,endingCredit}'),
  '["CLOSED",["INCOME","OPEN_OBLIGATIONS","UNCLASSIFIED"],"projection",["80000","30000"],["5000","-5000"]]'::jsonb,
  'Snapshot congela projeção rotulada e exceções sem criar baixa') from (select pg_temp.closure('2041-03-01')->'data' d) c;
select is(public.set_income_period(member_a,'2041-03-01','90000',0,gen_random_uuid(),'Rever renda de um mês fechado',true)->>'code',
  'PERIOD_CLOSED','CT-08: proíbe editar renda do mês fechado') from family;
select is(public.set_income_period(member_a,'2041-02-01','90000',2,gen_random_uuid(),'Alterar mês anterior ainda aberto',true)->>'ok',
  'true','Pode alterar base anterior em outro mês aberto') from family;
select is(public.set_income_period(member_a,'2041-05-01','800000',0,gen_random_uuid(),'Confirmar renda futura',true)->>'ok',
  'true','CT-08: renda futura continua editável') from family;

update reviews r set proposal=pg_temp.closure(r.period)->'data' where r.period='2041-04-01';
update reviews r set receipt=pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal),r.proposal->>'stamp',0,r.request_key,
  'Revisar a segunda competência')
where r.period='2041-04-01';
select is(r.receipt->>'version','1','Outra competência fecha com histórico independente') from reviews r where r.period='2041-04-01';
select is(pg_temp.closure('2041-04-01')#>>'{data,status}','CLOSED','Abril mantém seu próprio marcador');
select is(pg_temp.closure(r.period)#>'{data,snapshot}',r.first_snapshot,'Mudança de renda fora da competência mantém o snapshot')
from reviews r where r.period='2041-03-01';
select is(public.read_income_basis('2041-03-01',false)->'weights','["80000","30000"]'::jsonb,
  'Rendas lê a base congelada de março mesmo sem pedir projeção');
select is(public.read_monthly_settlement(r.period)->'data',r.summary,'Leitura mensal do Acerto devolve totais congelados')
from reviews r where r.period='2041-03-01';
select is(public.list_monthly_settlement_lines(r.period,'FORECAST',1)->'data',r.lines,'Contas em aberto permanecem nas bases')
from reviews r where r.period='2041-03-01';

select is(pg_temp.reopen_month('2041-03-01',1,gen_random_uuid(),'  ')->>'code','VALIDATION_ERROR','Reabertura exige justificativa');
select is(pg_temp.reopen_month('2041-03-01',0,gen_random_uuid(),'Reabertura com versão obsoleta')->>'code','VERSION_CONFLICT',
  'Reabertura rejeita versão obsoleta');
update reviews r set request_key=gen_random_uuid() where r.period='2041-03-01';
update reviews r set receipt=pg_temp.reopen_month(r.period,1,r.request_key,'Reabrir para revisar renda que chegou')
where r.period='2041-03-01';
select is(r.receipt->>'version','2','Reabertura grava versão 2') from reviews r where r.period='2041-03-01';
select is(pg_temp.reopen_month(r.period,1,r.request_key,'Reabrir para revisar renda que chegou'),r.receipt,
  'Replay da reabertura é estável') from reviews r where r.period='2041-03-01';
select is(jsonb_build_array(c.d->'status',c.d->'accepted',c.d->'snapshot'),jsonb_build_array('REOPENED','[]'::jsonb,r.first_snapshot),
  'Reabertura mantém snapshot anterior e exige novos aceites')
from reviews r cross join lateral (select pg_temp.closure(r.period)->'data' d) c where r.period='2041-03-01';
select is(public.set_income_period(member_a,'2041-03-01','90000',0,gen_random_uuid(),'Confirmar renda no mês reaberto',true)->>'ok','true',
  'Reabertura libera a correção de renda') from family;
select is(public.set_income_period(member_b,'2041-03-01','60000',0,gen_random_uuid(),'Confirmar segunda renda no mês reaberto',true)->>'ok','true',
  'Correção registra a segunda renda confirmada') from family;
update fixture f set transaction_id=(public.record_manual_entry(jsonb_build_object('accountId',b.cash,'date',f.period+17,
  'direction','OUT','cents','10000','description','Saída sintética após reabertura','economicType','EXPENSE',
  'categoryId',null,'operatorId',null,'payerId',b.member_a,'obligationId',f.obligation),0,
  gen_random_uuid(),'Documentar pagamento após reabertura')#>>'{data,id}')::uuid from family b where f.label='pendente';
update fixture f set payload=jsonb_build_object('transactionId',f.transaction_id,'date',f.period+17,'confirmed',true,
  'contributions',jsonb_build_array('10000','0')) where f.label='pendente';
update fixture f set receipt=public.record_payment(payload,public.preview_payment(payload)->'data',0,
  gen_random_uuid(),'Confirmar obrigação antes pendente') where f.label='pendente';
select is((select receipt->>'ok' from fixture where label='pendente'),'true','Reabertura permite resolver obrigação antes aceita');
update reviews r set proposal=pg_temp.closure(r.period)->'data' where r.period='2041-03-01';
select is(pg_temp.acceptances(r.proposal),'["UNCLASSIFIED"]'::jsonb,'Novo checklist incorpora renda confirmada e obrigação resolvida')
from reviews r where r.period='2041-03-01';
select is(pg_temp.close_month(r.period,pg_temp.acceptances(r.proposal),r.proposal->>'stamp',2,gen_random_uuid(),
  'Fechar novamente após revisar renda')->>'version','3','Fechar novamente preserva identidade e cria outra versão')
from reviews r where r.period='2041-03-01';
select is((select jsonb_agg(jsonb_build_array(h->'version',h->'action') order by (h->>'version')::integer)
  from jsonb_array_elements(pg_temp.closure('2041-03-01')#>'{data,history}') h),
  '[[1,"CLOSE"],[2,"REOPEN"],[3,"CLOSE"]]'::jsonb,'Histórico retém as três transições na mesma competência');
select is((select count(*) from public.audit_events e where e.action in('period.close','period.reopen')
  and e.entity_id=(pg_temp.closure('2041-03-01')#>>'{data,id}')::uuid),3::bigint,'Histórico referencia auditoria de cada transição');
select is(pg_temp.archived_exceptions('2041-03-01',1,'OPEN_OBLIGATIONS')->'data',
  jsonb_build_object('page',1,'pageSize',20,'total',1,'rows',jsonb_build_array(jsonb_build_object('id',f.obligation,
    'version',1,'target','OBLIGATION','cents','10000','dueDate','2041-03-15'))),
  'Versão 1 retém obrigação aceita mesmo após resolver e refechar') from fixture f where f.label='pendente';
select is(pg_temp.archived_exceptions('2041-03-01',1,'OPEN_OBLIGATIONS',2)->'data',
  '{"page":2,"pageSize":20,"total":1,"rows":[]}'::jsonb,'Exceções preservam total na página posterior');
select is(pg_temp.archived_exceptions('2041-03-01',3,'OPEN_OBLIGATIONS')->>'code','VALIDATION_ERROR',
  'Versão 3 não oferece grupo que deixou de ser exceção');
select is(pg_temp.closure('2041-04-01')#>>'{data,version}','1','Reabrir outro mês mantém abril congelado');

create temp table bill_review as select b.card_purchase,null::uuid bill,
  jsonb_build_object('id',null,'accountId',b.card,'importedBillId',null,'closingDate',null,'dueDate','2041-06-12',
    'totalCents','12500','addItems','[]'::jsonb,'removeItemIds','[]'::jsonb) payload
  from family b;
update bill_review b set bill=(public.save_card_bill(b.payload,public.preview_card_bill(b.payload)->'data',0,
  gen_random_uuid(),'Registrar saldo conhecido da fatura sem compra associada')#>>'{data,id}')::uuid;
select ok(b.bill is not null,'Fixture cria fatura com vencimento conhecido e sem alvo') from bill_review b;
select is((select jsonb_build_array(c->'count',c->'cents') from jsonb_array_elements(pg_temp.closure('2041-06-01')#>'{data,checks}') c
  where c->>'kind'='OPEN_OBLIGATIONS'),'[1,"12500"]'::jsonb,'Fatura sem compra vinculada conta como caixa em aberto');
update bill_review b set payload=jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,
  'records',jsonb_build_array(jsonb_build_object('id',b.card_purchase,'version',1,'obligationId',null,'obligationVersion',null,
    'purchase',jsonb_build_object('description','Compra sintética coberta pela fatura','period','2041-06-01','dueDate','2041-06-12',
      'total','10000','components',jsonb_build_array(jsonb_build_object('description','Compra','kind','BASE','cents','10000',
        'policy','{"mode":"HALF"}'::jsonb))))));
select is(public.classify_transactions(b.payload,public.preview_transaction_classification(b.payload)->'data',0,
  gen_random_uuid(),'Aprovar a compra do cartão')->>'ok','true','Fixture cria obrigação coberta pela fatura') from bill_review b;
update bill_review b set payload=jsonb_build_object('id',b.bill,'accountId',f.card,'importedBillId',null,'closingDate',null,
  'dueDate','2041-06-12','totalCents','10000','addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION',
    'transactionId',b.card_purchase,'transactionVersion',2)),'removeItemIds','[]'::jsonb) from family f;
select is(public.save_card_bill(b.payload,public.preview_card_bill(b.payload)->'data',1,gen_random_uuid(),
  'Vincular a compra ao saldo da fatura')->>'version','2','Fixture registra cobertura integral') from bill_review b;
select is((select jsonb_build_array(c->'count',c->'cents') from jsonb_array_elements(pg_temp.closure('2041-06-01')#>'{data,checks}') c
  where c->>'kind'='OPEN_OBLIGATIONS'),'[1,"10000"]'::jsonb,'Cobertura integral não conta o mesmo valor duas vezes');

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from family;
-- [MFA removido na 0054] select is(pg_temp.closure('2041-03-01')->>'code','MFA_REQUIRED','AAL1 não lê snapshot de fechamento');
-- [MFA removido na 0054] select is(pg_temp.reopen_month('2041-03-01',3,gen_random_uuid(),'Tentar reabrir sem segundo fator')->>'code','MFA_REQUIRED',
-- [MFA removido na 0054]   'AAL1 não reabre competência');
-- [MFA removido na 0054] select is(pg_temp.archived_exceptions('2041-03-01',1,'OPEN_OBLIGATIONS')->>'code','MFA_REQUIRED','AAL1 não consulta exceções históricas');
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(pg_temp.closure('2041-03-01')#>>'{data,status}','OPEN','Outra família vê somente seu próprio mês aberto');
select is(pg_temp.archived_exceptions('2041-03-01',1,'OPEN_OBLIGATIONS')->>'code','FORBIDDEN','Outra família não enumera exceções congeladas');
select is((select count(*) from public.period_closures where household_id=(select household from family)),0::bigint,
  'Marcador direto conserva isolamento entre famílias');

reset role;
select lives_ok('set constraints all immediate','Fixture de fechamento conserva o grafo financeiro');
select * from finish();
rollback;
