begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','read_operational_status',array['integer'],'US-11-01 dashboard do proprietário');
select has_function('public','confirm_operational_plan',array['text','boolean','integer','uuid','text'],'US-11-01 confirmação explícita do plano');
select has_function('public','begin_daily_operation',array[]::text[],'US-11-01 início persistido da rotina');
select has_function('public','finish_daily_operation',array['uuid','boolean'],'US-11-01 término persistido da rotina');

create function pg_temp.status(p_page integer default 1) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_operational_status(integer)') is not null then return public.read_operational_status(p_page);end if;
  return null;
end;$$;
create function pg_temp.plan(p_confirmed boolean,p_version integer,p_key uuid,p_reason text) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.confirm_operational_plan(text,boolean,integer,uuid,text)') is not null then
    return public.confirm_operational_plan('SUPABASE',p_confirmed,p_version,p_key,p_reason);end if;
  return null;
end;$$;
create function pg_temp.daily_start() returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.begin_daily_operation()') is not null then return public.begin_daily_operation();end if;
  return null;
end;$$;
create function pg_temp.daily_finish(p_id uuid,p_ok boolean) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.finish_daily_operation(uuid,boolean)') is not null then return public.finish_daily_operation(p_id,p_ok);end if;
  return null;
end;$$;

create temp table ops_case as select gen_random_uuid() household,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'ops-a-'||gen_random_uuid()||'@example.test' email_a,'ops-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid owner_member,gen_random_uuid() change_key,null::jsonb receipt,null::uuid first_run,null::uuid next_run;
select private.initialize_household(household,'Painel operacional sintético',email_a,email_b) from ops_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from ops_case
union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from ops_case;
update ops_case c set owner_member=(select m.id from public.household_members m where m.user_id=c.auth_a);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
from public.households h where h.id=m.household_id and (h.id=(select household from ops_case)
  or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
create temp table ops_jobs_fixture as select n,gen_random_uuid() id,gen_random_uuid() item_id from generate_series(1,25) n;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,connector_name,is_sandbox,provider_status,
  consent_expires_at,last_error_code,status)
select f.id,c.household,case when f.n=25 then (select m.id from public.household_members m where m.user_id=c.auth_b) else c.owner_member end,
  case when f.n=25 then 'B' else 'A' end,'mock',f.item_id::text,17,'RAW_PROVIDER_DETAIL_NEVER_PUBLIC',true,'UPDATED',
  case when f.n=24 then now()-interval '1 hour' end,case when f.n=24 then 'CONSENT_EXPIRED' end,
  case when f.n>=24 then 'ACTIVE' else 'PAUSED' end
from ops_jobs_fixture f cross join ops_case c;
insert into private.sync_jobs(household_id,connection_id,state,lease_token,lease_until,last_error_code,updated_at)
select c.household,f.id,case f.n when 22 then 'PENDING' when 23 then 'RUNNING' when 24 then 'RETRY' when 25 then 'BLOCKED' else 'COMPLETE' end,
  case when f.n=23 then gen_random_uuid() end,case when f.n=23 then now()+interval '1 minute' end,
  case f.n when 24 then 'CONSENT_EXPIRED' when 25 then 'RAW_SYNC_ERROR_DO_NOT_EXPOSE' end,now()+make_interval(secs=>f.n)
from ops_jobs_fixture f cross join ops_case c;
grant select,update on ops_case to authenticated,service_role;
grant select on ops_jobs_fixture to authenticated;

select to_regclass('private.daily_operation_state') is not null as ready \gset
\if :ready
delete from private.daily_operation_state;
\endif
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from ops_case;
set local role authenticated;
select is(pg_temp.status()#>'{data,jobs,counts}','{"PENDING":1,"RUNNING":1,"RETRY":1,"BLOCKED":1,"COMPLETE":21}'::jsonb,
  'Contagens dos 25 jobs são independentes da paginação');
