begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','clean_operational_history',array['integer'],'US-11-01 limpeza operacional limitada');
create function pg_temp.clean(p_limit integer) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.clean_operational_history(integer)') is not null then return public.clean_operational_history(p_limit);end if;
  return null;
end;$$;

create temp table retention_case as select gen_random_uuid() household,gen_random_uuid() auth_a,
  'cleanup-a-'||gen_random_uuid()||'@example.test' email_a,null::uuid owner_member,
  gen_random_uuid() account,gen_random_uuid() connection,gen_random_uuid() external_item,gen_random_uuid() account_ref,
  gen_random_uuid() job,gen_random_uuid() operational_key,gen_random_uuid() financial_key;
select private.initialize_household(household,'Retenção sintética isolada',email_a,'cleanup-partner-'||gen_random_uuid()||'@example.test') from retention_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from retention_case;
update retention_case c set owner_member=(select m.id from public.household_members m where m.user_id=c.auth_a);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
from public.households h where m.household_id=h.id and h.id=(select household from retention_case);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select account,household,'Conta sintética para retenção','BANK','INDIVIDUAL',owner_member from retention_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
select connection,household,owner_member,'A','mock',external_item::text,17,true,'UPDATED' from retention_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
select account_ref,household,connection,account,'ref-sintetica-retencao' from retention_case;
insert into private.sync_jobs(id,household_id,connection_id,state,requested_generation,running_generation,completed_generation,
  lease_token,lease_until,last_completed_at,last_progress_at)
select job,household,connection,'RUNNING',2,2,1,gen_random_uuid(),now()+interval '2 minutes',
  now()-interval '40 days',now()-interval '39 days' from retention_case;
insert into private.sync_job_tasks(household_id,job_id,generation,ordinal,alias_id,alias_version,kind,
  resource_ids,cursor,cursor_history,seen_ids,complete)
select household,job,n,1,account_ref,1,'UPSERT_IDS',array['TRANSIENT_TASK'],jsonb_build_object('after','TRANSIENT_CURSOR'),
  array['TRANSIENT_CURSOR'],array['TRANSIENT_RESULT'],n=1
from retention_case cross join generate_series(1,2) n;
select exists(select from information_schema.columns where table_schema='private' and table_name='sync_job_tasks' and column_name='completed_at') as task_clock \gset
\if :task_clock
update private.sync_job_tasks t set completed_at=now()-interval '40 days'
from retention_case c where c.job=t.job_id and t.generation=1;
\endif
insert into private.webhook_receipts(household_id,connection_id,job_id,slot,event,event_id,resource_ids,account_external_id,created_at_from,fingerprint,generation,received_at)
select c.household,c.connection,c.job,'A','transactions/deleted',p.event_id,array['TRANSIENT_RECEIPT'],'TRANSIENT_ACCOUNT',
  now()-interval '45 days',repeat('d',64),p.generation,now()-interval '40 days'
from retention_case c cross join(values('done-identity'::text,1),(null::text,1),('incomplete-identity',2)) p(event_id,generation);
insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result,expires_at)
select household,owner_member,'commit_sync_batch',operational_key,repeat('b',64),'{"ok":true,"data":null}'::jsonb,now()-interval '1 day' from retention_case
union all select household,owner_member,'create_commitment',financial_key,repeat('c',64),'{"ok":true}'::jsonb,now()-interval '1 day' from retention_case;

create temp table file_archives as
select tag,gen_random_uuid() batch,gen_random_uuid() row_id,gen_random_uuid() txn,
  jsonb_build_object('ordinal',1,'externalId',null,'sourceDateRaw','01/01/2090','dateSemantic','CIVIL','civilDate','2090-01-01',
    'instant',null,'description','Compra sintética '||tag,'originalCents','-1001','originalCurrency','BRL',
    'cents','1001','direction','OUT','status','POSTED') normalized
from unnest(array['pristine','changed','second-origin','active','peer']) tag;
insert into private.import_batches(id,household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,
  currency,options,created_by,created_at,state,undone_at,next_ordinal,inserted,unchanged)
select a.batch,c.household,c.account,'CSV',md5(a.tag)||md5(a.tag),repeat('b',64),100,1,'BRL','{}',c.owner_member,now()-interval '50 days',
  case when a.tag in('active','peer') then 'COMPLETE' else 'UNDONE' end,
  case when a.tag not in('active','peer') then now()-interval '40 days' end,2,
  case when a.tag='peer' then 0 else 1 end,case when a.tag='peer' then 1 else 0 end
