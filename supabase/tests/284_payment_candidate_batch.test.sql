begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temp table candidate_scope as select
  gen_random_uuid() household,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'candidate-lab-a-'||gen_random_uuid()||'@example.test' email_a,
  'candidate-lab-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid member_a,gen_random_uuid() account,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() account_ref,gen_random_uuid() file_batch,
  null::uuid recurrence,null::uuid obligation,null::jsonb expanded,null::jsonb initial;
select private.initialize_household(household,'Prova de elegibilidade de candidatos',email_a,email_b) from candidate_scope;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from candidate_scope
union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from candidate_scope;
update candidate_scope f set member_a=m.id from public.household_members m where m.user_id=f.auth_a;
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
from public.households h join candidate_scope f on f.household=h.id where m.household_id=f.household;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select account,household,'Banco da prova de candidatos','BANK','INDIVIDUAL',member_a from candidate_scope;
insert into private.categories(id,household_id,name,kind)
select category,household,'Consumo de candidatos','CONSUMPTION' from candidate_scope;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
select connection,household,member_a,'A','mock',connection::text,10,true,'UPDATED' from candidate_scope;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
select account_ref,household,connection,account,'candidate-plain-lab' from candidate_scope;

create temp table candidate_movements as select gen_random_uuid() id, label, source, status, cents::bigint, proof, needs_revision
from (values ('posted','PLUGGY','POSTED',40000,true,false),('pending','PLUGGY','PENDING',40000,true,false),
  ('no-proof','PLUGGY','POSTED',40000,false,false),('review','PLUGGY','POSTED',40000,true,true),
  ('missing-origin','PLUGGY','POSTED',40000,true,false),('open-first','PLUGGY','POSTED',40000,true,false),
  ('open-second','PLUGGY','POSTED',40000,true,false),
  ('distant-amount','PLUGGY','POSTED',39999,true,false),('file','CSV','POSTED',40000,true,false),
  ('manual','MANUAL','POSTED',40000,false,false)) v(label,source,status,cents,proof,needs_revision);
insert into private.import_batches(id,household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,
  next_ordinal,currency,options,state,inserted,created_by)
select file_batch,household,account,'CSV',repeat('0',64),repeat('1',64),100,1,2,'BRL','{}','COMPLETE',1,member_a
from candidate_scope;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency,confirmed_by,confirmed_at,import_batch_id)
select m.id,f.household,f.account,m.source,'2047-04-15','2047-04-15','Transação sintética '||m.label,
  m.cents,'OUT','UNCLASSIFIED',m.status,f.member_a,-m.cents,'BRL',
  case when m.source='MANUAL' then f.member_a end,case when m.source='MANUAL' then now() end,
  case when m.source='CSV' then f.file_batch end
from candidate_scope f cross join candidate_movements m;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data,pending_revision,source_missing_at)
select f.household,f.account_ref,m.id::text,m.id,'{}',case when m.needs_revision then '{"review":true}'::jsonb end,
  case when m.label='missing-origin' then now() end
from candidate_scope f cross join candidate_movements m where m.source='PLUGGY' and m.proof;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
select f.household,f.account,least(a.id,b.id),greatest(a.id,b.id),'ATTRIBUTES'
from candidate_scope f cross join candidate_movements a cross join candidate_movements b
where a.label='open-first' and b.label='open-second';
insert into private.import_rows(household_id,batch_id,ordinal,transaction_id,data,outcome)
select f.household,f.file_batch,1,m.id,'{}','INSERTED' from candidate_scope f cross join candidate_movements m where m.source='CSV';