select is(jsonb_build_array(jsonb_array_length(pg_temp.status()#>'{data,jobs,rows}'),
  jsonb_array_length(pg_temp.status(2)#>'{data,jobs,rows}'),pg_temp.status(2)#>'{data,jobs,total}'),
  '[20,5,25]'::jsonb,'Páginas dos jobs são limitadas a 20 com total completo');
select is(jsonb_build_array(jsonb_array_length(pg_temp.status()#>'{data,connections,rows}'),pg_temp.status()#>'{data,connections,total}'),
  '[20,25]'::jsonb,'Conexões devolvem até 20 linhas e total real');
select is(jsonb_build_array(pg_temp.status()#>'{data,connections,rows,0,status}',pg_temp.status()#>'{data,connections,rows,1,slot}',
  pg_temp.status()#>'{data,connections,rows,1,status}'),'["ACTIVE","B","ACTIVE"]'::jsonb,
  'Conexões ativas dos dois titulares aparecem antes de pausadas antigas');
select ok(pg_temp.status()::text not like '%RAW_%' and pg_temp.status()::text not like '%leaseToken%'
  and pg_temp.status()::text not like '%itemId%' and pg_temp.status()::text like '%CONSENT_EXPIRED%',
  'Erro redigido expõe código conhecido e nenhum detalhe cru ou token');
select is(pg_temp.status()#>'{data,usage,databaseBytes}','null'::jsonb,'Mais de uma família impede divulgar espaço global');
select is(pg_temp.status()#>>'{data,cron,state}','NEVER','Rotina ainda nunca iniciada não exibe sucesso');
select is((select count(*) from jsonb_array_elements(pg_temp.status()#>'{data,plans}') p
  where p->>'version'='0' and p->>'confirmed'='false' and p->'confirmedAt'='null'),4::bigint,'Quatro planos têm verificação independente');
update ops_case c set receipt=pg_temp.plan(true,0,c.change_key,'Conferência sintética do plano atual');
select is(jsonb_build_array(c.receipt->'version',c.receipt#>'{data,platform}',c.receipt#>'{data,confirmed}'),
  '[1,"SUPABASE",true]'::jsonb,'Confirmação manual atualiza plano sem consultar provedor') from ops_case c;
select is(pg_temp.plan(true,0,c.change_key,'Conferência sintética do plano atual'),c.receipt,'Repetir a mesma chave devolve recibo original') from ops_case c;
select is(pg_temp.plan(false,0,c.change_key,'Conferência sintética do plano atual')->>'code','IDEMPOTENCY_CONFLICT',
  'Mesma chave com conteúdo alterado é recusada') from ops_case c;
select is(pg_temp.plan(false,0,gen_random_uuid(),'Revisar com versão desatualizada')->>'code','VERSION_CONFLICT','CAS protege confirmação vigente');
select is(pg_temp.plan(false,1,gen_random_uuid(),'Registrar que precisa de nova revisão')#>'{data,confirmedAt}','null'::jsonb,
  'Encerrar confirmação explícita limpa data exibida');
select is((select count(*) from public.audit_events a where a.household_id=c.household and a.action='operation.plan'),2::bigint,
  'Cada mudança legítima tem auditoria sem duplicar replay') from ops_case c;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_b,'aal','aal2','role','authenticated')::text,true) from ops_case;
select is(pg_temp.status()->>'code','FORBIDDEN','Integrante sem papel de proprietário não lê painel');
select is(pg_temp.plan(true,0,gen_random_uuid(),'Tentar alterar plano como integrante')->>'code','FORBIDDEN','Integrante não confirma plano');
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from ops_case;
-- [MFA removido na 0054] select is(pg_temp.status()->>'code','MFA_REQUIRED','AAL1 não recebe status operacional');
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from jsonb_array_elements(pg_temp.status()#>'{data,jobs,rows}') j
  join ops_jobs_fixture f on f.id::text=j->>'connectionId'),0::bigint,'Outra família não recebe IDs de jobs');

reset role;
select ok(not coalesce(has_function_privilege('authenticated',to_regprocedure('public.begin_daily_operation()'),'EXECUTE'),true)
  and not coalesce(has_function_privilege('authenticated',to_regprocedure('public.finish_daily_operation(uuid,boolean)'),'EXECUTE'),true),
  'Heartbeat só pode ser escrito pelo serviço');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update ops_case set first_run=(pg_temp.daily_start()#>>'{data,runId}')::uuid;
select ok(first_run is not null,'O início grava uma identidade de execução antes do trabalho') from ops_case;
select is(pg_temp.daily_start()->>'code','VERSION_CONFLICT','Outro cron não se sobrepõe durante a janela ativa');
reset role;
\if :ready
update private.daily_operation_state set started_at=now()-interval '20 minutes';
\endif
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from ops_case;
set local role authenticated;
select is(pg_temp.status()#>>'{data,cron,state}','INTERRUPTED','Início sem conclusão fora da janela torna interrupção visível');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update ops_case set next_run=(pg_temp.daily_start()#>>'{data,runId}')::uuid;
select is(pg_temp.daily_finish(first_run,true)->>'code','VERSION_CONFLICT','Execução antiga não conclui a mais nova') from ops_case;
select is(pg_temp.daily_finish(next_run,false)#>>'{data,finished}','true','Conclusão parcial guarda checkpoint sem sucesso') from ops_case;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from ops_case;
set local role authenticated;
select is(jsonb_build_array(pg_temp.status()#>'{data,cron,state}',pg_temp.status()#>'{data,cron,lastSuccessAt}'),
  '["PARTIAL",null]'::jsonb,'Falha parcial mantém último sucesso indisponível');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
update ops_case set next_run=(pg_temp.daily_start()#>>'{data,runId}')::uuid;
select is(pg_temp.daily_finish(next_run,true)#>>'{data,finished}','true','Conclusão da rotina grava sucesso') from ops_case;
reset role;
\if :ready
update private.daily_operation_state set last_success_at=now()-interval '27 hours';
\endif
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from ops_case;
set local role authenticated;
select is(pg_temp.status()#>>'{data,cron,state}','OVERDUE','Primeira rotina diária perdida aparece após 26 horas');
reset role;
select * from finish();
rollback;
