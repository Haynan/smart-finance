begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','read_bank_reconciliation_reversal',array['uuid'],'US-08-05: origem da reversão');
select has_function('public','preview_bank_reconciliation_reversal',array['jsonb'],'US-08-05: prévia do efeito em centavos');
select has_function('public','record_bank_reconciliation_reversal',array['jsonb','jsonb','integer','uuid','text'],'US-08-05: reversão auditada e atômica');
select to_regprocedure('public.record_bank_reconciliation_reversal(jsonb,jsonb,integer,uuid,text)') is not null as reversal_ready \gset
\if :reversal_ready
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
insert into reverse_targets(label,cents,report) values('A','40000',true),('B','40000',true);
insert into reverse_movement(amount,contributions) values(90000,'["54000","36000"]');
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
create temp table reverse_attempt as select m.receipt#>>'{data,id}' as payment_id,null::jsonb payload,null::jsonb preview,null::jsonb receipt,
  gen_random_uuid() key from reverse_movement m;
update reverse_attempt a set payload=jsonb_build_object('paymentId',a.payment_id,'paymentVersion',1,'postingDate',(c.period+interval '1 month 14 days')::date,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',t.obligation_id,'cents','15000')))
  from bank_case c,reverse_targets t where t.label='A';
select is(public.read_bank_reconciliation_reversal(payment_id::uuid)#>>'{data,pendingCents}','10000','Revisão inicial conserva o excedente anterior')
  from reverse_attempt;
select is(public.preview_bank_reconciliation_reversal(payload||jsonb_build_object('allocations',
  jsonb_build_array((payload#>'{allocations,0}')||'{"cents":"40001"}')))->>'code','VALIDATION_ERROR',
  'Reversão não pode liberar um centavo que não foi aplicado') from reverse_attempt;
update reverse_attempt set preview=public.preview_bank_reconciliation_reversal(payload)->'data';
select is(jsonb_build_array(preview->'pendingBeforeCents',preview->'pendingAfterCents',preview->'creditsBefore',preview->'creditsAfter',
  preview->'creditsDelta',preview->'resultStatus',preview->'resultPaymentVersion'),
  '["10000","25000",["8000","-8000"],["6500","-6500"],["-1500","1500"],"CONFIRMED",3]'::jsonb,
  'Reversão parcial restitui 150 e recalcula unicamente seu efeito bilateral') from reverse_attempt;
select is((select jsonb_build_array(p->'appliedBeforeCents',p->'unappliedCents',p->'appliedAfterCents',p->'remainingCents',p->'reportAction')
  from jsonb_array_elements(a.preview->'allocations') p where p->>'obligationId'=t.obligation_id::text),
  '["40000","15000","25000","15000","RELEASED"]'::jsonb,'Parcela alterada reabre saldo e informe')
  from reverse_attempt a cross join reverse_targets t where t.label='A';
select is((select p->>'reportAction' from jsonb_array_elements(a.preview->'allocations') p where p->>'obligationId'=t.obligation_id::text),
  'RETAINED','Alocação intocada preserva vínculo exato do seu informe') from reverse_attempt a cross join reverse_targets t where t.label='B';
select is(public.record_bank_reconciliation_reversal(payload,preview||'{"pendingAfterCents":"1"}',1,gen_random_uuid(),'Forjar prévia de teste')->>'code',
  'VERSION_CONFLICT','Confirmação transacional recalcula a prévia') from reverse_attempt;
update reverse_attempt a set receipt=public.record_bank_reconciliation_reversal(payload,preview,1,key,'Reverter apenas 150 da primeira parcela');
select is(receipt->>'version','3','Parcial gera inversão e nova aplicação') from reverse_attempt;
select is(public.record_bank_reconciliation_reversal(payload,preview,1,key,'Reverter apenas 150 da primeira parcela'),receipt,
  'Replay devolve recibo e não duplica revisão nem posting') from reverse_attempt;
select is(public.record_bank_reconciliation_reversal(payload,preview,1,key,'Outro motivo deliberado')->>'code','IDEMPOTENCY_CONFLICT',
  'Chave reutilizada não altera histórico') from reverse_attempt;
select is(public.record_bank_reconciliation_reversal(payload,preview,1,gen_random_uuid(),'Prévia anterior à reversão')->>'code',
  'VERSION_CONFLICT','CT-44: uma nova chave não permite sobrescrever geração vencida') from reverse_attempt;
select is((select jsonb_build_array(o.paid_cents,o.remaining_cents,o.reported_payment_id,o.explanation_status)
  from public.calendar_occurrences_read o where o.id=t.occurrence_id),'["25000","15000",null,"UNEXPLAINED"]'::jsonb,
  'Calendário reabre revisão e saldo sem excluir o informe') from reverse_targets t where t.label='A';
select is((select jsonb_build_array(o.paid_cents,o.remaining_cents,o.reported_payment_version)
  from public.calendar_occurrences_read o where o.id=t.occurrence_id),'["40000","0",3]'::jsonb,
  'Outra obrigação permanece liquidada e vinculada') from reverse_targets t where t.label='B';
select is((select count(*) from public.settlement_postings_read s join public.settlement_postings_read previous on previous.id=s.reverses
  where s.payment_id=a.payment_id::uuid and s.payment_version=2 and s.cents::bigint=-previous.cents::bigint),2::bigint,
  'Postings inversos referenciam os dois originais e negam seus centavos') from reverse_attempt a;
select is((select p.bank_reversal_version from public.payments_read p where p.id=a.payment_id::uuid),2,
  'Leitor indica a geração da reversão mesmo com nova aplicação ativa') from reverse_attempt a;

select is(public.preview_bank_difference(jsonb_build_object('paymentId',a.payment_id,'paymentVersion',3,'obligationId',t.obligation_id,
  'obligationVersion',1,'explanationVersion',0,'decision','EXPLAIN','regularCents',null,'future',null,
  'adjustments','[]'::jsonb,'applyPendingCents','0','settle',false))->>'ok','true',
  'Revisão compara prova física e não confunde a compensação posterior com alteração de extrato')
  from reverse_attempt a cross join reverse_targets t where t.label='A';

update reverse_attempt a set payload=jsonb_build_object('paymentId',a.payment_id,'paymentVersion',3,'postingDate',(c.period+interval '1 month 14 days')::date,
  'allocations',(select jsonb_agg(jsonb_build_object('obligationId',t.obligation_id,
    'cents',case t.label when 'A' then '25000' else '40000' end) order by t.label) from reverse_targets t))
  from bank_case c;
update reverse_attempt set preview=public.preview_bank_reconciliation_reversal(payload)->'data',key=gen_random_uuid();
update reverse_attempt a set receipt=public.record_bank_reconciliation_reversal(payload,preview,3,key,'Reverter todas as alocações restantes');
select is(jsonb_build_array(preview->'resultStatus',preview->'pendingAfterCents',receipt->'version'),'["REVERSED","90000",4]'::jsonb,
  'Estorno completo libera todos os centavos na própria identidade') from reverse_attempt;
select is((select sum(s.cents::bigint) from public.settlement_postings_read s where s.payment_id=a.payment_id::uuid and s.member_id=c.actor_a),
  0::numeric,'Estorno completo zera o acerto sem apagar postings') from reverse_attempt a cross join bank_case c;
select is((select jsonb_build_array(p.status,p.bank_paid_on,p.bank_reversal_version,p.transaction_id) from public.payments_read p where p.id=a.payment_id::uuid),
  jsonb_build_array('REVERSED'::text,c.today,4,m.id),'Histórico conserva origem, data física, estado e geração')
  from reverse_attempt a cross join bank_case c cross join reverse_movement m;
select is((select count(*) from public.audit_events e where e.action='reconciliation.reverse' and e.entity_id=a.payment_id::uuid),2::bigint,
  'Cada reversão possui evento de histórico independente') from reverse_attempt a;

update reverse_movement m set payload=m.payload||jsonb_build_object('allocations',jsonb_build_array(
  jsonb_build_object('obligationId',t.obligation_id,'obligationVersion',1,'cents','40000','reportVersion',null)))
  from reverse_targets t where t.label='A';
reset role;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,(period+interval '1 month')::date,'{}' from bank_case;
set local role authenticated;
select is(public.preview_bank_reconciliation(payload)->>'code','PERIOD_CLOSED',
  'Reaplicação recusa a competência da compensação mais recente quando já fechada') from reverse_movement;
reset role;
update public.period_closures p set reopened_at=clock_timestamp(),version=p.version+1 from bank_case c
  where p.household_id=c.household_id and p.period=(c.period+interval '1 month')::date;
set local role authenticated;
update reverse_movement set preview=public.preview_bank_reconciliation(payload)->'data';
select is(preview->>'paymentVersion','4','Nova aplicação com prova vigente reaproveita a identidade revertida') from reverse_movement;
select is((public.record_bank_reconciliation(m.payload,m.preview,4,gen_random_uuid(),'Reaplicar com prova vigente')#>>'{data,id}'),
  a.payment_id,'Nova aplicação preserva o identificador do pagamento original') from reverse_movement m cross join reverse_attempt a;
select is((select jsonb_build_array(p.bank_paid_on,p.posting_date) from public.payments_read p where p.id=a.payment_id::uuid),
  jsonb_build_array(c.today,(c.period+interval '1 month 14 days')::date),
  'Nova geração mantém caixa físico e não retrocede antes da compensação anterior') from reverse_attempt a cross join bank_case c;
select is((select min(s.posting_date) from public.settlement_postings_read s where s.payment_id=a.payment_id::uuid and s.payment_version=5),
  (c.period+interval '1 month 14 days')::date,'Postings reaplicados conservam a sequência no período de ajuste')
  from reverse_attempt a cross join bank_case c;
select is((select string_agg(e2.action,',' order by e2.action) from public.audit_events e join public.audit_events e2 on e2.id=e.reverses
    where e.action='reconciliation.reverse' and e.entity_id=a.payment_id::uuid),
  'reconciliation.record,reconciliation.reverse','Histórico encadeia a aplicação inicial e a parcial anterior')
  from reverse_attempt a;
select is((select count(*) from public.payments_read p where p.transaction_id=m.id),1::bigint,
  'Nenhuma reversão ou reaplicação duplica a movimentação') from reverse_movement m;
reset role;
create temp table reverse_rounding(label text,transaction_id uuid default gen_random_uuid(),contributions jsonb,
  recurrence_id uuid,obligation_id uuid,payload jsonb,receipt jsonb,preview jsonb);
insert into reverse_rounding(label,contributions) values ('financiado','["2","0"]'),('aporte','["1","1"]'),('predecessor','["2","0"]');
create temp table reverse_rounding_other as select gen_random_uuid() transaction_id,null::jsonb payload from bank_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select m.transaction_id,c.household_id,c.bank,'PLUGGY',c.today::text,c.today,'Empate sintético de centavos '||m.label,
    2,'OUT','UNCLASSIFIED','POSTED',c.actor_a,-2,'BRL' from reverse_rounding m cross join bank_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,m.transaction_id::text,m.transaction_id,'{}' from reverse_rounding m cross join bank_case c;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select m.transaction_id,c.household_id,c.bank,'PLUGGY',c.today::text,c.today,'Financiamento sintético anterior',1,
    'OUT','UNCLASSIFIED','POSTED',c.actor_a,-1,'BRL' from reverse_rounding_other m cross join bank_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,m.transaction_id::text,m.transaction_id,'{}' from reverse_rounding_other m cross join bank_case c;
grant select,update on reverse_rounding,reverse_rounding_other to authenticated;
set local role authenticated;
update reverse_rounding m set recurrence_id=(public.create_recurrence(jsonb_build_object('description','Empate de centavos sintético '||m.label,
  'kind','FIXED','categoryId',c.category,'accountId',c.bank,'operationalPayerId',c.actor_a,'firstPeriod',c.period,
  'firstDueDate',c.today,'intervalMonths',1,'occurrenceCount',1,'regularCents',case when m.label='predecessor' then '4' else '2' end,'responsibility','{"mode":"HALF"}'::jsonb),
  gen_random_uuid())#>>'{data,id}')::uuid from bank_case c;
update reverse_rounding m set obligation_id=(select o.obligation_id from public.recurrence_occurrences_read o where o.recurrence_id=m.recurrence_id);
update reverse_rounding_other t set payload=jsonb_build_object('transactionId',t.transaction_id,'transactionVersion',1,
  'contributions','["1","0"]'::jsonb,'allocations',jsonb_build_array(jsonb_build_object('obligationId',m.obligation_id,'obligationVersion',1,
    'cents','1','reportVersion',null))) from reverse_rounding m where m.label='predecessor';
select is(public.record_bank_reconciliation(payload,public.preview_bank_reconciliation(payload)->'data',0,gen_random_uuid(),
  'Financiar primeiro centavo com outra origem')->>'ok','true','Outra origem já financiou o centavo de A') from reverse_rounding_other;
update reverse_rounding m set payload=jsonb_build_object('transactionId',m.transaction_id,'transactionVersion',1,'contributions',m.contributions,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',m.obligation_id,'obligationVersion',1,'cents','1','reportVersion',null)));
update reverse_rounding m set receipt=public.record_bank_reconciliation(m.payload,public.preview_bank_reconciliation(m.payload)->'data',
  0,gen_random_uuid(),'Aplicar primeiro centavo');
update reverse_rounding m set receipt=public.record_bank_reconciliation(m.payload,public.preview_bank_reconciliation(m.payload)->'data',
  1,gen_random_uuid(),'Aplicar segundo centavo');
select is((select count(*) from reverse_rounding where receipt->>'version'='3'),3::bigint,
  'Origens modelam empate e precedência histórica após duas aplicações de 1');
update reverse_rounding m set payload=jsonb_build_object('paymentId',m.receipt#>>'{data,id}','paymentVersion',3,'postingDate',c.today,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',m.obligation_id,'cents','1'))) from bank_case c;
update reverse_rounding m set preview=public.preview_bank_reconciliation_reversal(m.payload)->'data';
select is(m.preview->'creditsAfter','["0","0"]'::jsonb,'Desfazer o segundo centavo não inventa crédito contra o primeiro')
  from reverse_rounding m where m.label='financiado';
update reverse_rounding m set receipt=public.record_bank_reconciliation_reversal(m.payload,m.preview,3,gen_random_uuid(),'Retirar o segundo centavo');
select is((select jsonb_build_array(a.financed_a,a.financed_b) from public.payment_allocations_read a
  where a.payment_id=(m.receipt#>>'{data,id}')::uuid and a.payment_version=5),'["1","0"]'::jsonb,
  'Centavo retido recupera a responsabilidade original de A') from reverse_rounding m where m.label<>'predecessor' order by m.label;
select is((select jsonb_build_array(a.financed_a,a.financed_b) from public.payment_allocations_read a
  where a.payment_id=(m.receipt#>>'{data,id}')::uuid and a.payment_version=5),'["0","1"]'::jsonb,
  'Ao reproduzir quantia do predecessor, restaura o centavo dele em B em vez de recalcular um empate')
  from reverse_rounding m where m.label='predecessor';
select is((select jsonb_agg(c.applied_cents order by c.member_id<>x.actor_a) from public.payment_contributions_read c
  where c.payment_id=(m.receipt#>>'{data,id}')::uuid and c.payment_version=5),'["1","0"]'::jsonb,
  'Empate de aportes conserva o centavo originalmente contribuído por A')
  from reverse_rounding m cross join bank_case x where m.label='aporte';

reset role;
select lives_ok('set constraints all immediate','Histórico das gerações conserva centavos, aportes e postings');
\endif
select * from finish();
rollback;
