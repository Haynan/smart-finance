begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','list_cash_loan_receipts',array['date','integer'],'US-09-01: seleção elegível de recebimentos');
select has_view('public','cash_loan_installments_read','US-09-01: parcelas de desembolso');
select has_view('public','third_parties_read','US-09-01: credores no escopo familiar');
select to_regprocedure('public.create_cash_loan(jsonb,jsonb,integer,uuid,text)') is not null as loan_ready \gset
\if :loan_ready
create temp table loan_case as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'bank-a-'||gen_random_uuid()||'@example.test' email_a,'bank-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref,gen_random_uuid() cash;
select private.initialize_household(household_id,'Empréstimos sintéticos isolados',email_a,email_b) from loan_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from loan_case
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from loan_case;
update loan_case c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from loan_case)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético para quitação','BANK','INDIVIDUAL',actor_a from loan_case;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select cash,household_id,'Espécie sintética para recebimento','CASH','INDIVIDUAL',actor_a from loan_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Despesa sintética para quitação','CONSUMPTION' from loan_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from loan_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'bank-synthetic-reconciliation' from loan_case;

create temp table loan_sources(label text primary key,id uuid default gen_random_uuid(),batch uuid,amount bigint,day date,
  payload jsonb,preview jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into loan_sources(label,batch,amount,day) values
  ('file',gen_random_uuid(),5000,date '2055-05-14'),('changed',null,7000,date '2055-05-15'),
  ('closed',null,8000,date '2055-08-15'),('cash',null,2200,date '2055-05-16'),('pending',null,2300,date '2055-05-16');
insert into private.import_batches(id,household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,next_ordinal,source_account_type,
  currency,options,state,inserted,created_by)
  select s.batch,c.household_id,c.bank,'OFX',repeat('3',64),repeat('4',64),1000,1,2,'BANK','BRL','{}','COMPLETE',1,c.actor_a
  from loan_sources s cross join loan_case c where s.batch is not null;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency,import_batch_id,file_fitid)
  select s.id,c.household_id,c.bank,case when s.batch is not null then 'OFX' else 'PLUGGY' end,
    s.day::text,s.day,'Entrada sintética de guarda '||s.label,s.amount,'IN','UNCLASSIFIED','POSTED',c.actor_a,s.amount,'BRL',s.batch,
    case when s.batch is not null then 'fixture-loan-257' end
  from loan_sources s cross join loan_case c where s.label not in('cash','pending');
insert into private.import_rows(household_id,batch_id,ordinal,transaction_id,external_id,outcome,data)
  select c.household_id,s.batch,1,s.id,'fixture-loan-257','INSERTED','{}'
    from loan_sources s cross join loan_case c where s.batch is not null;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,s.id::text,s.id,'{}' from loan_sources s cross join loan_case c where s.label in('changed','closed');
insert into public.period_closures(household_id,period,snapshot)
  select c.household_id,v.period,'{}' from loan_case c cross join(values(date '2055-08-01'),(date '2055-10-01')) v(period);
