begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_column('public','payments_read','bank_paid_on','Data física bancária continua disponível após compensação');
select has_column('public','payments_read','bank_reversal_version','Compensação tem geração própria consultável');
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
  jsonb_build_object('originalAppliedCents','40000','originalCredits',array['20000','-20000']::text[]) snapshot,
  null::jsonb payload,null::jsonb preview,null::jsonb receipt from reverse_movement m cross join bank_case c cross join reverse_targets t;
reset role;
grant select,update on reversal_closure to authenticated;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,period,snapshot from reversal_closure;
update private.external_transaction_refs r set pending_revision='{"cents":"38500"}'::jsonb
  from reversal_closure c where r.household_id=c.household_id and r.transaction_id=c.movement_id;
set local role authenticated;
select is(jsonb_build_array(q.result#>'{data,sourceNeedsReview}',q.result#>'{data,sourcePeriodClosed}',q.result#>'{data,paidOn}'),
  jsonb_build_array(true,true,c.today),'CT-56: origem em revisão e período fechado respeitam a prova aprovada')
  from reversal_closure c cross join lateral(select public.read_bank_reconciliation_reversal(c.payment_id) result) q;
select is(public.list_financial_evidence('PAYMENT',payment_id)#>>'{data,allowUpload}','true',
  'Pagamento ativo aceita novo comprovante') from reversal_closure;
update reversal_closure c set payload=jsonb_build_object('paymentId',payment_id,'paymentVersion',1,'postingDate',today,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',obligation_id,'cents','40000')));
select is(public.preview_bank_reconciliation_reversal(payload)->>'code','PERIOD_CLOSED',
  'CT-36: período fechado não admite postings novos') from reversal_closure;
update reversal_closure c set payload=jsonb_set(payload,'{postingDate}',to_jsonb(adjustment_day));
update reversal_closure c set preview=public.preview_bank_reconciliation_reversal(payload)->'data';
select is(jsonb_build_array(preview->'sourceNeedsReview',preview->'previousPeriodClosed',preview->'resultStatus',preview->'creditsDelta'),
  '[true,true,"REVERSED",["-20000","20000"]]'::jsonb,'Ajuste explícito no aberto usa prova histórica mesmo com revisão bancária') from reversal_closure;
select is((select p.status from public.payments_read p where p.id=c.payment_id),'CONFIRMED','Somente prévia não altera pagamentos')
  from reversal_closure c;
update reversal_closure c set receipt=public.record_bank_reconciliation_reversal(payload,preview,1,gen_random_uuid(),'Compensar em período aberto');
select is(receipt->>'ok','true','A correção deixa intacto o período encerrado') from reversal_closure;
select is(public.list_financial_evidence('PAYMENT',payment_id)#>>'{data,allowUpload}','false',
  'Pagamento revertido mantém listagem histórica e informa que upload não é permitido') from reversal_closure;
select is((select jsonb_build_array(p.posting_date,p.bank_paid_on,p.paid_on,p.status) from public.payments_read p where p.id=c.payment_id),
  jsonb_build_array(c.adjustment_day,c.today,c.today,'REVERSED'::text),'Nova data contábil permanece separada da data física imutável')
  from reversal_closure c;
select is((select jsonb_agg(jsonb_build_array(s.kind,s.posting_date,s.cents) order by s.payment_version)
  from public.settlement_postings_read s where s.payment_id=c.payment_id and s.member_id=c.actor_a),
  jsonb_build_array(jsonb_build_array('APPLY'::text,c.today,'20000'::text),jsonb_build_array('REVERSE'::text,c.adjustment_day,'-20000'::text)),
  'Compensação aberta não reescreve nenhum posting encerrado') from reversal_closure c;
select is((select s.snapshot from public.period_closures s where s.household_id=c.household_id and s.period=c.period),
  c.snapshot,'Snapshot fechado conserva seus valores sem modificação') from reversal_closure c;
select is(public.preview_bank_reconciliation(m.payload)->>'code','VALIDATION_ERROR','Prova bancária ainda em revisão bloqueia nova aplicação')
  from reverse_movement m;
reset role;
update private.external_transaction_refs r set pending_revision=null,source_missing_at=now()
  from reversal_closure c where r.household_id=c.household_id and r.transaction_id=c.movement_id;
set local role authenticated;
select is(public.preview_bank_reconciliation(m.payload)->>'code','VALIDATION_ERROR','Fonte ausente também não reabre nova aplicação')
  from reverse_movement m;
reset role;
update private.external_transaction_refs r set source_missing_at=null
  from reversal_closure c where r.household_id=c.household_id and r.transaction_id=c.movement_id;
create temp table reversal_destinations(label text,period date,due_date date,commitment_id uuid,obligation_id uuid,payload jsonb,preview jsonb,receipt jsonb);
insert into reversal_destinations(label,period,due_date)
  select x.label,(c.period+make_interval(months=>x.n))::date,(c.period+make_interval(months=>x.n,days=>14))::date
  from reversal_closure c cross join(values('primeira',1),('segunda',2)) x(label,n);
grant select,update on reversal_destinations to authenticated;
set local role authenticated;
update reversal_destinations t set commitment_id=(public.create_recurrence(jsonb_build_object('description','Destino aberto sintético '||t.label,
  'kind','FIXED','categoryId',c.category,'accountId',c.bank,'operationalPayerId',c.actor_a,'firstPeriod',t.period,
  'firstDueDate',t.due_date,'intervalMonths',1,'occurrenceCount',1,'regularCents','20000','responsibility','{"mode":"HALF"}'::jsonb),
  gen_random_uuid())#>>'{data,id}')::uuid from bank_case c;
update reversal_destinations t set obligation_id=(select o.obligation_id from public.recurrence_occurrences_read o where o.recurrence_id=t.commitment_id);
update reversal_destinations t set payload=m.payload||jsonb_build_object('allocations',jsonb_build_array(
  jsonb_build_object('obligationId',t.obligation_id,'obligationVersion',1,'cents','10000','reportVersion',null))) from reverse_movement m;
select is((select jsonb_build_array(q.r->'availableCents',q.r->'lockedContributions')
    from jsonb_array_elements(public.read_payment_candidates(t.obligation_id,'EXPANDED',1,null,null,null,
      'Saída bancária sintética da reversão')#>'{data,rows}') q(r) where q.r->>'id'=c.movement_id::text),
  '["40000",["40000","0"]]'::jsonb,'Origem totalmente revertida volta à busca com os aportes originais travados')
  from reversal_destinations t cross join reversal_closure c where t.label='primeira';
select is(public.preview_bank_reconciliation(t.payload||'{"contributions":["0","40000"]}')->>'code','VALIDATION_ERROR',
  'Reaplicação da origem revertida não permite trocar os aportes congelados')
  from reversal_destinations t where t.label='primeira';

update reversal_destinations t set preview=public.preview_bank_reconciliation(t.payload)->'data' where t.label='primeira';
select is(jsonb_build_array(t.preview->'paidOn',t.preview->'postingDate',t.preview->'paymentVersion'),
  jsonb_build_array(c.today,c.adjustment_day,2),
  'Depois da reversão total, prévia oferece a data aberta aprovada sem reabrir o mês físico')
  from reversal_destinations t cross join reversal_closure c where t.label='primeira';
create temp table late_resume_ready as select t.preview is not null as ready from reversal_destinations t where t.label='primeira';
select ready as late_resume_ready from late_resume_ready \gset
\if :late_resume_ready
update reversal_destinations t set receipt=public.record_bank_reconciliation(payload,preview,2,gen_random_uuid(),'Reaplicar no mês aberto aprovado')
  where t.label='primeira';
select is(receipt->>'version','3','Reaplicação integralmente revertida é a próxima geração da mesma origem') from reversal_destinations where label='primeira';
select is((select jsonb_build_array(q.r->'availableCents',q.r->'lockedContributions')
    from jsonb_array_elements(public.read_payment_candidates(t.obligation_id,'EXPANDED',1,null,null,null,
      'Saída bancária sintética da reversão')#>'{data,rows}') q(r) where q.r->>'id'=c.movement_id::text),
  '["30000",["40000","0"]]'::jsonb,'A sobra volta à busca mesmo com mês físico ainda fechado')
  from reversal_destinations t cross join reversal_closure c where t.label='segunda';

reset role;
insert into public.period_closures(household_id,period,snapshot)
  select c.household_id,t.period,jsonb_build_object('kept','10000') from reversal_closure c, reversal_destinations t where t.label='primeira';
set local role authenticated;
update reversal_closure c set payload=jsonb_build_object('paymentId',payment_id,'paymentVersion',3,
  'postingDate',(c.period+interval '2 months 14 days')::date,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',r.obligation_id,'cents','1000')))
  from reversal_destinations r where r.label='primeira';
update reversal_closure c set preview=public.preview_bank_reconciliation_reversal(c.payload)->'data';
select is(public.record_bank_reconciliation_reversal(payload,preview,3,gen_random_uuid(),'Compensar parcialmente em nova competência')->>'version',
  '5','Compensação parcial abre destino novo preservando geração encerrada') from reversal_closure;
select is(public.preview_bank_reconciliation(t.payload)->>'code','PERIOD_CLOSED',
  'Destino explícito fechado continua protegido contra alocação') from reversal_destinations t where t.label='primeira';
update reversal_destinations t set preview=public.preview_bank_reconciliation(t.payload)->'data' where t.label='segunda';
select is(t.preview->>'postingDate',(c.period+interval '2 months 14 days')::date::text,
  'Continuação preserva destino anterior fechado e confere a data contábil aprovada mais recente')
  from reversal_destinations t cross join reversal_closure c where t.label='segunda';
select is(public.record_bank_reconciliation(payload,preview,5,gen_random_uuid(),'Aplicar sobra sem alterar destino fechado')->>'version',
  '7','Nova revisão do grafo aplica somente o destino aberto explicitamente escolhido') from reversal_destinations where label='segunda';
select is((select a.cents from public.payment_allocations_read a where a.obligation_id=t.obligation_id and a.payment_id=c.payment_id
    and a.payment_version=7),'9000','Nova aplicação conserva linha intocada de competência fechada')
  from reversal_destinations t cross join reversal_closure c where t.label='primeira';
select is((select s.snapshot from public.period_closures s where s.household_id=c.household_id and s.period=c.period),
  c.snapshot,'Todo o percurso preserva o snapshot original fechado') from reversal_closure c;
\endif
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(public.read_bank_reconciliation_reversal(payment_id)->>'code','FORBIDDEN','Família externa não lê o histórico bancário protegido')
  from reversal_closure;
select is(public.preview_bank_reconciliation_reversal(payload)->>'code','FORBIDDEN','Família externa não pré-visualiza reversão')
  from reversal_closure;
reset role;
select lives_ok('set constraints all immediate','Grafo fechado e compensação aberta conservam integridade');
\endif
select * from finish();
rollback;
