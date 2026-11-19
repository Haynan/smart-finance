begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();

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
create temp table bank_case as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'bank-a-'||gen_random_uuid()||'@example.test' email_a,'bank-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref,
  (now() at time zone 'America/Fortaleza')::date today,
  date_trunc('month',now() at time zone 'America/Fortaleza')::date period;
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

create temp table reverse_targets(label text primary key,cents text,report boolean,commitment_id uuid,occurrence_id uuid,obligation_id uuid);
create temp table reverse_movement(id uuid default gen_random_uuid(),amount bigint,contributions jsonb,
  payload jsonb,preview jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into reverse_targets(label,cents,report) values('única','40000',false);
insert into reverse_movement(amount,contributions) values(40000,'["40000","0"]');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select m.id,c.household_id,c.bank,'PLUGGY',c.today::text,c.today,
    'Saída bancária sintética da reversão',m.amount,'OUT','UNCLASSIFIED','POSTED',c.actor_a,-m.amount,'BRL'
    from reverse_movement m cross join bank_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,m.id::text,m.id,'{}' from reverse_movement m cross join bank_case c;
grant select,update on bank_case,reverse_targets,reverse_movement to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update reverse_targets t set commitment_id=(public.create_recurrence(jsonb_build_object(
  'description','Parcela sintética para reversão '||t.label,'kind','FIXED','categoryId',c.category,'accountId',c.bank,
  'operationalPayerId',c.actor_a,'firstPeriod',c.period,'firstDueDate',c.today,'intervalMonths',1,'occurrenceCount',1,
  'regularCents',t.cents,'responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid from bank_case c;
update reverse_targets t set (occurrence_id,obligation_id)=(select r.id,r.obligation_id from public.recurrence_occurrences_read r
  where r.recurrence_id=t.commitment_id);
select is(public.report_occurrence_payment(t.occurrence_id,c.today,t.cents,1,gen_random_uuid(),'Informe sintético vinculado à origem')->>'ok',
  'true','Fixture inclui informe verdadeiro e versionado') from reverse_targets t cross join bank_case c where t.report;
update reverse_movement m set payload=jsonb_build_object('transactionId',id,'transactionVersion',1,'contributions',contributions,
  'allocations',(select jsonb_agg(jsonb_build_object('obligationId',t.obligation_id,'obligationVersion',1,'cents',t.cents,
    'reportVersion',case when t.report then 1 end) order by t.label) from reverse_targets t));
update reverse_movement m set receipt=public.record_bank_reconciliation(payload,public.preview_bank_reconciliation(payload)->'data',
  0,gen_random_uuid(),'Registrar conciliação antes da reversão');
select is(receipt->>'ok','true','Fixture usa pagamento bancário confirmado e versionado') from reverse_movement;
create temp table reversal_closure as select m.id as movement_id,(m.receipt#>>'{data,id}')::uuid payment_id,c.household_id,c.today,c.period,
  (c.period+interval '1 month 14 days')::date adjustment_day,c.actor_a,t.obligation_id,
  null::jsonb snapshot,null::jsonb forecast,null::jsonb summary,null::jsonb checks,null::text first_stamp,
  null::jsonb payload,null::jsonb preview,null::jsonb receipt from reverse_movement m cross join bank_case c cross join reverse_targets t;
reset role;
grant select,update on reversal_closure to authenticated;
set constraints all immediate;
-- Simulate a corrupt restored pair that still sums to zero, confined to this rollback.
set local session_replication_role=replica;
update private.settlement_postings s set cents=s.cents+case when s.member_id=c.actor_a then 1 else -1 end
from reversal_closure c where s.payment_id=c.payment_id;
set local session_replication_role=origin;
set local role authenticated;
select ok(coalesce((x.check->>'count')::int,0)>0 and x.check->>'required'='false',
  'FIN-58: par equilibrado com centavo errado bloqueia e não pode receber aceite')
from reversal_closure c left join lateral (select j check from jsonb_array_elements(pg_temp.closure(c.period)#>'{data,checks}') j
  where j->>'kind'='INTEGRITY') x on true;
select is(pg_temp.close_month(c.period,pg_temp.acceptances(q.d),q.d->>'stamp',0,gen_random_uuid(),
  'Tentar fechamento com centavos incorretos')->>'code','VALIDATION_ERROR','Mesmo todos os aceites não sobrepõem integridade')
from reversal_closure c cross join lateral(select pg_temp.closure(c.period)->'data' d) q;
select is((select count(*) from public.period_closures m where m.household_id=c.household_id and m.period=c.period),
  0::bigint,'Rejeição do fechamento não grava marcador') from reversal_closure c;
reset role;
set local session_replication_role=replica;
update private.settlement_postings s set cents=s.cents-case when s.member_id=c.actor_a then 1 else -1 end
from reversal_closure c where s.payment_id=c.payment_id;
set local session_replication_role=origin;
set constraints all deferred;
update private.external_transaction_refs r set pending_revision='{"cents":"39000"}'::jsonb
  from reversal_closure c where r.household_id=c.household_id and r.transaction_id=c.movement_id;
set local role authenticated;
update reversal_closure c set first_stamp=pg_temp.closure(c.period)#>>'{data,stamp}';
reset role;
update private.external_transaction_refs r set pending_revision='{"cents":"38500"}'::jsonb
  from reversal_closure c where r.household_id=c.household_id and r.transaction_id=c.movement_id;
set local role authenticated;
select isnt(pg_temp.closure(c.period)#>>'{data,stamp}',c.first_stamp,'Revisão sobre a mesma origem muda fingerprint sem mudar contagem')
from reversal_closure c;
reset role;
update private.external_transaction_refs r set pending_revision=null
  from reversal_closure c where r.household_id=c.household_id and r.transaction_id=c.movement_id;
set local role authenticated;
update reversal_closure c set checks=pg_temp.closure(c.period)->'data',
  summary=public.read_monthly_settlement(c.period)->'data',
  forecast=public.list_monthly_settlement_lines(c.period,'FORECAST',1)->'data';
select is(pg_temp.close_month(c.period,pg_temp.acceptances(c.checks),c.checks->>'stamp',0,gen_random_uuid(),
  'Conferir bases e fechar antes da revisão do provedor')->>'version','1','Base monetária íntegra fecha normalmente')
from reversal_closure c;
update reversal_closure c set snapshot=pg_temp.closure(c.period)#>'{data,snapshot}';

reset role;
update private.external_transaction_refs r set pending_revision='{"cents":"38500"}'::jsonb
  from reversal_closure c where r.household_id=c.household_id and r.transaction_id=c.movement_id;
set local role authenticated;
select is(jsonb_build_array(q.result#>'{data,sourceNeedsReview}',q.result#>'{data,sourcePeriodClosed}',q.result#>'{data,paidOn}'),
  jsonb_build_array(true,true,c.today),'CT-56: mudança do provedor fica em revisão e preserva prova original')
  from reversal_closure c cross join lateral(select public.read_bank_reconciliation_reversal(c.payment_id) result) q;
update reversal_closure c set payload=jsonb_build_object('paymentId',payment_id,'paymentVersion',1,'postingDate',today,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',obligation_id,'cents','40000')));
select is(public.preview_bank_reconciliation_reversal(payload)->>'code','PERIOD_CLOSED',
  'CT-36: lançamento corretivo não usa a competência fechada') from reversal_closure;
update reversal_closure c set payload=jsonb_set(payload,'{postingDate}',to_jsonb(adjustment_day));
update reversal_closure c set preview=public.preview_bank_reconciliation_reversal(payload)->'data';
update reversal_closure c set receipt=public.record_bank_reconciliation_reversal(payload,preview,1,gen_random_uuid(),
  'Compensar no mês aberto preservando o extrato aprovado');
select is(c.receipt->>'version','2','CT-36: compensação ocorre em competência aberta sem reabrir a original') from reversal_closure c;
select is(public.read_monthly_settlement(c.adjustment_day-extract(day from c.adjustment_day)::int+1)#>'{data,confirmed,periodCredit}',
  '["-20000","20000"]'::jsonb,'Crédito corretivo aparece apenas no novo mês') from reversal_closure c;
select is(public.read_monthly_settlement(c.period)->'data',c.summary,'CT-56: totais congelados não seguem revisão tardia da fonte')
from reversal_closure c;
select is(public.list_monthly_settlement_lines(c.period,'FORECAST',1)->'data',c.forecast,
  'Estorno posterior não injeta obrigação reaberta na previsão histórica') from reversal_closure c;
select is(pg_temp.closure(c.period)#>'{data,snapshot}',c.snapshot,'Compensação preserva snapshot versionado de fechamento')
from reversal_closure c;
select is((select count(*) from public.settlement_postings_read p where p.payment_id=c.payment_id),
  4::bigint,'Pagamento mantém seus dois postings originais e dois estornos aditivos') from reversal_closure c;
reset role;
select lives_ok('set constraints all immediate','Grafo válido após compensação de fechamento');
select * from finish();
rollback;