grant select,update on loan_sources,loan_case to authenticated,service_role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from loan_case;
set local role authenticated;
update loan_sources s set id=(public.record_manual_entry(jsonb_build_object(
  'accountId',case when s.label='cash' then c.cash else c.bank end,'date',s.day,'direction','IN','cents',s.amount::text,
  'description','Entrada manual sintética '||s.label,'economicType','LOAN_RECEIPT','payerId',null,'operatorId',null,
  'categoryId',null,'obligationId',null),0,gen_random_uuid(),'Informar recebimento provisório')#>>'{data,id}')::uuid
  from loan_case c where s.label in('cash','pending');
update loan_sources s set payload=jsonb_build_object('description','Empréstimo sintético guardado '||s.label,
  'creditor',jsonb_build_object('kind','NEW','name','Credor sintético guardado '||s.label),'contractDate','2055-05-14',
  'principalCents',s.amount::text,'chargesCents','0','totalToRepayCents',s.amount::text,'forgiveness',null,'firstDueDate','2055-11-30',
  'installmentCount',1,'responsibility','{"mode":"HALF"}'::jsonb,
  'receipt',jsonb_build_object('kind','NEW','transactionId',s.id,'transactionVersion',1,'confirmCash',s.label in('cash','pending')));
select is((select r.v->>'requiresCashConfirmation' from jsonb_array_elements(public.list_cash_loan_receipts(date '2055-05-01')#>'{data,rows}') r(v)
  where r.v->>'id'=s.id::text),'true','Seletor sinaliza confirmação humana exclusivamente para espécie manual pendente')
  from loan_sources s where s.label='cash';
select is((select count(*) from jsonb_array_elements(public.list_cash_loan_receipts(date '2055-05-01')#>'{data,rows}') r(v)
  where r.v->>'id'=s.id::text),0::bigint,'Seletor exclui entrada bancária manual pendente') from loan_sources s where s.label='pending';
select is(public.preview_cash_loan(s.payload)->>'code','VALIDATION_ERROR','Banco pendente não é promovido como espécie')
  from loan_sources s where s.label='pending';
select is(public.preview_cash_loan(jsonb_set(s.payload,'{receipt,confirmCash}','false'))->>'code','VALIDATION_ERROR',
  'Espécie pendente exige confirmação explícita') from loan_sources s where s.label='cash';
select is(public.preview_cash_loan(jsonb_set(s.payload,'{receipt,confirmCash}','true'))->>'code','VALIDATION_ERROR',
  'Confirmação em espécie não é aplicada ao extrato importado') from loan_sources s where s.label='file';
select is(public.preview_cash_loan(s.payload)->>'code','PERIOD_CLOSED','Recebimento em mês fechado permanece imutável')
  from loan_sources s where s.label='closed';
select is(public.preview_cash_loan(s.payload||'{"firstDueDate":"2055-10-31"}')->>'code','PERIOD_CLOSED','Agenda não gera nova parcela em período fechado')
  from loan_sources s where s.label='file';
select is(public.preview_cash_loan(s.payload||'{"principalCents":"5001","totalToRepayCents":"5001"}')->>'code','VALIDATION_ERROR',
  'Principal informado deve corresponder exatamente à entrada selecionada') from loan_sources s where s.label='file';
update loan_sources s set preview=public.preview_cash_loan(s.payload)->'data' where s.label in('cash','file','changed');
select is((select t.status from public.review_transactions_read t where t.id=s.id),'PENDING','Prévia não confirma entrada manual')
  from loan_sources s where s.label='cash';
reset role;
update private.external_transaction_refs r set pending_revision='{"cents":"7100"}'
  from loan_sources s where r.transaction_id=s.id and s.label='changed';
set local role authenticated;
select is(public.create_cash_loan(s.payload,s.preview,0,s.key,'Tentar aprovar prova em revisão')->>'ok','false',
  'Mudança na origem entre prévia e gravação impede reserva') from loan_sources s where s.label='changed';
update loan_sources s set receipt=public.create_cash_loan(s.payload,s.preview,0,s.key,'Aprovar dívida com origem selecionada')
  where s.label in('cash','file');
select is((select count(*) from loan_sources s where s.receipt->>'ok'='true'),2::bigint,'OFX e espécie confirmada criam dívidas separadas');
select is((select jsonb_build_array(t.status,t.economic_type,t.version,t.cents,t.source) from public.review_transactions_read t where t.id=s.id),
  '["POSTED","LOAN_RECEIPT",2,"2200","MANUAL"]'::jsonb,'Confirmação em espécie usa mesma entrada e versão auditada')
  from loan_sources s where s.label='cash';
select is(public.preview_cash_loan(jsonb_set(s.payload,'{receipt,transactionVersion}','2')->'creditor')->>'code',
  'VALIDATION_ERROR','Payload fora do contrato é recusado') from loan_sources s where s.label='file';
select is(public.preview_cash_loan(jsonb_set(s.payload,'{receipt,transactionVersion}','2'))->>'code','VALIDATION_ERROR',
  'Entrada vinculada é exclusiva mesmo sob chave e versão novas') from loan_sources s where s.label='file';
select is(public.preview_transaction_classification(jsonb_build_object('economicType','INCOME','categoryId',null,'operatorId',null,
  'records',jsonb_build_array(jsonb_build_object('id',s.id,'version',2,'purchase',null,'obligationId',null,'obligationVersion',null))))->>'code',
  'VALIDATION_ERROR','Entrada vinculada não pode voltar a renda pela revisão manual') from loan_sources s where s.label='file';
select is(public.record_manual_entry(jsonb_build_object('accountId',c.cash,'date','2055-11-30','direction','OUT','cents','1',
  'description','Saída genérica para dívida sintética','economicType','EXPENSE','payerId',c.actor_a,'operatorId',null,
  'categoryId',c.category,'obligationId',i.obligation_id),0,gen_random_uuid(),'Tentar classificar devolução como consumo')->>'code',
  'VALIDATION_ERROR','Parcela de empréstimo não aceita despesa nem baixa genérica')
  from loan_sources s cross join loan_case c join public.cash_loan_installments_read i on i.household_id=c.household_id
    and i.loan_id=(s.receipt#>>'{data,id}')::uuid where s.label='file';
select is((select count(*) from public.audit_events e where e.entity_id=(s.receipt#>>'{data,id}')::uuid and e.action='cash_loan.create'
  and e.changes#>>'{after,payload,receipt,confirmCash}'='true'),1::bigint,
  'Auditoria conserva o consentimento explícito para a confirmação de espécie') from loan_sources s where s.label='cash';
reset role;

create temp table loan_merge as select c.household_id,c.bank,c.actor_a,s.id canonical,s.amount,s.day,gen_random_uuid() shadow,
  null::uuid candidate,null::jsonb request from loan_case c cross join loan_sources s where s.label='file';
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select shadow,household_id,bank,'PLUGGY',day::text,day,'Origem sintética semelhante',amount,'IN',
    'UNCLASSIFIED','POSTED',actor_a,amount,'BRL' from loan_merge;
with candidates as (insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
  select household_id,bank,least(canonical,shadow),greatest(canonical,shadow),'ATTRIBUTES' from loan_merge returning id)
update loan_merge set candidate=candidates.id from candidates;
update loan_merge m set request=jsonb_build_object('candidateId',m.candidate,'canonicalId',m.canonical,
  'first',jsonb_build_object('id',a.id,'version',a.version),'second',jsonb_build_object('id',b.id,'version',b.version),
  'effectiveFirst',jsonb_build_object('id',a.id,'version',a.version),'effectiveSecond',jsonb_build_object('id',b.id,'version',b.version))
  from private.bank_transactions a,private.bank_transactions b where a.id=least(m.canonical,m.shadow) and b.id=greatest(m.canonical,m.shadow);
grant select on loan_merge to authenticated;
set local role authenticated;
select matches(public.preview_duplicate_merge(request)#>>'{data,blocked,reason}','empréstimo','Mesclagem não oculta a origem da dívida')
  from loan_merge;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(public.preview_cash_loan(s.payload)->>'code','FORBIDDEN','Outra família não acessa entrada ou credor') from loan_sources s where s.label='file';
select is((select count(*) from public.cash_loans_read l where l.household_id=c.household_id),0::bigint,'RLS não expõe dívida de família externa')
  from loan_case c;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from loan_case;
-- [MFA removido na 0054] select is(public.preview_cash_loan(s.payload)->>'code','MFA_REQUIRED','AAL1 não lê prévia financeira')
-- [MFA removido na 0054]   from loan_sources s where s.label='file';
reset role;

select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select matches(public.preview_undo_file_import(c.auth_a,'aal2',s.batch)#>>'{data,blocked,reason}','empréstimo',
  'Serviço não desfaz arquivo que sustenta um recebimento vinculado')
  from loan_sources s cross join loan_case c where s.label='file';
reset role;
select ok(not has_function_privilege('anon','public.create_cash_loan(jsonb,jsonb,integer,uuid,text)','EXECUTE')
  and not has_function_privilege('service_role','public.create_cash_loan(jsonb,jsonb,integer,uuid,text)','EXECUTE')
  and not has_table_privilege('authenticated','private.debt_terms','INSERT'),'Apenas membro autorizado por RPC registra empréstimo');
select lives_ok('set constraints all immediate','Guardas conservam vínculos, composição e rateio');
\endif
select * from finish();
rollback;
