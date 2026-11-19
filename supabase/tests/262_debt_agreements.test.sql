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

create temp table debt_terms(label text primary key,debt_id uuid,initial jsonb,payload jsonb,preview jsonb,receipt jsonb,k uuid default gen_random_uuid());
insert into debt_terms(label,initial)
select v.label,jsonb_build_object('description','Acordo sintético '||v.label,'creditor',jsonb_build_object('kind','NEW','name','Titular sintético '||v.label),
  'categoryId',b.category,'acquiredOn',v.first_date-10,'acquisitionCents',v.cents,'chargesCents','0',
  'responsibility','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'::jsonb,
  'acquisition',jsonb_build_object('firstDueDate',v.first_date,'installmentCount',v.count),
  'repayment',jsonb_build_object('firstDueDate',v.first_date,'installmentCount',v.count))
from bank_case b cross join(values('two_paid',date '2024-01-10','240000',6),('part_paid',date '2025-01-10','40000',1))
  v(label,first_date,cents,count);
create temp table debt_payments(label text primary key,debt text,sequence integer,id uuid default gen_random_uuid(),amount bigint,
  day date,payment_id uuid,obligation_id uuid,reverse_request jsonb,reverse_preview jsonb);
insert into debt_payments(label,debt,sequence,amount,day) values
  ('first','two_paid',1,40000,'2024-01-10'),('second','two_paid',2,40000,'2024-02-10'),('partial','part_paid',1,25000,'2025-01-10');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select m.id,c.household_id,c.bank,'PLUGGY',m.day::text,m.day,'Origem sintética de renegociação '||m.label,m.amount,'OUT',
    'LOAN_REPAYMENT','POSTED',c.actor_a,-m.amount,'BRL' from debt_payments m cross join bank_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,m.id::text,m.id,'{}'::jsonb from debt_payments m cross join bank_case c;
