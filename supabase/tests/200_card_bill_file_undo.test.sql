begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table file_case as select gen_random_uuid() as account,(select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') as actor,
 null::uuid as batch,null::uuid as movement,null::uuid as bill,null::jsonb as file_payload,null::jsonb as payload,null::jsonb as preview,null::jsonb as result;
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account,'11111111-1111-4111-8111-111111111111','Arquivo da fatura '||account,'CREDIT_CARD','INDIVIDUAL',actor from file_case;
update file_case set file_payload=jsonb_build_object('accountId',account,'accountVersion',1,'format','CSV','fileHash',repeat('f',64),'mappingHash',repeat('a',64),'fileBytes',100,'totalRows',1,'startOrdinal',1,
 'sourceAccountReference',null,'sourceAccountType',null,'currency','BRL','options','{"direction":{"mode":"SIGNED"}}'::jsonb,
 'rows','[{"ordinal":1,"externalId":null,"sourceDateRaw":"15/03/2058","dateSemantic":"CIVIL","civilDate":"2058-03-15","instant":null,"description":"Compra CSV da fatura","originalCents":"-1000","originalCurrency":"BRL","cents":"1000","direction":"OUT","status":"POSTED"}]'::jsonb);
grant select,update on file_case to authenticated,service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update file_case set result=public.commit_file_import_batch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',file_payload,file_payload,0,gen_random_uuid(),'Importar CSV sintético da fatura');
select is(result->>'ok','true','CSV real de teste ingressa no cartão') from file_case;
update file_case set batch=(result->'data'->>'batchId')::uuid;
reset role;
update file_case set movement=(select transaction_id from private.import_rows where batch_id=batch and ordinal=1);
update file_case set payload=jsonb_build_object('id',null,'accountId',account,'importedBillId',null,'closingDate',null,'dueDate',null,'totalCents','1000','removeItemIds','[]'::jsonb,
 'addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',movement,'transactionVersion',1)));
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update file_case set result=public.save_card_bill(payload,public.preview_card_bill(payload)->'data',0,gen_random_uuid(),'Agrupar compra importada de CSV');
select is(result->>'ok','true','Compra CSV entra na fatura') from file_case;
update file_case set bill=(result->'data'->>'id')::uuid;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update file_case set preview=public.preview_undo_file_import('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',batch);
select is(preview->'data'->'blocked'->>'code','VALIDATION_ERROR','Undo reconhece dependência da fatura') from file_case;
select is(public.undo_file_import('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',batch,preview->'data'->'approval',1,gen_random_uuid(),'Recusar undo antes da fatura')->>'code','VALIDATION_ERROR','Confirmação do undo respeita dependência') from file_case;
reset role;
select is((select import_undone_at from private.bank_transactions where id=c.movement),null::timestamptz,'Recusa não apaga nem desativa origem') from file_case c;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update file_case set payload=payload||jsonb_build_object('id',bill,'addItems','[]'::jsonb,'removeItemIds',(select jsonb_agg(id) from public.card_bill_items_read where bill_id=bill and removed_at is null));
select is(public.save_card_bill(payload,public.preview_card_bill(payload)->'data',1,gen_random_uuid(),'Remover agrupamento antes do undo')->>'ok','true','Desvinculação explícita é reversível e preserva histórico') from file_case;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update file_case set preview=public.preview_undo_file_import('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',batch);
select is(preview->'data'->'blocked','null'::jsonb,'Remoção libera undo da importação') from file_case;
select is(public.undo_file_import('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aal2',batch,preview->'data'->'approval',1,gen_random_uuid(),'Desfazer arquivo depois de remover agrupamento')->>'ok','true','Undo original continua funcionando') from file_case;
reset role;
select is((select count(*)::int from private.bank_transactions where id=c.movement),1,'Origem física permanece após undo') from file_case c;
select is((select count(*)::int from private.card_bill_items where bill_id=c.bill and removed_at is not null),1,'Histórico do vínculo permanece após undo') from file_case c;
select * from finish();
rollback;
