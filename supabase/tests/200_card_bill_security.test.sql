begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
create temp table authority_case as select '11111111-1111-4111-8111-111111111111'::uuid as household,
 (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') as actor,gen_random_uuid() as account,
 (select shared_policy_version from public.households where id='11111111-1111-4111-8111-111111111111') as policy,'bill_authority_'||pg_backend_pid() as connection,
 null::jsonb as payload,null::jsonb as preview,null::uuid as bill;
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=c.policy from authority_case c where m.id=c.actor;
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account,household,'Segurança sintética '||account,'CREDIT_CARD','INDIVIDUAL',actor from authority_case;
update authority_case set payload=jsonb_build_object('id',null,'accountId',account,'importedBillId',null,'closingDate',null,'dueDate',null,'totalCents',null,'addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
grant select,update on authority_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select ok(not has_table_privilege('authenticated','private.card_bills','INSERT'),'Sem DML direto na fatura');
select ok(not has_table_privilege('authenticated','private.card_bill_items','UPDATE'),'Sem DML direto nos itens');
select ok(not has_function_privilege('authenticated','private.plan_card_bill(uuid,jsonb)','EXECUTE'),'Planejador privado não é RPC alternativa');
select ok(not has_function_privilege('anon','public.preview_card_bill(jsonb)','EXECUTE'),'Anon não consulta prévia');
select ok(not has_function_privilege('service_role','public.save_card_bill(jsonb,jsonb,integer,uuid,text)','EXECUTE'),'Serviço não confirma por conta própria');
update authority_case set preview=public.preview_card_bill(payload);
select is(preview->>'ok','true','Sessão AAL2 com aceite acessa prévia') from authority_case;
reset role;
-- Preparar a linha sem reter o lock da RPC que será disputado pela segunda sessão.
update authority_case set bill=gen_random_uuid();
insert into private.card_bills(id,household_id,account_id,confirmed_by) select bill,household,account,actor from authority_case;
set local role authenticated;
select is((select count(*)::int from public.card_bills_read where id=c.bill),1,'AAL2 autorizado lê a fatura persistida') from authority_case c;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is(public.preview_card_bill(payload)->>'code','MFA_REQUIRED','AAL1 recusado') from authority_case;
-- [MFA removido na 0054] select is(public.save_card_bill(payload,preview->'data',0,gen_random_uuid(),'MFA insuficiente')->>'code','MFA_REQUIRED','AAL1 não grava') from authority_case;
-- [MFA removido na 0054] select is((select count(*)::int from public.card_bill_transaction_candidates_read),0,'RLS financeiro também exige AAL2');
-- [MFA removido na 0054] select is((select count(*)::int from public.card_bills_read where id=c.bill),0,'AAL1 não lê a fatura persistida') from authority_case c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(public.preview_card_bill(payload)->>'code','FORBIDDEN','Outra família não consulta conta') from authority_case;
select is(public.save_card_bill(payload,preview->'data',0,gen_random_uuid(),'Outra família')->>'code','FORBIDDEN','Outra família não grava') from authority_case;
select is((select count(*)::int from public.card_bills_read where id=c.bill),0,'Outra família não lê a fatura persistida') from authority_case c;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
reset role;
update public.household_members set shared_policy_accepted_at=null,accepted_policy_version=null where id=(select actor from authority_case);
set local role authenticated;
select is(public.preview_card_bill(payload)->>'code','FORBIDDEN','Aceite revogado bloqueia prévia') from authority_case;
select is((select count(*)::int from public.card_bills_read where id=c.bill),0,'Aceite revogado não lê a fatura persistida') from authority_case c;
reset role;
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version=(select policy from authority_case) where id=(select actor from authority_case);
update public.household_members set active=false where id=(select actor from authority_case);
set local role authenticated;
select is(public.preview_card_bill(payload)->>'code','FORBIDDEN','Membership inativa não consulta prévia') from authority_case;
select is((select count(*)::int from public.card_bills_read where id=c.bill),0,'Membership inativa não lê fatura') from authority_case c;
reset role;
update public.household_members set active=true where id=(select actor from authority_case);
select throws_ok($$insert into private.card_bills(household_id,account_id,confirmed_by) select c.household,c.account,m.id from authority_case c cross join public.household_members m where m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'$$,'23503',null,'FK composta recusa confirmador de outra família');
select throws_ok($$insert into private.card_bill_items(household_id,bill_id,kind,description,cents,approved_basis,created_by) select c.household,c.bill,'ADJUSTMENT','Ajuste estrangeiro recusado',1,'{}',m.id from authority_case c cross join public.household_members m where m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'$$,'23503',null,'FK composta recusa autor de item de outra família');
select throws_ok($$delete from private.card_bills where id=(select bill from authority_case)$$,'23514',null,'Histórico da fatura não pode ser apagado');
select extensions.dblink_connect(connection,'host=supabase_db_smart-finance port=5432 dbname=postgres user=postgres password=postgres') from authority_case;
select extensions.dblink_exec(connection,$remote$
 create function pg_temp.wait_for_bill_lock(target integer) returns boolean language plpgsql as $$
 begin
 for attempt in 1..500 loop
 perform pg_stat_clear_snapshot();
 if exists(select 1 from pg_stat_activity where pid=target and wait_event_type='Lock' and pg_backend_pid()=any(pg_blocking_pids(pid))) then return true;end if;
 perform pg_sleep(0.01);end loop;return false;
 end;$$;
$remote$) from authority_case;
create function pg_temp.run_bill_race() returns jsonb language plpgsql as $$
declare c authority_case;result jsonb;observed text;
begin
 select * into c from authority_case;
 perform extensions.dblink_exec(c.connection,'begin');
 perform extensions.dblink_exec(c.connection,format('update public.households set shared_policy_version=%L where id=%L',c.policy||'-revoked',c.household));
 perform extensions.dblink_send_query(c.connection,format('select pg_temp.wait_for_bill_lock(%s);commit',pg_backend_pid()));
 begin
 set local role authenticated;
 result:=public.save_card_bill(c.payload,c.preview->'data',0,gen_random_uuid(),'Conferir após espera real do lock');
 raise exception using errcode='P0099';
 exception when sqlstate 'P0099' then null;when others then result:=jsonb_build_object('unexpected',sqlstate);end;
 reset role;
 select status into observed from extensions.dblink_get_result(c.connection) as r(status text);
 perform * from extensions.dblink_get_result(c.connection) as r(status text);
 perform * from extensions.dblink_get_result(c.connection) as r(status text);
 perform extensions.dblink_exec(c.connection,format('update public.households set shared_policy_version=%L where id=%L',c.policy,c.household));
 return jsonb_build_object('lockObserved',observed='t','result',result);
exception when query_canceled or others then
 reset role;
 perform extensions.dblink_disconnect(c.connection);
 perform extensions.dblink_exec('host=supabase_db_smart-finance port=5432 dbname=postgres user=postgres password=postgres',format('update public.households set shared_policy_version=%L where id=%L',c.policy,c.household));
 raise;
end;$$;
create temp table race_result as select pg_temp.run_bill_race() as result;
select is(result->>'lockObserved','true','Comando realmente esperou lock em outra sessão PostgreSQL') from race_result;
select is(result->'result'->>'code','FORBIDDEN','Revogação durante espera é revalidada depois do lock') from race_result;
select is((select count(*)::int from private.card_bills where account_id=c.account),1,'Revogação não deixou segunda fatura') from authority_case c;
select is((select shared_policy_version from public.households where id=c.household),c.policy,'Política original restaurada') from authority_case c;
select extensions.dblink_disconnect(connection) from authority_case;
select * from finish();
rollback;
