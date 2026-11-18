begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','preview_bank_reconciliation',array['jsonb'],'US-08-02: prévia de conciliação bancária');
select has_function('public','record_bank_reconciliation',array['jsonb','jsonb','integer','uuid','text'],
  'US-08-02: confirmar conciliação e alocações explicitamente');
select to_regprocedure('public.preview_bank_reconciliation(jsonb)') is not null
  and to_regprocedure('public.record_bank_reconciliation(jsonb,jsonb,integer,uuid,text)') is not null as bank_ready \gset
\if :bank_ready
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

create temp table bank_obligations(label text primary key,cents text,period date,commitment_id uuid,obligation_id uuid);
insert into bank_obligations(label,cents,period) values
  ('partial','40000','2055-05-01'),('group_a','40000','2055-05-01'),('group_b','40000','2055-05-01'),('extra','10000','2055-05-01'),
  ('exact_a','40000','2055-05-01'),('exact_b','40000','2055-05-01'),('closed','40000','2055-07-01');
create temp table bank_movements(label text primary key,id uuid default gen_random_uuid(),cents bigint,day date,status text default 'POSTED',
  payload jsonb,preview jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into bank_movements(label,cents,day,status) values
  ('first',25000,'2055-05-12','POSTED'),('second',15000,'2055-05-13','POSTED'),
  ('group',90000,'2055-05-14','POSTED'),('exact',80000,'2055-05-14','POSTED'),
  ('pending',40000,'2055-05-15','PENDING'),('closed_date',40000,'2055-06-12','POSTED'),
  ('closed_target',40000,'2055-05-15','POSTED'),('ordinary',12345,'2055-05-15','POSTED'),('capacity',101,'2055-08-15','POSTED');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select m.id,c.household_id,c.bank,'PLUGGY',m.day::text,m.day,'Saída bancária sintética '||m.label,m.cents,'OUT',
    'UNCLASSIFIED',m.status,c.actor_a,-m.cents,'BRL' from bank_movements m cross join bank_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,m.id::text,m.id,'{}'::jsonb from bank_movements m cross join bank_case c;
update private.bank_transactions t set economic_type=case when m.label='exact' then 'FEE' else 'EXPENSE' end,
  category_id=c.category,review_state='CONFIRMED',reviewed_at=now(),reviewed_by=c.actor_a
  from bank_movements m cross join bank_case c where t.id=m.id and m.label in('group','exact','ordinary');
grant select,update on bank_obligations,bank_movements,bank_case to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update bank_obligations o set commitment_id=(public.create_recurrence(jsonb_build_object(
  'description','Obrigação bancária sintética '||o.label,'kind','FIXED','categoryId',c.category,'accountId',c.bank,
  'operationalPayerId',c.actor_a,'firstPeriod',o.period,'firstDueDate',o.period+14,'intervalMonths',1,'occurrenceCount',1,
  'regularCents',o.cents,'responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid from bank_case c;
update bank_obligations o set obligation_id=(select r.id from public.obligations_read r where r.commitment_id=o.commitment_id);
select is((select count(*) from bank_obligations where obligation_id is not null),7::bigint,'Fixture tem obrigações efetivas');
reset role;
insert into public.period_closures(household_id,period,snapshot)
  select c.household_id,v.period,'{}'::jsonb from bank_case c
  cross join(values(date '2055-06-01'),(date '2055-07-01')) v(period);
create function pg_temp.bank_allocation(p_label text,p_cents text) returns jsonb language sql as $$
  select jsonb_build_object('obligationId',t.obligation_id,'obligationVersion',o.version,'cents',p_cents,'reportVersion',null)
  from bank_obligations t join public.obligations_read o on o.id=t.obligation_id where t.label=p_label;
$$;
set local role authenticated;
update bank_movements m set payload=jsonb_build_object('transactionId',m.id,'transactionVersion',1,
  'contributions',jsonb_build_array(m.cents::text,'0'),
  'allocations',jsonb_build_array(pg_temp.bank_allocation(case when m.label='closed_target' then 'closed' else 'partial' end,m.cents::text)))
  where m.label not in('group','exact');
select is(public.preview_bank_reconciliation(m.payload)->>'code','PERIOD_CLOSED','Competência bancária real fechada bloqueia pagamento')
  from bank_movements m where m.label='closed_date';
select is(public.preview_bank_reconciliation(m.payload)->>'code','PERIOD_CLOSED','Competência da obrigação fechada bloqueia alocação')
  from bank_movements m where m.label='closed_target';
select is(public.preview_bank_reconciliation(m.payload)->>'ok','false','Agendamento bancário não confirma pagamento')
  from bank_movements m where m.label='pending';
select is(public.preview_bank_reconciliation(m.payload||'{"paidOn":"2055-05-01"}')->>'code','VALIDATION_ERROR',
  'Cliente não substitui a data de caixa registrada no extrato') from bank_movements m where m.label='first';
select is(public.preview_bank_reconciliation(m.payload||'{"contributions":["20000","0"]}')->>'code','VALIDATION_ERROR',
  'Contribuições devem conservar o montante original') from bank_movements m where m.label='first';
update bank_movements m set preview=public.preview_bank_reconciliation(m.payload) where m.label='first';
select is(preview#>>'{data,paidOn}','2055-05-12','Data de caixa vem da prova bancária') from bank_movements where label='first';
select is(preview#>>'{data,allocations,0,openAfterCents}','15000','Parcial de 250 deixa saldo de 150') from bank_movements where label='first';
select is(public.record_bank_reconciliation(payload,preview->'data'||'{"pendingCents":"999"}',0,gen_random_uuid(),
    'Prévia adulterada')->>'code','VERSION_CONFLICT','Confirmação compara a prévia sob lock') from bank_movements where label='first';
update bank_movements m set receipt=public.record_bank_reconciliation(m.payload,m.preview->'data',0,m.key,'Confirmar parcial de 250')
  where m.label='first';
select is(receipt->>'version','1','Primeiro pagamento confirma a geração 1') from bank_movements where label='first';
select is(public.record_bank_reconciliation(payload,preview->'data',0,key,'Confirmar parcial de 250'),receipt,
  'Replay não duplica alocação nem acerto') from bank_movements where label='first';
select is(public.read_payment_candidates(t.obligation_id)#>>'{data,obligation,openCents}','15000','Fila reflete saldo parcial confirmado')
  from bank_obligations t where t.label='partial';
select is(public.preview_bank_reconciliation(m.payload||jsonb_build_object('allocations',jsonb_build_array(pg_temp.bank_allocation('partial','16000'))))->>'ok',
  'false','Não aloca além do saldo nem além do movimento') from bank_movements m where m.label='second';
update bank_movements m set preview=public.preview_bank_reconciliation(m.payload) where m.label='second';
update bank_movements m set receipt=public.record_bank_reconciliation(m.payload,m.preview->'data',0,m.key,'Quitar saldo de 150')
  where m.label='second';
select is(receipt->>'ok','true','Segundo pagamento quita sem desconto fictício') from bank_movements where label='second';
select is((select sum(a.cents::bigint) from public.payment_allocations_read a join public.payments_read p on p.id=a.payment_id
    and p.version=a.payment_version and p.status='CONFIRMED' where a.obligation_id=o.obligation_id),40000::numeric,
  'CT-21: dois desembolsos somam exatamente 400') from bank_obligations o where o.label='partial';
select is(public.read_payment_candidates(t.obligation_id)->>'code','FORBIDDEN','Uma obrigação quitada deixa a fila de conciliação')
  from bank_obligations t where t.label='partial';

update bank_movements m set payload=jsonb_build_object('transactionId',m.id,'transactionVersion',1,'contributions',
  case when m.label='group' then '["54000","36000"]'::jsonb else '["80000","0"]'::jsonb end,
  'allocations',case when m.label='group' then jsonb_build_array(pg_temp.bank_allocation('group_a','40000'),pg_temp.bank_allocation('group_b','40000'))
    else jsonb_build_array(pg_temp.bank_allocation('exact_a','40000'),pg_temp.bank_allocation('exact_b','40000')) end)
where m.label in('group','exact');
update bank_movements m set preview=public.preview_bank_reconciliation(m.payload) where m.label in('group','exact');
select is(preview#>>'{data,pendingCents}','0','CT-22: saída de 800 cobre duas parcelas de 400 sem excedente') from bank_movements where label='exact';
select is(jsonb_build_array(preview#>'{data,pendingContributions}',preview#>'{data,credits}'),
  '[["6000","4000"],["8000","-8000"]]'::jsonb,'Saída de 900 conserva excedente por contribuinte e só gera acerto sobre 800')
  from bank_movements where label='group';
select is((select r->>'knownCents' from jsonb_array_elements(public.read_monthly_plan(date '2055-05-01')#>'{data,categories,rows}') r
  where r->>'id'=c.category::text),'392345','Projeção inicial inclui as despesas e tarifas avulsas uma vez') from bank_case c;
update bank_movements m set receipt=public.record_bank_reconciliation(m.payload,m.preview->'data',0,m.key,'Alocar duas parcelas explícitas')
  where m.label in('group','exact');
select is((select count(*) from bank_movements where label in('group','exact') and receipt->>'ok'='true'),2::bigint,
  'Agrupamentos confirmam um único pagamento por origem');
select is((select sum(p.pending_cents::bigint) from public.payment_contributions_read p where p.payment_id=(m.receipt#>>'{data,id}')::uuid
    and p.payment_version=1),10000::numeric,'Excedente permanece disponível na geração inicial') from bank_movements m where m.label='group';
select is((select r->>'knownCents' from jsonb_array_elements(public.read_monthly_plan(date '2055-05-01')#>'{data,categories,rows}') r
  where r->>'id'=c.category::text),'222345','Projeção mantém consumo das obrigações e despesa independente, sem duplicar pagamentos nem sobra') from bank_case c;
select is((select jsonb_build_array(r->>'availableCents',r->'lockedContributions')
  from jsonb_array_elements(public.read_payment_candidates(o.obligation_id,'EXPANDED',1,null,null,null,'group')#>'{data,rows}') r
  where r->>'id'=m.id::text),'["10000",["54000","36000"]]'::jsonb,
  'Busca oferece apenas os 100 restantes, com contribuições originais bloqueadas')
  from bank_movements m cross join bank_obligations o where m.label='group' and o.label='extra';
select is((select r->'lockedContributions'
  from jsonb_array_elements(public.read_payment_candidates(o.obligation_id,'EXPANDED',1,null,null,null,'ordinary')#>'{data,rows}') r
  where r->>'id'=m.id::text),'null'::jsonb,'Origem avulsa não restringe as contribuições')
  from bank_movements m cross join bank_obligations o where m.label='ordinary' and o.label='extra';
select is(public.reverse_payment((m.receipt#>>'{data,id}')::uuid,'2055-05-14',1,gen_random_uuid(),'Atalho legado de reversão')->>'code',
  'VALIDATION_ERROR','Reversão legada não alcança baixa bancária') from bank_movements m where m.label='group';
select is(public.preview_transaction_classification(jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,
  'records',jsonb_build_array(jsonb_build_object('id',m.id,'version',1,'purchase',null,'obligationId',null,'obligationVersion',null))))->>'ok',
  'false','Classificação não recria consumo sobre desembolso conciliado') from bank_movements m where m.label='group';

update bank_movements m set payload=jsonb_build_object('transactionId',m.id,'transactionVersion',1,'contributions','["54000","36000"]'::jsonb,
  'allocations',jsonb_build_array(pg_temp.bank_allocation('extra','10000')))
  where m.label='group';
update bank_movements m set preview=public.preview_bank_reconciliation(m.payload) where m.label='group';
select is(jsonb_build_array(preview#>'{data,pendingCents}',jsonb_array_length(preview#>'{data,allocations}'),preview#>'{data,credits}'),
  '["0",3,["9000","-9000"]]'::jsonb,'Reaplicação usa só o excedente e conserva as duas alocações originais no plano')
  from bank_movements where label='group';
select is((public.record_bank_reconciliation(m.payload,m.preview->'data',1,gen_random_uuid(),
  'Aplicar apenas a diferença restante')#>>'{data,id}')::uuid,(m.receipt#>>'{data,id}')::uuid,
  'Excedente aplica em nova geração do mesmo pagamento') from bank_movements m where m.label='group';
select is((select sum(a.cents::bigint) from public.payment_allocations_read a join public.payments_read p on p.id=a.payment_id
  and p.version=a.payment_version where p.id=(m.receipt#>>'{data,id}')::uuid),90000::numeric,
  'Geração ativa conserva exatamente os 900 da origem') from bank_movements m where m.label='group';
select is((select sum(s.cents::bigint) from public.settlement_postings_read s where s.payment_id=(m.receipt#>>'{data,id}')::uuid
  and s.member_id=c.actor_a),9000::numeric,'Inversos e nova aplicação preservam o acerto sem duplicá-lo')
  from bank_movements m cross join bank_case c where m.label='group';

reset role;
insert into bank_obligations(label,cents,period) select 'capacity_'||i,'1',date '2055-08-01' from generate_series(1,101) i;
set local role authenticated;
update bank_obligations o set commitment_id=(public.create_recurrence(jsonb_build_object(
  'description','Capacidade sintética '||o.label,'kind','FIXED','categoryId',c.category,'accountId',c.bank,
  'operationalPayerId',c.actor_a,'firstPeriod',o.period,'firstDueDate',o.period+14,'intervalMonths',1,'occurrenceCount',1,
  'regularCents',o.cents,'responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid
  from bank_case c where o.period=date '2055-08-01';
update bank_obligations o set obligation_id=(select r.id from public.obligations_read r where r.commitment_id=o.commitment_id)
  where o.period=date '2055-08-01';
update bank_movements m set payload=jsonb_build_object('transactionId',m.id,'transactionVersion',1,'contributions','["101","0"]'::jsonb,
  'allocations',(select jsonb_agg(pg_temp.bank_allocation('capacity_'||i,'1')) from generate_series(1,100) i))
  where m.label='capacity';
update bank_movements m set preview=public.preview_bank_reconciliation(m.payload) where m.label='capacity';
update bank_movements m set receipt=public.record_bank_reconciliation(m.payload,m.preview->'data',0,m.key,'Registrar cem destinos explícitos')
  where m.label='capacity';
select is(receipt->>'ok','true','Primeira geração aceita exatamente 100 destinos') from bank_movements where label='capacity';
select is(public.preview_bank_reconciliation(payload||jsonb_build_object('allocations',jsonb_build_array(pg_temp.bank_allocation('capacity_101','1'))))->>'code',
  'VALIDATION_ERROR','Excedente preserva o limite de 100 destinos na geração final') from bank_movements where label='capacity';

select is((select jsonb_array_length(public.read_payment_candidates(o.obligation_id,'EXPANDED',1,null,null,null,'group')#>'{data,rows}')),
  0,'Origem inteiramente aplicada sai da busca de outros alvos')
  from bank_obligations o where o.label='capacity_101';
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(public.preview_bank_reconciliation(m.payload)->>'code','FORBIDDEN','Outra família não lê prévia bancária')
  from bank_movements m where m.label='group';
reset role;
select lives_ok('set constraints all immediate','Gerações, contribuições, alocações e postings conservam o grafo no commit');
\endif
select * from finish();
rollback;
