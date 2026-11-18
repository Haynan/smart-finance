begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','read_bank_difference',array['uuid','uuid'],'US-08-03: base paga e diferença separadas');
select has_function('public','preview_bank_difference',array['jsonb'],'US-08-03: prévia da composição e vigência');
select has_function('public','record_bank_difference',array['jsonb','jsonb','integer','uuid','text'],'US-08-03: registrar composição sob prévia');
select to_regprocedure('public.record_bank_difference(jsonb,jsonb,integer,uuid,text)') is not null as difference_ready \gset
\if :difference_ready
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

select is(public.read_bank_difference((m.bank_receipt#>>'{data,id}')::uuid,m.obligation_id)#>>'{data,pendingMovementCents}','18000',
  'Parcela original mantém separada a sobra do movimento') from difference_items m where m.label='house';
select is(public.preview_bank_difference(m.payload||jsonb_build_object('adjustments',jsonb_build_array(
    (m.payload#>'{adjustments,0}')||'{"signedCents":"5000"}')))->>'code','VALIDATION_ERROR',
  'Encerramento exige a composição completa e não aloca mais que o ajustado') from difference_items m where m.label='house';
select is(public.preview_bank_difference(m.payload||jsonb_build_object('adjustments',jsonb_build_array(
    (m.payload#>'{adjustments,0}')||'{"reason":""}')))->>'code','VALIDATION_ERROR',
  'Motivo incompleto impede classificar o acréscimo') from difference_items m where m.label='house';
update difference_items m set preview=public.preview_bank_difference(m.payload) where m.payload is not null;
select is(jsonb_build_array(preview#>'{data,after,originalCents}',preview#>'{data,after,regularCents}',preview#>'{data,after,adjustedDueCents}',
    preview#>'{data,after,confirmedCents}',preview#>'{data,after,remainingCents}',preview#>'{data,after,unexplainedCents}',
    preview#>'{data,after,avoidableCents}'),
  '["250000","262500","268000","268000","0","0","5500"]'::jsonb,
  'E02 mostra principal regular, multa explícita e encerramento integral antes de gravar') from difference_items where label='house';
select is(preview#>'{data,adjustments,0,shares}','["5500","0"]'::jsonb,'Encargo pessoal não herda o rateio do principal')
  from difference_items where label='house';
select is(preview#>'{data,newPayment,allocations,0,financed}','["189250","78750"]'::jsonb,
  'A geração financeira conserva 70/30 no regular e 100% A na multa') from difference_items where label='house';
select is(preview#>>'{data,future,payload,cents}','262500','Vigência confirmada usa só o novo valor regular') from difference_items where label='house';
select is((select o.total from public.obligations_read o where o.id=m.obligation_id),'250000','Prévia não grava novo devido')
  from difference_items m where m.label='house';
update difference_items m set receipt=public.record_bank_difference(m.payload,m.preview->'data',0,m.operation_key,'Explicar diferença sintética')
  where m.payload is not null;
select is((select count(*) from difference_items where receipt->>'ok'='true'),2::bigint,'E02 e desconto E03 confirmados');
select is(public.record_bank_difference(payload,preview->'data',0,operation_key,'Explicar diferença sintética'),receipt,
  'Replay da composição e sobra mantém o recibo e não repete acerto') from difference_items where label='house';
select is((select jsonb_build_array(o.expected_cents,o.adjusted_due_cents,o.adjustment_cents,o.remaining_cents,o.paid_cents,o.payment_status,
    o.avoidable_cents,o.discount_cents,o.explanation_status) from public.calendar_occurrences_read o where o.id=m.occurrence_id),
  '["262500","268000","5500","0","268000","SETTLED","5500","0","COMPLETE"]'::jsonb,'Calendário separa regular de devido e estado real')
  from difference_items m where m.label='house';
select is((select jsonb_build_array(o.expected_cents,o.original_amount_cents,o.avoidable_cents)
  from public.recurrence_occurrences_read o where o.recurrence_id=m.recurrence_id and o.sequence=2),
  '["262500","250000","0"]'::jsonb,'Encargo fica restrito à ocorrência, sem apagar previsão futura original')
  from difference_items m where m.label='house';
select is((select jsonb_build_array(sum(o.expected_cents::bigint),sum(o.paid_cents::bigint),sum(o.avoidable_cents::bigint),
    sum(o.discount_cents::bigint),sum(o.remaining_cents::bigint))
  from public.calendar_occurrences_read o join difference_items m on m.occurrence_id=o.id),
  '[352500,339500,5500,500,18000]'::jsonb,'E03 separa esperado, pago, encargos, desconto e seguro pendente');
select is((select jsonb_build_array(c#>'{policy}',c#>'{snapshot,mode}',c#>'{snapshot,weights}',c->'shares')
  from public.obligations_read o cross join lateral jsonb_array_elements(o.snapshot->'components') c
  where o.id=m.obligation_id and c->>'kind'='DISCOUNT'),
  '[{"mode":"CUSTOM_AMOUNT","amounts":["350","150"]},"CUSTOM_AMOUNT",["350","150"],["-350","-150"]]'::jsonb,
  'Desconto compatível com o leitor canônico preserva centavos e sinal da partilha')
  from difference_items m where m.label='internet';
select is((select e.changes#>>'{after,payload,adjustments,0,policy,mode}' from public.audit_events e
  where e.entity_id=(m.receipt#>>'{data,id}')::uuid and e.action='reconciliation.explain'),'MATCH_REGULAR',
  'Histórico registra a seleção explícita de usar o rateio regular') from difference_items m where m.label='internet';

select is((select count(*) from public.audit_events a where a.action='reconciliation.explain'
  and a.entity_id=(m.receipt#>>'{data,id}')::uuid),1::bigint,'Explicação gera uma auditoria no replay')
  from difference_items m where m.label='house';
reset role;
select lives_ok('set constraints all immediate','Desconto, acréscimo e reaplicação conservam os grafos em centavos');
\endif
select * from finish();
rollback;