grant select,update on candidate_scope to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'role','authenticated','aal','aal2')::text,true) from candidate_scope;
set local role authenticated;
update candidate_scope f set recurrence=(public.create_recurrence(jsonb_build_object(
  'description','Alvo sintético da prova','kind','FIXED','categoryId',f.category,'accountId',f.account,'operationalPayerId',f.member_a,
  'firstPeriod','2047-04-01','firstDueDate','2047-04-15','intervalMonths',1,'occurrenceCount',1,'regularCents','40000',
  'responsibility',jsonb_build_object('mode','HALF')),gen_random_uuid())#>>'{data,id}')::uuid;
update candidate_scope f set obligation=(select o.id from public.obligations_read o where o.commitment_id=f.recurrence);
update candidate_scope f set expanded=public.read_payment_candidates(f.obligation,'EXPANDED',1,'2047-04-01','2047-04-30'),
  initial=public.read_payment_candidates(f.obligation,'INITIAL');
reset role;

select is((select jsonb_object_agg(j->>'id',j->'availableCents') from jsonb_array_elements(f.expanded#>'{data,rows}') j),
  (select jsonb_object_agg(e.id,e.available::text) from (
    select t.id,private.payment_match_available(t,f.obligation) available from private.bank_transactions t where t.household_id=f.household
  ) e where e.available is not null),
  'Busca em lote tem a disponibilidade idêntica ao guard canônico de cada origem') from candidate_scope f;
select is(expanded#>>'{data,total}','4','Origem simples válida, pendente e CSV são consideradas sem incluir revisões') from candidate_scope;
select is((select j->>'blockedReason' from jsonb_array_elements(f.expanded#>'{data,rows}') j
    join candidate_movements m on m.id=(j->>'id')::uuid and m.label='pending'),'NOT_POSTED',
  'Busca ampliada deixa agendamento visível e bloqueado') from candidate_scope f;
select is(initial#>>'{data,total}','2','Sem evidência aprovada, só dois valores exatos alcançam o limiar inicial')
from candidate_scope;
select ok((select bool_and((j->>'score')::integer=30 and (j->>'tied')::boolean)
  from jsonb_array_elements(f.initial#>'{data,rows}') j),
  'Empate e fatores continuam definidos pelo score canônico') from candidate_scope f;

create function pg_temp.batch_review(p_household uuid,p_period date) returns uuid[] language plpgsql as $$
declare result uuid[];
begin
  if to_regprocedure('private.period_transaction_review_ids(uuid,date)') is not null then
    execute 'select array_agg(id order by id) from private.period_transaction_review_ids($1,$2)' into result using p_household,p_period;
  end if;
  return result;
end;$$;
select is(pg_temp.batch_review(f.household,'2047-04-01'),
  (select array_agg(t.id order by t.id) from private.bank_transactions t where t.household_id=f.household
    and t.period='2047-04-01' and private.classification_origin_pending(t)),
  'Revisão em lote preserva a origem ausente, a revisão de fonte e o grupo de duplicidade ambíguo')
from candidate_scope f;
select ok(not has_function_privilege('anon','private.period_transaction_review_ids(uuid,date)','execute')
  and not has_function_privilege('authenticated','private.period_transaction_review_ids(uuid,date)','execute')
  and not has_function_privilege('service_role','private.period_transaction_review_ids(uuid,date)','execute'),
  'A leitura em lote permanece interna às RPCs que aplicam o escopo autorizado');
update private.external_transaction_refs r set pending_revision=null,source_missing_at=null
from candidate_scope f where r.household_id=f.household;
update private.duplicate_candidates d set state='DISTINCT'
from candidate_scope f where d.household_id=f.household;
select is(pg_temp.batch_review(f.household,'2047-04-01'),
  (select array_agg(t.id order by t.id) from private.bank_transactions t where t.household_id=f.household
    and t.period='2047-04-01' and private.classification_origin_pending(t)),
  'Resolver a revisão de fonte e distinguir a duplicidade remove somente as mesmas pendências')
from candidate_scope f;
select is(pg_temp.batch_review(f.household,'2047-04-01'),null::uuid[],
  'Nenhuma revisão permanece após remover as condições confirmadas') from candidate_scope f;

select * from finish();
rollback;