from file_archives a cross join retention_case c;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency,import_batch_id,import_undone_at,version)
select f.txn,c.household,c.account,'CSV','01/01/2090','2090-01-01',f.normalized->>'description',
  1001,'OUT','UNCLASSIFIED','POSTED',c.owner_member,-1001,'BRL',f.batch,
  case when f.tag<>'active' then now()-interval '40 days' end,case when f.tag='active' then 1 else 2 end
from file_archives f cross join retention_case c where f.tag<>'peer';
insert into private.import_rows(id,household_id,batch_id,ordinal,transaction_id,outcome,data,created_at)
select f.row_id,c.household,f.batch,1,case when f.tag='peer' then (select txn from file_archives where tag='second-origin') else f.txn end,
  case when f.tag='peer' then 'UNCHANGED' else 'INSERTED' end,
  case when f.tag='changed' then f.normalized||'{"description":"Proveniência distinta do lançamento final"}' else f.normalized end,
  now()-interval '50 days'
from file_archives f cross join retention_case c;
select ok(private.payment_statement_row(t),'Fixture comprova lançamento OFX/CSV para baixa futura')
from file_archives f join private.bank_transactions t on t.id=f.txn where f.tag='active';
grant select on retention_case,file_archives to service_role,authenticated;
select ok(not coalesce(has_function_privilege('authenticated',to_regprocedure('public.clean_operational_history(integer)'),'EXECUTE'),true),
  'Usuário não chama limpeza operacional');

select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(pg_temp.clean(0)->>'code','VALIDATION_ERROR','Limpeza rejeita limite inválido');
select is((q.result#>>'{data,removed}')::integer+(q.result#>>'{data,redacted}')::integer,
  1,'Passe unitário não ultrapassa o lote') from (select pg_temp.clean(1) result offset 0) q;
select is(pg_temp.clean(50)->>'ok','true','Limpeza conclui artefatos elegíveis restantes');
select is(pg_temp.clean(50)->'data','{"removed":0,"redacted":0}'::jsonb,'Repetição não duplica limpeza');
reset role;

select is((select count(*) from private.sync_jobs j join retention_case c on c.job=j.id and j.state='RUNNING'),1::bigint,
  'Job corrente e coordenador mantêm o checkpoint');
select is((select array_agg(t.generation order by t.generation) from private.sync_job_tasks t join retention_case c on c.job=t.job_id),
  array[2],'Somente tarefa concluída e antiga foi removida');
select is((select count(*) from private.webhook_receipts w join retention_case c on c.job=w.job_id and w.event_id is null),0::bigint,
  'Recibo antigo sem chave de reentrega foi removido');
select is((select jsonb_build_array(w.event_id,cardinality(w.resource_ids),w.account_external_id,w.fingerprint)
  from private.webhook_receipts w join retention_case c on c.job=w.job_id where w.event_id='done-identity'),
  '["done-identity",0,null,null]'::jsonb,'Recibo mantém só identidade operacional deduplicadora');
select is((select cardinality(w.resource_ids) from private.webhook_receipts w join retention_case c on c.job=w.job_id where w.event_id='incomplete-identity'),
  1,'Recebimento ainda não processado mantém detalhes');
select is((select array_agg(k.operation order by k.operation) from private.operation_keys k join retention_case c on c.household=k.household_id),
  array['create_commitment'],'Expira chave estritamente operacional e guarda idempotência financeira');
select is((select count(*) from private.import_rows r join file_archives f on f.row_id=r.id),5::bigint,
  'Todas identidades, ordinais, lotes e linhas de proveniência foram preservados');
select is((select jsonb_agg(f.tag order by f.tag) from private.import_rows r join file_archives f on f.row_id=r.id where r.data='{}'),
  '["pristine"]'::jsonb,'Só compacto quando terminal, sem dupla origem e mesmo conteúdo integral reconstruível');
select ok(private.payment_statement_row(t),'Limpeza não quebra prova ativa OFX/CSV')
from file_archives f join private.bank_transactions t on t.id=f.txn where f.tag='active';

select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.receive_pluggy_event('A','mock',c.external_item::text,'transactions/deleted','done-identity',array['TRANSIENT_RECEIPT'])
  #>>'{data,duplicate}','true','Reentrega antiga do evento deletado não recria processamento') from retention_case c;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from retention_case;
set local role authenticated;
select is((select r.data from public.import_rows_read r where r.id=f.row_id),f.normalized,
  'Detalhe histórico recompõe todo conteúdo original, sem omitir a linha') from file_archives f where f.tag='pristine';
reset role;
select * from finish();
rollback;
