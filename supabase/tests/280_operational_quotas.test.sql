begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.usage() returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_operational_status(integer)') is not null then return public.read_operational_status(1)#>'{data,usage}';end if;
  return null;
end;$$;

create temp table quota_case as select gen_random_uuid() household,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'quota-a-'||gen_random_uuid()||'@example.test' email_a,'quota-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid owner_member,gen_random_uuid() bank,gen_random_uuid() releasing,gen_random_uuid() evidence_key,gen_random_uuid() file_key,
  null::uuid obligation,null::jsonb body,null::jsonb evidence_receipt,null::jsonb file_body,null::jsonb file_receipt;
select private.initialize_household(household,'Quotas sintéticas isoladas',email_a,email_b) from quota_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from quota_case
union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from quota_case;
update quota_case c set owner_member=(select m.id from public.household_members m where m.user_id=c.auth_a);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
from public.households h where m.household_id=h.id and h.id=(select household from quota_case);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select bank,household,'Banco sintético de quota','BANK','INDIVIDUAL',owner_member from quota_case;
grant select,update on quota_case to authenticated,service_role;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from quota_case;
set local role authenticated;
update quota_case set body='{"description":"Compra sintética com comprovante","period":"2095-05-01","dueDate":"2095-05-13","total":"5000","components":[{"kind":"BASE","description":"Compra","cents":"5000","policy":{"mode":"HALF"}}]}';
update quota_case c set obligation=(public.create_commitment(c.body,public.preview_commitment(c.body)->'data',0,
  gen_random_uuid(),'Preparar destino do comprovante sintético')#>>'{data,id}')::uuid;
update quota_case c set body=jsonb_build_object('target',jsonb_build_object('kind','OBLIGATION','id',c.obligation),
  'name','comprovante.pdf','size',1,'type','application/pdf');
update quota_case c set evidence_receipt=public.reserve_financial_evidence(c.body,c.evidence_key);
select is(evidence_receipt->>'ok','true','Reserva com declaração de 1 byte é aceita com espaço disponível') from quota_case;
reset role;
insert into private.financial_evidence(household_id,target_kind,target_id,target_version,actor_id,file_name,mime_type,size_bytes,
  created_at,expires_at,upload_deadline)
select c.household,'OBLIGATION',c.obligation,1,c.owner_member,'synthetic-reservation-'||n||'.pdf','application/pdf',1,
  clock_timestamp(),clock_timestamp()+interval '24 hours',clock_timestamp()+interval '2 hours'
from quota_case c cross join generate_series(1,177) n;
insert into private.financial_evidence(household_id,target_kind,target_id,target_version,actor_id,file_name,mime_type,size_bytes,
  created_at,expires_at,upload_deadline,state,sha256,confirmed_at)
select c.household,'OBLIGATION',c.obligation,1,c.owner_member,'verified.pdf','application/pdf',5242880,
  now()-interval '3 hours',now()+interval '21 hours',now()-interval '1 hour','ACTIVE',repeat('d',64),now()
from quota_case c;
insert into private.financial_evidence(id,household_id,target_kind,target_id,target_version,actor_id,file_name,mime_type,size_bytes,
  created_at,expires_at,upload_deadline,state,version,delete_requested_at)
select c.releasing,c.household,'OBLIGATION',c.obligation,1,c.owner_member,'pending-delete.pdf','application/pdf',1,
  now()-interval '2 days',now()-interval '1 day',now()-interval '40 hours','DELETE_PENDING',2,now()-interval '8 hours'
from quota_case c;
set local role authenticated;
select is(jsonb_build_array(pg_temp.usage()->'attachmentBytes',pg_temp.usage()->'attachmentStoredBytes',pg_temp.usage()->'attachmentLimitBytes'),
  '[943718400,5242880,943718400]'::jsonb,'Guarda conta teto para reserva não verificada e mede armazenados por tamanho validado');
select is(public.reserve_financial_evidence(c.body,gen_random_uuid())->>'code','QUOTA_BLOCKED',
  'Sem capacidade de 5 MiB, nova reserva de 1 byte declarado é recusada') from quota_case c;
select is(public.reserve_financial_evidence(c.body,c.evidence_key),c.evidence_receipt,'Replay de reserva não consome capacidade extra') from quota_case c;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.finish_delete_financial_evidence(c.releasing,2)->>'ok','true','Finalizador comprova ausência do objeto') from quota_case c;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from quota_case;
set local role authenticated;
select is(public.reserve_financial_evidence(c.body,gen_random_uuid())->>'ok','true','Capacidade só volta após confirmar exclusão física') from quota_case c;
reset role;

