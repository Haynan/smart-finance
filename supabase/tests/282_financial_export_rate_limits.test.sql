begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_table('private','financial_export_rate_limits','O limite de exportação é persistido fora da API');
select has_table('private','financial_export_reservations','A admissão registra uma reserva descartável antes do cálculo');
create temp table export_quota_fixture as
select gen_random_uuid() household_id,gen_random_uuid() other_household,gen_random_uuid() unaccepted_household,
  gen_random_uuid() auth_a,gen_random_uuid() auth_b,gen_random_uuid() auth_other,gen_random_uuid() auth_unaccepted,
  'quota-a-'||gen_random_uuid()||'@example.test' email_a,
  'quota-b-'||gen_random_uuid()||'@example.test' email_b,
  'quota-other-'||gen_random_uuid()||'@example.test' email_other,
  'quota-unaccepted-'||gen_random_uuid()||'@example.test' email_unaccepted,
  null::uuid member_a,gen_random_uuid() account,
  '{"dataset":"TRANSACTIONS","from":"2078-01-01","to":"2078-01-01","origin":"PLUGGY","status":"POSTED"}'::jsonb filters,
  '{"date":"2078-01-01","key":"00000000-0000-4000-9000-000000000001"}'::jsonb middle_cursor,
  '{"date":"2078-01-31","key":"00000000-0000-4000-9000-000000000001"}'::jsonb final_cursor,
  null::jsonb reply;
select private.initialize_household(household_id,'Cota sintética de exportação',email_a,email_b) from export_quota_fixture;
select private.initialize_household(other_household,'Outra família de cota',email_other,'quota-unused-'||gen_random_uuid()||'@example.test') from export_quota_fixture;
select private.initialize_household(unaccepted_household,'Família sem aceite',email_unaccepted,'quota-unused-'||gen_random_uuid()||'@example.test') from export_quota_fixture;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select a.id,a.email,now(),'{"provider":"google"}' from export_quota_fixture f
cross join lateral (values (f.auth_a,f.email_a),(f.auth_b,f.email_b),(f.auth_other,f.email_other),(f.auth_unaccepted,f.email_unaccepted)) a(id,email);
update export_quota_fixture f set member_a=m.id from public.household_members m where m.user_id=f.auth_a;
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
from public.households h cross join export_quota_fixture f where m.household_id=h.id and m.user_id in(f.auth_a,f.auth_b,f.auth_other);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select account,household_id,'Conta sintética de cota','BANK','INDIVIDUAL',member_a from export_quota_fixture;
insert into private.bank_transactions(household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency)
select f.household_id,f.account,'PLUGGY','2078-01-15','2078-01-15','Movimento sintético de cota #'||n,
  n,'OUT','EXPENSE','POSTED',f.member_a,-n,'BRL'
from export_quota_fixture f cross join generate_series(1,55) n;
grant select,update on export_quota_fixture to authenticated,service_role;

create function pg_temp.reserve_export(p_filters jsonb,p_cursor jsonb default null) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.reserve_financial_export(jsonb,jsonb)') is not null then
    return public.reserve_financial_export(p_filters,p_cursor);
  end if;
  return '{}'::jsonb;
end;$$;

