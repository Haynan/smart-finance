begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

-- A segunda sessão muda somente a política da família sintética; cada comando é revertido em um sub-bloco.
create temp table authority_case as select
  '11111111-1111-4111-8111-111111111111'::uuid as household,
  (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') as actor,
  gen_random_uuid() as account,gen_random_uuid() as movement,gen_random_uuid() as reviewed,
  gen_random_uuid() as rule_id,gen_random_uuid() as application_id,
  (select shared_policy_version from public.households where id='11111111-1111-4111-8111-111111111111') as policy,
  'classification_authority_'||pg_backend_pid() as connection;
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version=c.policy
  from authority_case c where household_members.id=c.actor;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account,household,'Autoridade sintética '||account,'BANK','INDIVIDUAL',actor from authority_case;
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,reported_by,review_state,reviewed_by,reviewed_at)
  select movement,household,account,'2054-03-15','2054-03-15'::date,'Entrada sintética sob lock',100,'IN','UNCLASSIFIED',actor,'UNREVIEWED',null,null from authority_case
  union all select reviewed,household,account,'2054-03-15','2054-03-15'::date,'Entrada sintética já revisada',100,'IN','INCOME',actor,'CONFIRMED',actor,now() from authority_case;
create temp table authority_rule as select jsonb_build_object('name','Regra de autoridade sintética','priority',10,'mode','SUGGESTION','dateBasisConfirmed',false,
  'criteria',jsonb_build_object('description',null,'accountId',account,'counterpartyTransactionId',null,'minCents',null,'maxCents',null),
  'classification',jsonb_build_object('economicType','INCOME','categoryId',null,'operatorId',null,'policy',null)) as payload from authority_case;
insert into private.classification_rules(id,household_id,name,priority,mode,criteria,classification,date_basis_confirmed,created_by)
  select c.rule_id,c.household,r.payload->>'name',10,'SUGGESTION',r.payload->'criteria',r.payload->'classification',false,c.actor from authority_case c cross join authority_rule r;
insert into private.classification_rule_applications(id,household_id,transaction_id,rule_id,rule_version,state,reason_code,rule_snapshot,before_data,after_data,basis)
  select c.application_id,c.household,c.reviewed,c.rule_id,1,'APPLIED','APPLIED',r.payload,
  jsonb_build_object('economicType','UNCLASSIFIED','categoryId',null,'operatorId',null,'reviewState','UNREVIEWED','reviewedBy',null,'reviewedAt',null),
  private.classification_metadata(t),private.classification_basis(t)
  from authority_case c cross join authority_rule r join private.bank_transactions t on t.id=c.reviewed;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
create temp table authority_commands(label text,command text);
insert into authority_commands select 'classify_transactions',format('select public.classify_transactions(%L::jsonb,%L::jsonb,0,gen_random_uuid(),%L)',
  p.payload,public.preview_transaction_classification(p.payload)->'data','Classificar com autoridade atual')
  from authority_case c cross join lateral(select jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',c.movement,'version',1,'purchase',null,'obligationId',null,'obligationVersion',null)),
  'economicType','INCOME','categoryId',null,'operatorId',null) as payload) p;
insert into authority_commands select 'save_classification_rule',format('select public.save_classification_rule(%L::jsonb,0,gen_random_uuid(),%L)',payload,'Criar com autoridade atual') from authority_rule;
insert into authority_commands select 'set_classification_rule_active',format('select public.set_classification_rule_active(%L,false,1,gen_random_uuid(),%L)',rule_id,'Desativar com autoridade atual') from authority_case;
insert into authority_commands select 'apply_classification_rule',format('select public.apply_classification_rule(%L,%L::jsonb,%L::jsonb,1,gen_random_uuid(),%L)',
  c.rule_id,p.records,public.preview_classification_rule_application(c.rule_id,p.records)->'data','Aplicar com autoridade atual')
  from authority_case c cross join lateral(select jsonb_build_array(jsonb_build_object('id',c.movement,'version',1)) as records) p;
insert into authority_commands select 'undo_classification_rule_application',format('select public.undo_classification_rule_application(%L,%L::jsonb,1,gen_random_uuid(),%L)',
  application_id,public.preview_undo_classification_rule_application(application_id)->'data','Desfazer com autoridade atual') from authority_case;

select extensions.dblink_connect(connection,'host=supabase_db_smart-finance port=5432 dbname=postgres user=postgres password=postgres') from authority_case;
select extensions.dblink_exec(connection,$remote$
  create function pg_temp.wait_for_authority_lock(target integer) returns boolean language plpgsql as $$
  begin
    for attempt in 1..500 loop
      perform pg_stat_clear_snapshot();
      if exists(select 1 from pg_stat_activity where pid=target and wait_event_type='Lock' and pg_backend_pid()=any(pg_blocking_pids(pid))) then return true;end if;
      perform pg_sleep(0.01);
    end loop;
    return false;
  end;$$;
$remote$) from authority_case;

create function pg_temp.run_authority_race(command text) returns jsonb language plpgsql as $$
declare c authority_case;result jsonb;observed text;
begin
  select * into c from authority_case;
  perform extensions.dblink_exec(c.connection,'begin');
  perform extensions.dblink_exec(c.connection,format('update public.households set shared_policy_version=%L where id=%L',c.policy||'-revoked',c.household));
  perform extensions.dblink_send_query(c.connection,format('select pg_temp.wait_for_authority_lock(%s);commit',pg_backend_pid()));
  begin
    set local role authenticated;
    execute command into result;
    raise exception using errcode='P0099';
  exception when sqlstate 'P0099' then null;
    when others then result:=jsonb_build_object('unexpected',sqlstate);
  end;
  reset role;
  select status into observed from extensions.dblink_get_result(c.connection) as r(status text);
  perform * from extensions.dblink_get_result(c.connection) as r(status text);
  perform * from extensions.dblink_get_result(c.connection) as r(status text);
  perform extensions.dblink_exec(c.connection,format('update public.households set shared_policy_version=%L where id=%L',c.policy,c.household));
  return jsonb_build_object('lockObserved',observed='t','result',result);
exception when query_canceled or others then
  reset role;
  perform extensions.dblink_disconnect(c.connection);
  perform extensions.dblink_exec('host=supabase_db_smart-finance port=5432 dbname=postgres user=postgres password=postgres',
    format('update public.households set shared_policy_version=%L where id=%L',c.policy,c.household));
  raise;
end;$$;
create temp table authority_results as select label,pg_temp.run_authority_race(command) as result from authority_commands;
select is(result->>'lockObserved','true',label||': sessão realmente aguardou o lock administrativo') from authority_results;
select is(result->'result'->>'ok','false',label||': revogação não é relatada como sucesso') from authority_results;
select is(result->'result'->>'code','FORBIDDEN',label||': política revogada durante a espera impede a mutação') from authority_results;
select is((select shared_policy_version from public.households where id=c.household),c.policy,'Política original restaurada sem alterar outras famílias') from authority_case c;
select is((select version from private.bank_transactions where id=c.movement),1,'Comandos de prova não deixam classificação financeira') from authority_case c;
select is((select version from private.classification_rules where id=c.rule_id),1,'Comandos de prova não deixam alterações de regra') from authority_case c;
select extensions.dblink_disconnect(connection) from authority_case;
select * from finish();
rollback;