insert into private.import_batches(household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,currency,options,created_by,created_at)
select c.household,c.bank,'CSV',repeat('7',64),repeat('b',64),100,10000,'BRL','{}',c.owner_member,now()-interval '2 months'
from quota_case c;
insert into private.import_batches(household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,currency,options,created_by,state,undone_at)
select c.household,c.bank,'CSV',repeat(n::text,64),repeat('b',64),100,case when n<5 then 10000 else 9998 end,'BRL','{}',c.owner_member,
  case when n=1 then 'UNDONE' else 'APPLYING' end,case when n=1 then now() end
from quota_case c cross join generate_series(1,5) n;
update quota_case c set file_body=jsonb_build_object('accountId',c.bank,'accountVersion',1,'format','CSV','fileHash',repeat('a',64),
  'mappingHash',repeat('b',64),'fileBytes',1000,'totalRows',2,'startOrdinal',1,'sourceAccountReference',null,'sourceAccountType',null,
  'currency','BRL','options','{"direction":{"mode":"SIGNED"}}'::jsonb,'rows',jsonb_build_array(jsonb_build_object(
    'ordinal',1,'externalId',null,'sourceDateRaw','01/01/2095','dateSemantic','CIVIL','civilDate','2095-01-01','instant',null,
    'description','Compra sintética em lote autorizado','originalCents','-1001','originalCurrency','BRL',
    'cents','1001','direction','OUT','status','POSTED')));
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update quota_case c set file_receipt=public.commit_file_import_batch(c.auth_a,'aal2',c.file_body,c.file_body,0,c.file_key,
  'Importar bloco inicial do arquivo sintético');
select is(file_receipt#>>'{data,state}','APPLYING','Lote iniciado carrega a capacidade das duas linhas declaradas') from quota_case;
select is(public.commit_file_import_batch(c.auth_a,'aal2',c.file_body,c.file_body,0,c.file_key,
  'Importar bloco inicial do arquivo sintético'),c.file_receipt,'Replay do bloco original permanece válido no limite') from quota_case c;
select is(public.commit_file_import_batch(c.auth_a,'aal2',c.file_body||jsonb_build_object('fileHash',repeat('c',64)),
  c.file_body||jsonb_build_object('fileHash',repeat('c',64)),0,gen_random_uuid(),'Tentar abrir arquivo sem capacidade')->>'code','QUOTA_BLOCKED',
  'Quota do mês bloqueia novo arquivo, contando reserva e lote desfeito no mesmo mês') from quota_case c;
update quota_case c set file_body=jsonb_set(jsonb_set(c.file_body,'{startOrdinal}','2'),'{rows,0,ordinal}','2');
select is(public.commit_file_import_batch(c.auth_a,'aal2',c.file_body,c.file_body,(c.file_receipt->>'version')::int,
  gen_random_uuid(),'Retomar o arquivo previamente reservado')#>>'{data,state}','COMPLETE','Retomada não cobra novamente as linhas')
from quota_case c;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from quota_case;
set local role authenticated;
select is(jsonb_build_array(pg_temp.usage()->'importRows',pg_temp.usage()->'importLimitRows'),'[50000,50000]'::jsonb,
  'Utilização é mensal, exclui período anterior e mantém reserva original');
reset role;
select * from finish();
rollback;