create function pg_temp.consume_export(p_user uuid,p_admission jsonb,p_aal text default 'aal2') returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_reserved_financial_export(uuid,text,uuid)') is not null then
    return public.read_reserved_financial_export(p_user,p_aal,(p_admission#>>'{data,reservationId}')::uuid);
  end if;
  return '{}'::jsonb;
end;$$;

create function pg_temp.quota_counters(p_household uuid,p_actor uuid) returns jsonb language plpgsql as $$
declare counters jsonb;
begin
  if to_regclass('private.financial_export_rate_limits') is not null then
    execute 'select jsonb_build_array(pages,hashes) from private.financial_export_rate_limits where household_id=$1 and actor_id=$2'
      into counters using p_household,p_actor;
  end if;
  return counters;
end;
$$;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
-- [MFA removido na 0054] select is(pg_temp.reserve_export(filters)->>'code','MFA_REQUIRED','RPC direta de admissão exige AAL2') from export_quota_fixture;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_unaccepted,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
select is(pg_temp.reserve_export(filters)->>'code','FORBIDDEN','AAL2 sem aceite vigente não habilita CSV') from export_quota_fixture;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
select is(pg_temp.reserve_export(filters||'{"status":"CONFIRMED"}')->>'code','VALIDATION_ERROR','Filtro inválido não conta') from export_quota_fixture;
select is(pg_temp.reserve_export(filters,'{"date":"2078-02-01","key":"00000000-0000-4000-9000-000000000001"}')->>'code',
  'VALIDATION_ERROR','Cursor fora da seleção não conta') from export_quota_fixture;
select is(count(distinct r.reply#>>'{data,reservationId}'),24::bigint,
  'As primeiras 24 admissões com hash completo criam reservas distintas sem fazer o cálculo')
from export_quota_fixture f cross join lateral (
  select pg_temp.reserve_export(f.filters) reply from generate_series(1,24) n
) r;
update export_quota_fixture set reply=pg_temp.reserve_export(filters);
select is(reply->>'code','RATE_LIMITED','O primeiro lote após 24 selos é recusado') from export_quota_fixture;
select ok(case when reply->>'retryAfterSeconds'~'^[0-9]+$' then
  (reply->>'retryAfterSeconds')::integer between 1 and 3600 else false end,
  'O prazo de repetição é um inteiro positivo até o fim da janela') from export_quota_fixture;
select is(pg_temp.reserve_export(filters,final_cursor)->>'code','RATE_LIMITED',
  'Cursor válido apontando para a última página também exige o hash e não contorna o limite') from export_quota_fixture;
update export_quota_fixture set reply=pg_temp.reserve_export(filters,middle_cursor);
select is(reply->'data',jsonb_build_object('reservationId',reply#>'{data,reservationId}'),
  'Admissão devolve somente ID opaco, sem linha nem digest') from export_quota_fixture;
reset role;
select is(pg_temp.quota_counters(household_id,member_a),'[27,24]'::jsonb,
  'Rejeições de autorização/validação não debitam; chamadas válidas registram a página antes do hash') from export_quota_fixture;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(pg_temp.consume_export(auth_b,reply)->>'code','VERSION_CONFLICT','Outro integrante não consome a reserva') from export_quota_fixture;
select is(pg_temp.consume_export(auth_other,reply)->>'code','VERSION_CONFLICT','Outra família não consome a reserva') from export_quota_fixture;
-- [MFA removido na 0054] select is(pg_temp.consume_export(auth_a,reply,'aal1')->>'code','MFA_REQUIRED','O serviço precisa atestar AAL2') from export_quota_fixture;
select is(pg_temp.consume_export(auth_unaccepted,reply)->>'code','FORBIDDEN','O serviço revalida aceite vigente') from export_quota_fixture;
select is((select jsonb_build_array(r->'ok',jsonb_array_length(r#>'{data,rows}'),r#>'{data,source}')
  from (select pg_temp.consume_export(f.auth_a,f.reply) r) x),
  '[true,50,null]'::jsonb,'Página do meio é consumida sem hash mesmo quando esgotado') from export_quota_fixture f;
select is(pg_temp.consume_export(auth_a,reply)->>'code','VERSION_CONFLICT','O segundo consumo do mesmo ID não gera outra página') from export_quota_fixture;
reset role;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
update export_quota_fixture set reply=pg_temp.reserve_export(filters,middle_cursor);
reset role;
update private.bank_transactions t set status='PENDING' from export_quota_fixture f
where t.household_id=f.household_id and t.cents<=6;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(pg_temp.consume_export(auth_a,reply)->>'code','VERSION_CONFLICT',
  'Página que virou a última não calcula SHA sem admissão correspondente') from export_quota_fixture;
select is(pg_temp.consume_export(auth_a,reply)->>'code','VERSION_CONFLICT','A reserva insuficiente já foi consumida') from export_quota_fixture;
reset role;
update private.bank_transactions t set status='POSTED' from export_quota_fixture f
where t.household_id=f.household_id and t.cents<=6;

do $$
begin
  if to_regclass('private.financial_export_rate_limits') is not null then
    update private.financial_export_rate_limits q set pages=2399
      where q.household_id=(select household_id from export_quota_fixture);
  end if;
end;$$;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
select is(pg_temp.reserve_export(filters,middle_cursor)->>'ok','true','A página válida número 2.400 é atendida') from export_quota_fixture;
select is(pg_temp.reserve_export(filters,middle_cursor)->>'code','RATE_LIMITED',
  'A página 2.401 é recusada mesmo sem digest') from export_quota_fixture;
reset role;
select is(pg_temp.quota_counters(household_id,member_a),'[2400,24]'::jsonb,'Limite saturado não cresce') from export_quota_fixture;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_b,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
select is(pg_temp.reserve_export(filters)->>'ok','true','O outro integrante tem sua própria janela de exportação') from export_quota_fixture;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_other,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
update export_quota_fixture set reply=pg_temp.reserve_export(filters);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(pg_temp.consume_export(auth_other,reply)#>>'{data,source,total}','0','Família distinta mantém cota própria e não recebe movimentos alheios') from export_quota_fixture;
reset role;

do $$
begin
  if to_regclass('private.financial_export_rate_limits') is not null then
    update private.financial_export_rate_limits q set window_started_at=date_trunc('hour',clock_timestamp(),'UTC')-interval '1 hour'
      where q.household_id=(select household_id from export_quota_fixture) and q.actor_id=(select member_a from export_quota_fixture);
  end if;
end;$$;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
update export_quota_fixture set reply=pg_temp.reserve_export(filters);
select is(reply->>'ok','true','Fim da janela libera nova exportação') from export_quota_fixture;
reset role;
select is(pg_temp.quota_counters(household_id,member_a),'[1,1]'::jsonb,'A nova janela reaproveita a linha do integrante') from export_quota_fixture;
savepoint canceled_reader;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select pg_temp.consume_export(auth_a,reply) is not null as used from export_quota_fixture;
rollback to savepoint canceled_reader;
select is(pg_temp.quota_counters(household_id,member_a),'[1,1]'::jsonb,
  'Abortar a transação de leitura não desfaz a admissão já registrada') from export_quota_fixture;
do $$
begin
  if to_regclass('private.financial_export_reservations') is not null then
    update private.financial_export_reservations r set expires_at=clock_timestamp()-interval '1 second'
      where r.id=(select (reply#>>'{data,reservationId}')::uuid from export_quota_fixture);
  end if;
end;$$;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(pg_temp.consume_export(auth_a,reply)->>'code','VERSION_CONFLICT','Reserva expirada não autoriza leitura') from export_quota_fixture;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from export_quota_fixture;
set local role authenticated;
update export_quota_fixture set reply=pg_temp.reserve_export(filters);
reset role;
update public.household_members m set shared_policy_accepted_at=null,accepted_policy_version=null
from export_quota_fixture f where m.id=f.member_a;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(pg_temp.consume_export(auth_a,reply)->>'code','FORBIDDEN',
  'Revogação do aceite entre admissão e leitura invalida a exportação') from export_quota_fixture;
reset role;
select is((select count(*) from private.bank_transactions t where t.household_id=f.household_id),55::bigint,
  'A cota não cria ou retira movimentos do histórico') from export_quota_fixture f;
select * from finish();
rollback;
