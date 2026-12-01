begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table source_case(a uuid,account_id uuid default gen_random_uuid(),connection_id uuid default gen_random_uuid(),item_id uuid default gen_random_uuid(),alias_id uuid default gen_random_uuid(),batch_id uuid default gen_random_uuid(),
  transaction_id uuid,link_id uuid,payload jsonb,entry jsonb,result jsonb,preview jsonb);
insert into source_case(a) select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,'11111111-1111-4111-8111-111111111111','Origem bilateral '||account_id,'BANK','INDIVIDUAL',a from source_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status) select connection_id,'11111111-1111-4111-8111-111111111111',a,'A','mock',item_id,10,true,'UPDATED' from source_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id) select alias_id,'11111111-1111-4111-8111-111111111111',connection_id,account_id,'transfer-source' from source_case;
create temp table source_rows(name text,id uuid default gen_random_uuid());
insert into source_rows(name) values('healthy'),('duplicate'),('duplicate-peer'),('missing'),('external-review'),('file-review');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
  select r.id,'11111111-1111-4111-8111-111111111111',c.account_id,'PLUGGY','2051-03-15','2051-03-15','Origem de transferência '||r.name,1000,'OUT','UNCLASSIFIED','PENDING',c.a,-1000,'BRL' from source_rows r cross join source_case c;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data,pending_revision,source_missing_at)
  select '11111111-1111-4111-8111-111111111111',c.alias_id,r.name,r.id,'{}',case when r.name='external-review' then '{}'::jsonb end,case when r.name='missing' then now() end
    from source_rows r cross join source_case c where r.name in('healthy','missing','external-review');
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
  select '11111111-1111-4111-8111-111111111111',c.account_id,least(a.id,b.id),greatest(a.id,b.id),'ATTRIBUTES' from source_case c cross join source_rows a cross join source_rows b where a.name='duplicate' and b.name='duplicate-peer';
insert into private.import_batches(id,household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,next_ordinal,currency,options,state,review,created_by)
  select batch_id,'11111111-1111-4111-8111-111111111111',account_id,'CSV',repeat('d',64),repeat('e',64),10,1,2,'BRL','{}','COMPLETE',1,a from source_case;
update private.bank_transactions set source='CSV',import_batch_id=(select batch_id from source_case) where id=(select id from source_rows where name='file-review');
insert into private.import_rows(household_id,batch_id,ordinal,transaction_id,outcome,data,pending_revision)
  select '11111111-1111-4111-8111-111111111111',c.batch_id,1,r.id,'REVIEW','{}','{"cents":"1200"}' from source_case c cross join source_rows r where r.name='file-review';

select is(private.classification_origin_pending(t),r.name<>'healthy',
  'Conserva resultado de origem sintética: '||r.name)
from source_rows r join private.bank_transactions t on t.id=r.id order by r.name;
update private.import_rows i set outcome='UNCHANGED',pending_revision=null
from source_rows r where r.id=i.transaction_id and r.name='file-review';
update private.bank_transactions t set import_undone_at=now()
from source_rows r where r.id=t.id and r.name='file-review';
select is(private.classification_origin_pending(t),true,'Origem sozinha desfeita permanece impedida')
from source_rows r join private.bank_transactions t on t.id=r.id where r.name='file-review';
update private.bank_transactions t set cents=null
from source_rows r where r.id=t.id and r.name='healthy';
select is(private.classification_origin_pending(t),true,'Origem sem valor conhecido permanece impedida')
from source_rows r join private.bank_transactions t on t.id=r.id where r.name='healthy';
update private.bank_transactions t set cents=0
from source_rows r where r.id=t.id and r.name='healthy';
select is(private.classification_origin_pending(t),true,'Origem sem valor positivo permanece impedida')
from source_rows r join private.bank_transactions t on t.id=r.id where r.name='healthy';

update private.duplicate_candidates d set state='DISTINCT',version=2
from source_rows a,source_rows b where a.name='duplicate' and b.name='duplicate-peer'
  and d.first_transaction_id=least(a.id,b.id) and d.second_transaction_id=greatest(a.id,b.id);
select is(private.classification_origin_pending(t),false,'Candidato já distinto não inventa pendência')
from source_rows r join private.bank_transactions t on t.id=r.id where r.name='duplicate';
update private.duplicate_candidates d set state='OPEN',version=3
from source_rows a,source_rows b where a.name='duplicate' and b.name='duplicate-peer'
  and d.first_transaction_id=least(a.id,b.id) and d.second_transaction_id=greatest(a.id,b.id);
insert into private.transaction_duplicate_merges(household_id,candidate_id,canonical_id,shadow_id,
  approved_preview,canonical_basis,shadow_basis,created_by,reason)
select d.household_id,d.id,a.id,b.id,'{}',private.transfer_basis(d.household_id,a.id),private.transfer_basis(d.household_id,b.id),
  c.a,'Agrupar somente evidências sintéticas para equivalência'
from source_case c cross join source_rows a cross join source_rows b
join private.duplicate_candidates d on d.account_id=c.account_id
  and d.first_transaction_id=least(a.id,b.id) and d.second_transaction_id=greatest(a.id,b.id)
where a.name='duplicate' and b.name='duplicate-peer';
select is(private.classification_origin_pending(t),false,'Mescla vigente íntegra permite revisão encerrada: '||r.name)
from source_rows r join private.bank_transactions t on t.id=r.id where r.name in('duplicate','duplicate-peer') order by r.name;
update private.bank_transactions t set civil_date=civil_date+1
from source_rows r where r.id=t.id and r.name='duplicate-peer';
select is(private.classification_origin_pending(t),true,'Desvio físico na prova do alias reabre revisão: '||r.name)
from source_rows r join private.bank_transactions t on t.id=r.id where r.name in('duplicate','duplicate-peer') order by r.name;

select * from finish();
rollback;
