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

alter table bank_case add column cash uuid default gen_random_uuid();
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select cash,household_id,'Espécie sintética para devolução','CASH','INDIVIDUAL',actor_a from bank_case;
create temp table cash_case as
select c.*, (now() at time zone 'America/Fortaleza')::date today,
  null::uuid debt_id,null::uuid obligation_id,null::uuid ordinary_id,null::uuid cash_source,null::uuid bank_source,
  null::jsonb payload,null::jsonb preview,null::jsonb receipt,gen_random_uuid() key
from bank_case c;
grant select,update on cash_case to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from cash_case;
set local role authenticated;
with terms as (select jsonb_build_object(
  'description','Empréstimo sintético em espécie','creditor',jsonb_build_object('kind','NEW','name','Titular sintético em espécie'),
  'contractDate',today-60,'principalCents',null,'chargesCents',null,'totalToRepayCents',null,'forgiveness',null,
  'responsibility','{"mode":"HALF"}'::jsonb,'firstDueDate',today-1,'installmentCount',2,
  'receipt',jsonb_build_object('kind','OPENING','asOfDate',today-30,'balanceCents','200','remainingPrincipalCents','200',
    'remainingChargesCents','0','priorPaidCount',null,'priorPaidCents',null)) payload from cash_case)
update cash_case set debt_id=(public.create_cash_loan(terms.payload,public.preview_cash_loan(terms.payload)->'data',0,
  gen_random_uuid(),'Reconhecer saldo sintético para devolução')#>>'{data,id}')::uuid from terms;
update cash_case c set obligation_id=(select o.obligation_id from public.cash_loan_installments_read o where o.loan_id=c.debt_id and o.sequence=1),
  ordinary_id=(public.create_recurrence(jsonb_build_object('description','Obrigação comum sintética',
    'kind','FIXED','categoryId',c.category,'accountId',c.bank,'operationalPayerId',c.actor_a,
    'firstPeriod',date_trunc('month',c.today::timestamp)::date,'firstDueDate',c.today,'intervalMonths',1,
    'occurrenceCount',1,'regularCents','100','responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid;
update cash_case set ordinary_id=(select o.id from public.obligations_read o where o.commitment_id=cash_case.ordinary_id);
update cash_case c set cash_source=(public.record_manual_entry(jsonb_build_object('accountId',c.cash,'date',c.today,
  'direction','OUT','cents','100','description','Devolução em dinheiro sintética','economicType','LOAN_REPAYMENT',
  'payerId',c.actor_a,'operatorId',null,'categoryId',null,'obligationId',null),0,gen_random_uuid(),'Informar devolução em espécie')#>>'{data,id}')::uuid,
  bank_source=(public.record_manual_entry(jsonb_build_object('accountId',c.bank,'date',c.today,'direction','OUT','cents','100',
    'description','Agendamento bancário sintético','economicType','LOAN_REPAYMENT','payerId',c.actor_a,'operatorId',null,
    'categoryId',null,'obligationId',null),0,gen_random_uuid(),'Informar débito futuro no banco')#>>'{data,id}')::uuid;
select ok(obligation_id is not null and ordinary_id is not null and cash_source is not null and bank_source is not null,
  'Fixture criou empréstimo e movimentos pelos comandos reais') from cash_case;
update cash_case set payload=jsonb_build_object('transactionId',cash_source,'transactionVersion',1,
  'contributions','["100","0"]'::jsonb,'allocations',jsonb_build_array(jsonb_build_object('obligationId',obligation_id,
    'obligationVersion',1,'cents','100','reportVersion',null)));
select is(jsonb_build_array(p.data#>'{obligation,targetKind}',p.data#>'{rows,0,accountType}',p.data#>'{rows,0,requiresCashConfirmation}',
  p.data#>'{rows,0,blockedReason}',p.data#>'{rows,0,debtOnly}'),'["CASH_LOAN","CASH",true,null,true]'::jsonb,
  'Busca ampliada marca espécie pendente que pode ser confirmada explicitamente')
  from cash_case c cross join lateral(select public.read_payment_candidates(c.obligation_id,'EXPANDED',1,null,null,c.cash)->'data' data) p;
select is((select count(*) from jsonb_array_elements(public.read_payment_candidates(c.obligation_id)#>'{data,rows}') r
  where r->>'id'=c.cash_source::text),0::bigint,'Confirmação manual em espécie permanece fora das sugestões iniciais') from cash_case c;
select is(public.read_payment_candidates(c.ordinary_id,'EXPANDED',1,null,null,c.cash)->>'code','FORBIDDEN',
  'Confirmação manual de devolução não aparece na busca de uma obrigação de consumo') from cash_case c;
select is(public.preview_bank_reconciliation(c.payload)->>'code','VALIDATION_ERROR','Falta de consentimento em espécie bloqueia prévia') from cash_case c;
select is(public.preview_bank_reconciliation(c.payload||'{"confirmCash":false}')->>'code','VALIDATION_ERROR','Flag falsa não confirma espécie') from cash_case c;
select is(public.preview_bank_reconciliation(jsonb_set(c.payload,'{transactionId}',to_jsonb(c.bank_source))||'{"confirmCash":true}')->>'code',
  'VALIDATION_ERROR','Consentimento em espécie não confirma banco pendente') from cash_case c;
select is(public.preview_bank_reconciliation(jsonb_set(c.payload,'{allocations,0,obligationId}',to_jsonb(c.ordinary_id))
  ||'{"confirmCash":true}')->>'code','VALIDATION_ERROR','Reembolso em espécie não se aplica ao consumo') from cash_case c;
update cash_case set payload=payload||'{"confirmCash":true}',preview=public.preview_bank_reconciliation(payload||'{"confirmCash":true}')->'data';
select is(jsonb_build_array(preview->'accountType',preview->'confirmCash',preview->'transactionVersion',preview->'paidOn'),
  jsonb_build_array('CASH',true,1,today),'Prévia expõe explicitamente confirmação em espécie e data física') from cash_case;
select is(public.record_bank_reconciliation(payload,preview-'confirmCash',0,gen_random_uuid(),'Tentar gravar confirmação sem prova')->>'code',
  'VERSION_CONFLICT','Writer compara consentimento com a prévia exata') from cash_case;
update cash_case set receipt=public.record_bank_reconciliation(payload,preview,0,key,'Confirmar devolução manual em espécie');
select is(receipt->>'ok','true','Confirmação em espécie abdica de novo lançamento: promove o existente') from cash_case;
select is(jsonb_build_array(t.status,t.version,t.economic_type,t.cents), '["POSTED",2,"LOAN_REPAYMENT","100"]'::jsonb,
  'Mesma origem, mesmo valor, nova versão confirmada') from cash_case c join public.review_transactions_read t on t.id=c.cash_source;
select is(public.record_bank_reconciliation(payload,preview,0,key,'Confirmar devolução manual em espécie'),receipt,
  'Replay retorna o mesmo pagamento mesmo após a promoção de versão') from cash_case;
select is(jsonb_build_array(p.data->'accountType',p.data->'sourceNeedsReview',p.data->'amountCents'),
  '["CASH",false,"100"]'::jsonb,'Leitura de reversão usa prova confirmada e não marca revisão fictícia')
  from cash_case c cross join lateral(select public.read_bank_reconciliation_reversal((c.receipt#>>'{data,id}')::uuid)->'data' data) p;

create temp table cash_reverse as select jsonb_build_object('paymentId',c.receipt#>>'{data,id}','paymentVersion',1,'postingDate',c.today,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',c.obligation_id,'cents','100'))) request,
  null::jsonb preview,null::jsonb receipt from cash_case c;
update cash_reverse set preview=public.preview_bank_reconciliation_reversal(request)->'data';
select is(jsonb_build_array(preview->'accountType',preview->'resultStatus',preview->'resultPaymentVersion'),
  '["CASH","REVERSED",2]'::jsonb,'Prévia de reversão total respeita a identidade e prova em espécie') from cash_reverse;
update cash_reverse set receipt=public.record_bank_reconciliation_reversal(request,preview,1,gen_random_uuid(),'Estornar devolução em espécie');
select is(receipt->>'ok','true','Reversão total reabre saldo sem apagar saída em espécie') from cash_reverse;
select is((select count(*) from public.audit_events e join public.audit_events previous
    on previous.household_id=e.household_id and previous.id=e.reverses
    where e.entity_id=(r.receipt#>>'{data,id}')::uuid and e.action='reconciliation.cash_reverse'
      and previous.action='reconciliation.cash_record' and previous.changes#>>'{after,confirmCash}'='true'),
  1::bigint,'Histórico vincula o estorno em espécie à aprovação original') from cash_reverse r;
select is(l.open_cents,'200','Reversão volta ao saldo integral')
  from cash_case c join public.cash_loans_read l on l.id=c.debt_id;
select is(jsonb_build_array(q.row->'accountType',q.row->'requiresCashConfirmation',q.row->'availableCents',q.row->'lockedContributions'),
  '["CASH",null,"100",["100","0"]]'::jsonb,'Reentrada reutiliza prova em espécie já confirmada e aportes bloqueados')
  from cash_case c cross join lateral(select public.read_payment_candidates(c.obligation_id,'EXPANDED',1,null,null,c.cash)#>'{data,rows,0}' row) q;
select is(public.preview_bank_reconciliation(jsonb_set(payload,'{transactionVersion}','2'))->>'code','VALIDATION_ERROR',
  'Cash já conferido não aceita confirmação duplicada')
  from cash_case;
select is(public.record_bank_reconciliation(payload,public.preview_bank_reconciliation(payload)->'data',2,gen_random_uuid(),'Reaplicar mesma origem em espécie')->>'version',
  '3','Reaplicação usa mesma identidade e nova geração') from
  (select jsonb_set(c.payload-'confirmCash','{transactionVersion}','2') payload from cash_case c) s;
select is((select count(*) from public.payments_read p where p.transaction_id=c.cash_source),1::bigint,
  'Promoção, reversão e reaplicação compartilham o mesmo pagamento') from cash_case c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(public.read_payment_candidates(c.obligation_id)->>'code','FORBIDDEN','Outra família não lê parcela de empréstimo') from cash_case c;
select to_regprocedure('public.list_debt_reconciliation_targets(date,integer)') is not null as debt_queue_ready \gset
\if :debt_queue_ready
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from cash_case;
-- [MFA removido na 0054] select is(public.list_debt_reconciliation_targets(date_trunc('month',c.today::timestamp)::date)->>'code','MFA_REQUIRED',
-- [MFA removido na 0054]   'Fila restrita preserva MFA') from cash_case c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select ok(coalesce((public.list_debt_reconciliation_targets(date_trunc('month',c.today::timestamp)::date)#>>'{data,total}')::integer,0)=0,
  'Fila restrita não contém dívidas de outra família') from cash_case c;
reset role;
select ok(not has_function_privilege('anon','public.list_debt_reconciliation_targets(date,integer)','EXECUTE')
  and not has_function_privilege('service_role','public.list_debt_reconciliation_targets(date,integer)','EXECUTE'),
  'Fila restrita autoriza apenas membro autenticado e aceito');
set local role authenticated;
\endif
reset role;
select is(jsonb_build_array(v.snapshot->'accountType',v.snapshot->'transactionVersion',v.proof#>'{0,detail,status}',
  v.proof#>'{0,detail,confirmedBy}'),jsonb_build_array('CASH',2,'POSTED',c.actor_a),
  'Prova imutável grava versão confirmada e ator da origem em espécie')
  from cash_case c join private.bank_reconciliation_versions v on v.payment_id=(c.receipt#>>'{data,id}')::uuid and v.payment_version=1;
select lives_ok('set constraints all immediate','Grafo e ledger fecham após reversão e reaplicação em espécie');
select * from finish();
rollback;