grant select,update on bank_case,debt_terms,debt_payments to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update debt_terms d set debt_id=(public.create_third_party_card(d.initial,public.preview_third_party_card(d.initial)->'data',
  0,gen_random_uuid(),'Criar acordo sintético original')#>>'{data,id}')::uuid;
update debt_payments m set obligation_id=i.obligation_id
  from debt_terms d join public.third_party_card_installments_read i on i.card_id=d.debt_id and i.plan_kind='REPAYMENT'
  where m.debt=d.label and m.sequence=i.sequence;
with payments as (select m.id,jsonb_build_object('transactionId',m.id,'transactionVersion',1,'contributions',jsonb_build_array(m.amount::text,'0'),
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',m.obligation_id,'obligationVersion',1,'cents',m.amount::text,'reportVersion',null))) payload
  from debt_payments m)
update debt_payments m set payment_id=(public.record_bank_reconciliation(s.payload,public.preview_bank_reconciliation(s.payload)->'data',
  0,gen_random_uuid(),'Confirmar pagamento original antes do ajuste')#>>'{data,id}')::uuid from payments s where s.id=m.id;
select is((select count(*) from debt_payments where payment_id is not null),3::bigint,'Fixture comprova pagamentos reais antes da renegociação');

update debt_terms d set payload=jsonb_build_object('debtId',d.debt_id,'debtVersion',1,'action','RENEGOTIATE',
  'adjustmentDate',case when d.label='two_paid' then '2024-07-08' else '2025-02-02' end,
  'firstDueDate',case when d.label='two_paid' then '2024-08-31' else '2025-03-04' end,
  'installmentCount',case when d.label='two_paid' then 2 else 1 end,
  'chargesCents',case when d.label='two_paid' then '1000' else '0' end,
  'discountCents',case when d.label='two_paid' then '100' else '0' end);

create function pg_temp.debt_read(id uuid) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_debt_agreement(uuid)') is null then return null;end if;
  return public.read_debt_agreement(id);
end;$$;
create function pg_temp.debt_preview(payload jsonb) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.preview_debt_agreement(jsonb)') is null then return null;end if;
  return public.preview_debt_agreement(payload);
end;$$;
create function pg_temp.debt_record(payload jsonb,preview jsonb,version integer,k uuid,reason text) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.record_debt_agreement(jsonb,jsonb,integer,uuid,text)') is null then return null;end if;
  return public.record_debt_agreement(payload,preview,version,k,reason);
end;$$;
select is(jsonb_build_array(r.data->'version',r.data->'kind',r.data->'paidCents',r.data->'openCents'),
  '[1,"THIRD_PARTY_CARD","80000","160000"]'::jsonb,'CT-33: acordo original inclui apenas 1600 em aberto')
from debt_terms d cross join lateral(select pg_temp.debt_read(d.debt_id)->'data' data) r where d.label='two_paid';
update debt_terms d set preview=pg_temp.debt_preview(d.payload)->'data';
select is(jsonb_build_array(d.preview->'paidCents',d.preview->'previousOpenCents',d.preview->'previousShares',d.preview->'nextOpenCents',
  jsonb_array_length(d.preview->'replaced'),d.preview#>'{installments,0,components,0,kind}',d.preview#>'{installments,1,dueDate}'),
  '["80000","160000",["112000","48000"],"160900",4,"TRANSFERRED_BALANCE","2024-09-30"]'::jsonb,
  'CT-33: prévia substitui somente quatro parcelas abertas e discrimina acréscimo, perdão e saldo')
from debt_terms d where d.label='two_paid';
select is(pg_temp.debt_record(d.payload,d.preview||'{"nextOpenCents":"1"}',1,gen_random_uuid(),'Ajustar versão sintética com prévia diferente')->>'code',
  'VERSION_CONFLICT','Prévia diferente deve ser checada') from debt_terms d where d.label='two_paid';
update debt_terms d set receipt=pg_temp.debt_record(d.payload,d.preview,1,d.k,'Aprovar novo acordo sintético');
select is((select count(*) from debt_terms where receipt->>'version'='2'),2::bigint,'Renegociação gera versão 2 de ambos acordos');
select is(pg_temp.debt_record(d.payload,d.preview,1,d.k,'Aprovar novo acordo sintético'),d.receipt,
  'CT-54: replay idêntico retorna o mesmo resultado') from debt_terms d where d.label='two_paid';
select is(pg_temp.debt_record(d.payload||'{"chargesCents":"2000"}',d.preview,1,d.k,'Aprovar novo acordo sintético')->>'code',
  'IDEMPOTENCY_CONFLICT','CT-54: chave usada com outros termos não altera a dívida') from debt_terms d where d.label='two_paid';
select is((select count(*) from public.payments_read p join debt_payments m on m.payment_id=p.id where p.status='CONFIRMED' and p.version=1),
  3::bigint,'Parcelas pagas e gerações originais permanecem confirmadas');
select is(jsonb_build_array(l.open_cents,l.remaining_installments,l.next_due_date,l.repayment_last_due_date),
  '["160900",2,"2024-08-31","2024-09-30"]'::jsonb,'Dívida executável exibe somente o calendário atualizado')
from debt_terms d join public.third_party_cards_read l on l.id=d.debt_id where d.label='two_paid';
select is((select jsonb_agg(jsonb_build_array(i.sequence,i.agreement_version,i.adjusted_cents,i.paid_cents,i.open_cents) order by i.sequence)
  from public.third_party_card_installments_read i where i.card_id=d.debt_id and i.plan_kind='REPAYMENT'
    and i.sequence in(1,3,7,8)),
  '[[1,1,"40000","40000","0"],[3,1,"0","0","0"],[7,2,"80450","0","80450"],[8,2,"80450","0","80450"]]'::jsonb,
  'Histórico distingue nominal, devido efetivo e a versão que gerou cada parcela')
from debt_terms d where d.label='two_paid';
select is((select jsonb_agg(jsonb_build_array(q.kind,q.total) order by q.kind) from (
  select e.value->>'kind' kind,sum((e.value->>'signedCents')::numeric) total
  from jsonb_array_elements(d.preview->'installments') i(value)
  cross join lateral jsonb_array_elements(i.value->'components') e(value) group by 1) q),
  '[["CHARGE",1000],["FORGIVENESS",-100],["TRANSFERRED_BALANCE",160000]]'::jsonb,
  'Composição do novo acordo conserva exatamente os três valores aprovados')
from debt_terms d where d.label='two_paid';
select is((select count(*) from public.third_party_card_installments_read i where i.card_id=d.debt_id and i.plan_kind='ACQUISITION'),
  6::bigint,'Aquisição permanece inteira e conserva calendário próprio') from debt_terms d where d.label='two_paid';
select is(jsonb_build_array(l.data#>'{cash,knownDueCents}',l.data#>'{categories,rows,0,knownCents}'),
  '["0","40000"]'::jsonb,'Meses substituídos deixam caixa previsto e mantêm consumo da aquisição')
from (select public.read_monthly_plan('2024-03-01')->'data' data) l;
select is(public.read_payment_candidates(m.obligation_id)->>'code','FORBIDDEN','Parcela antiga substituída não aceita pagamento extra')
from debt_payments m where m.label='partial';
select is((select count(*) from public.audit_events e where e.action='debt.renegotiate' and e.entity_id=d.debt_id
  and e.changes->'after'=d.preview),1::bigint,'Histórico explica a transição com prévia imutável') from debt_terms d where d.label='two_paid';
update debt_payments m set reverse_request=jsonb_build_object('paymentId',m.payment_id,'paymentVersion',1,'postingDate','2025-02-03',
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',m.obligation_id,'cents','10000'))) where m.label='partial';
update debt_payments m set reverse_preview=public.preview_bank_reconciliation_reversal(m.reverse_request)->'data' where m.label='partial';
select is(m.reverse_preview#>>'{allocations,0,remainingCents}','10000',
  'Estorno reabre apenas os 100 revertidos, sem recriar 150 já transferidos') from debt_payments m where m.label='partial';
select is(public.record_bank_reconciliation_reversal(m.reverse_request,m.reverse_preview,1,gen_random_uuid(),
  'Reverter parte do pagamento original sintético')->>'version','3','Estorno de geração anterior usa histórico original')
from debt_payments m where m.label='partial';
select is(jsonb_build_array(l.open_cents,l.remaining_installments),'["25000",2]'::jsonb,
  'Dívida volta a 250: 150 renegociados mais somente 100 revertidos')
from debt_terms d join public.third_party_cards_read l on l.id=d.debt_id where d.label='part_paid';
select is(public.read_payment_candidates(m.obligation_id)#>>'{data,obligation,openCents}','10000',
  'Fila reabre só o valor líquido do estorno antigo') from debt_payments m where m.label='partial';
reset role;
select is(jsonb_build_array(v.snapshot#>'{allocations,0,openBeforeCents}',v.snapshot#>'{allocations,0,openAfterCents}'),
  '["25000","10000"]'::jsonb,'Snapshot retido após estorno usa o devido efetivo, sem o valor transferido')
from debt_payments m join private.bank_reconciliation_versions v on v.payment_id=m.payment_id and v.payment_version=3
where m.label='partial';
select lives_ok('set constraints all immediate','Cotas, offsets e vínculos fecham para todos acordos');
select * from finish();
rollback;
