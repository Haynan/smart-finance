begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();

select is(
  (select array_agg(format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))
     order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where p.prosecdef and n.nspname in('public','private')
     and not (coalesce(p.proconfig,'{}') @> array['search_path=""'])),
  null::text[],
  'Todos os definers da aplicação fixam search_path vazio'
);

create temp table service_ingress(signature regprocedure);
insert into service_ingress values
  ('public.receive_pluggy_event(text,text,text,text,text,text[],text,text,timestamptz)'),
  ('public.claim_sync_job(text,uuid)'),
  ('public.begin_daily_operation()'),
  ('public.finish_daily_operation(uuid,boolean)'),
  ('public.clean_operational_history(integer)'),
  ('public.finalize_financial_evidence(uuid,integer,text,uuid,text,uuid)'),
  ('public.claim_financial_evidence_cleanup(integer)'),
  ('public.finish_delete_financial_evidence(uuid,integer)');
select ok(
  has_function_privilege('service_role',signature,'execute')
  and not has_function_privilege('anon',signature,'execute')
  and not has_function_privilege('authenticated',signature,'execute'),
  format('Somente o serviço está autorizado a %s',signature)
) from service_ingress order by signature::text;

select ok(to_regprocedure('public.read_financial_export(jsonb,jsonb)') is null,
  'A RPC antiga de leitura direta não oferece atalho à admissão');
select ok(coalesce(has_function_privilege('authenticated',p.oid,'execute')
  and not has_function_privilege('anon',p.oid,'execute')
  and not has_function_privilege('service_role',p.oid,'execute'),false),
  'A reserva de exportação exige sessão humana autenticada')
from (select to_regprocedure('public.reserve_financial_export(jsonb,jsonb)')::oid oid) p;
select ok(coalesce(has_function_privilege('service_role',p.oid,'execute')
  and not has_function_privilege('anon',p.oid,'execute')
  and not has_function_privilege('authenticated',p.oid,'execute'),false),
  'Somente o serviço consome a reserva de exportação')
from (select to_regprocedure('public.read_reserved_financial_export(uuid,text,uuid)')::oid oid) p;
select ok(not has_function_privilege(role,signature,'execute'),
  format('%s não executa %s',role,signature))
from (values ('anon'),('authenticated'),('service_role')) roles(role)
cross join (values ('private.claim_sync_job_before_backup(text,uuid)'::regprocedure),
  ('private.backup_schema_version()'::regprocedure),
  ('private.financial_export_rows(uuid,text,date,date,text,text,date,text,integer)'::regprocedure),
  ('private.duplicate_actor()'::regprocedure)) functions(signature)
order by role,signature::text;
select ok(has_function_privilege('supabase_auth_admin','private.before_user_created(jsonb)','execute')
  and not has_function_privilege('authenticated','private.before_user_created(jsonb)','execute')
  and not has_function_privilege('anon','private.before_user_created(jsonb)','execute')
  and not has_function_privilege('service_role','private.before_user_created(jsonb)','execute'),
  'Hook de ingresso Auth fica restrito ao administrador de Auth');
select ok(coalesce(c.relrowsecurity
    and not has_table_privilege('anon',c.oid,'select,insert,update,delete')
    and not has_table_privilege('authenticated',c.oid,'select,insert,update,delete')
    and not has_table_privilege('service_role',c.oid,'select,insert,update,delete'),false),
  format('%s só é acessada indiretamente pela RPC autorizada',v.table_name))
from (values ('private.financial_export_rate_limits'),('private.financial_export_reservations')) v(table_name)
left join pg_class c on c.oid=to_regclass(v.table_name) order by v.table_name;
select is(private.backup_schema_version(),'202611190053','A série do backup identifica o novo esquema');
select * from finish();
rollback;
