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
grant select,update on source_case to authenticated,service_role;
grant select on source_rows to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select to_jsonb(t)->>'transfer_needs_review' from public.transfer_transactions_read t where t.id=r.id),private.transfer_leg('11111111-1111-4111-8111-111111111111',r.id)->>'needsReview',r.name||': view e DTO da RPC compartilham autoridade de pendências') from source_rows r;
select is((private.transfer_leg('11111111-1111-4111-8111-111111111111',r.id)->>'needsReview')::boolean,r.name<>'healthy',r.name||': pendência específica da origem permanece distinta da elegibilidade') from source_rows r;
update source_case set transaction_id=(select id from source_rows where name='healthy');
update source_case set preview=public.preview_transfer_link(jsonb_build_object('id',null,'kind','OWN_TRANSFER','outgoing',jsonb_build_object('id',transaction_id,'version',1),'incoming',null,'fromMemberId',null,'toMemberId',null));
update source_case set result=public.save_transfer_link(jsonb_build_object('id',null,'kind','OWN_TRANSFER','outgoing',jsonb_build_object('id',transaction_id,'version',1),'incoming',null,'fromMemberId',null,'toMemberId',null),preview->'data',0,gen_random_uuid(),'Aceitar origem íntegra de transferência');
select is(result->>'ok','true','Origem íntegra pode ser vinculada') from source_case;
update source_case set link_id=(result->'data'->>'id')::uuid;
select is((select needs_review from public.transfer_links_read where id=c.link_id),false,'Vínculo íntegro não começa divergente') from source_case c;
reset role;
insert into public.period_closures(household_id,period,snapshot) values('11111111-1111-4111-8111-111111111111','2051-03-01','{}');
set local role authenticated;
select is((select needs_review from public.transfer_links_read where id=c.link_id),false,'Fechamento impede mutação sem transformar origem íntegra em divergente') from source_case c;
select is(public.preview_transfer_reversal(link_id,1)->>'code','PERIOD_CLOSED','Fechamento continua bloqueando reversão') from source_case;
reset role;
delete from public.period_closures where household_id='11111111-1111-4111-8111-111111111111' and period='2051-03-01';
update source_case set entry=jsonb_build_object('externalId','healthy','externalAccountId','transfer-source','accountType','BANK','sourceDateRaw','2051-03-15','dateSemantic','CIVIL','civilDate','2051-03-15','instant',null,
  'description','Descrição bancária atualizada','cents','1000','originalCents','-1000','originalCurrency','BRL','direction','OUT','status','POSTED','economicType','UNCLASSIFIED','providerUpdatedAt','2051-03-16T12:00:00Z');
update source_case set payload=jsonb_build_object('connectionId',connection_id,'aliasId',alias_id,'aliasVersion',1,'mode','mock','itemId',item_id,'connectorId',10,'isSandbox',true,
  'account',jsonb_build_object('externalId','transfer-source','itemId',item_id,'type','BANK','currency','BRL','balanceCents',null,'balanceDate',null,'providerUpdatedAt','2051-03-16T12:00:00Z'),'transactions',jsonb_build_array(entry),'bills','[]'::jsonb);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',payload,1,gen_random_uuid(),'Sync benigno após vínculo')->>'ok','true','Ingresso real atualiza descrição e status da origem vinculada') from source_case;
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select needs_review from public.transfer_links_read where id=c.link_id),false,'Descrição, PENDING→POSTED e versão nova não tornam vínculo divergente') from source_case c;
select is((select outgoing->>'status' from public.transfer_links_read where id=c.link_id),'POSTED','Estado bancário continua separado e visível') from source_case c;
update source_case set preview=public.preview_transfer_reversal(link_id,1);
select is(preview->'data'->'outgoing'->>'version','3','Reversão usa versão atual mesmo após sync benigno') from source_case;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.import_connection_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',jsonb_set(payload,'{transactions,0}',entry||'{"cents":"1200","originalCents":"-1200","providerUpdatedAt":"2051-03-17T12:00:00Z"}'),1,gen_random_uuid(),'Delta financeiro posterior ao vínculo')->'data'->>'review','1','Delta financeiro real abre revisão da origem sem apagar o vínculo') from source_case;
reset role;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select needs_review from public.transfer_links_read where id=c.link_id),true,'Pendência financeira posterior aparece no vínculo') from source_case c;
select is((select count(*)::int from public.transfer_links_read where id=c.link_id and cents='1000' and state='PENDING_COUNTERPART'),1,'Base aceita e operação continuam preservadas') from source_case c;
select is(public.reverse_transfer_link(link_id,preview->'data',1,gen_random_uuid(),'Prévia antiga não reverte origem alterada')->>'code','VERSION_CONFLICT','Prévia de reversão anterior ao delta não sobrescreve versão nova') from source_case;
reset role;
select * from finish();
rollback;
