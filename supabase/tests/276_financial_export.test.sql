begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','reserve_financial_export',array['jsonb','jsonb'],'Exportação filtrada e paginada passa por admissão');

-- Apenas a fixture coordena as duas sessões da exportação.
create function pg_temp.export(p_filters jsonb,p_cursor jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare claims text:=current_setting('request.jwt.claims');admission jsonb;result jsonb;
begin
  admission:=public.reserve_financial_export(p_filters,p_cursor);
  if not coalesce((admission->>'ok')::boolean,false) then return admission;end if;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  result:=public.read_reserved_financial_export((claims::jsonb->>'sub')::uuid,claims::jsonb->>'aal',
    (admission#>>'{data,reservationId}')::uuid);
  perform set_config('request.jwt.claims',claims,true);
  return result;
end;$$;

create temp table export_case as select gen_random_uuid() household_id,gen_random_uuid() outsider_household,gen_random_uuid() owner_auth,
  gen_random_uuid() outsider_auth,'csv-a-'||gen_random_uuid()||'@example.test' owner_email,
  'csv-b-'||gen_random_uuid()||'@example.test' outsider_email,null::uuid owner_member,null::uuid outsider_member,
  gen_random_uuid() bank,gen_random_uuid() outsider_bank,gen_random_uuid() outsider_movement,
  '{
    "dataset":"TRANSACTIONS","from":"2073-01-01","to":"2073-02-01","origin":"PLUGGY","status":"POSTED"
  }'::jsonb filters,null::jsonb first_page,null::jsonb second_page,null::jsonb third_page,null::jsonb changed_page;
select private.initialize_household(household_id,'Exportação sintética',owner_email,'csv-partner-'||gen_random_uuid()||'@example.test') from export_case;
select private.initialize_household(outsider_household,'Segunda família de exportação',outsider_email,'csv-other-'||gen_random_uuid()||'@example.test') from export_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select owner_auth,owner_email,now(),'{"provider":"google"}'::jsonb from export_case
union all select outsider_auth,outsider_email,now(),'{"provider":"google"}'::jsonb from export_case;
update export_case c set owner_member=(select m.id from public.household_members m where m.user_id=c.owner_auth),
  outsider_member=(select m.id from public.household_members m where m.user_id=c.outsider_auth);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
from public.households h cross join export_case c where m.household_id=h.id and m.id in(c.owner_member,c.outsider_member);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select bank,household_id,'Banco sintético para CSV','BANK','INDIVIDUAL',owner_member from export_case
union all select outsider_bank,outsider_household,'Banco de outra família','BANK','INDIVIDUAL',outsider_member from export_case;
create temp table exported_fixture as select n,md5('export-2073-synthetic-'||n)::uuid id,
  case when n<=100 then date '2073-01-17' when n<=107 then date '2073-02-28' else date '2073-03-01' end movement_date
from generate_series(1,108) n;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency,confirmed_by,confirmed_at)
select f.id,c.household_id,c.bank,'PLUGGY','RAW_PROVIDER_PAYLOAD_MUST_NOT_LEAK',f.movement_date,
  'Compra sintética para exportar #'||f.n,f.n,'OUT','EXPENSE','POSTED',c.owner_member,-f.n,'BRL',null::uuid,null::timestamptz
from exported_fixture f cross join export_case c
union all
select gen_random_uuid(),c.household_id,c.bank,x.origin,'RAW_OUTSIDE_FILTER',date '2073-02-20',
  'Movimento de filtro não correspondente',25,'OUT','EXPENSE',x.status,c.owner_member,-25,'BRL',
  case when x.origin='MANUAL' then c.owner_member end,case when x.origin='MANUAL' then now() end
from export_case c cross join(values('PLUGGY','PENDING'),('MANUAL','POSTED')) x(origin,status)
union all
select c.outsider_movement,c.outsider_household,c.outsider_bank,'PLUGGY','RAW_OTHER_FAMILY',date '2073-02-25',
  'Movimento sintético de outra família',300,'OUT','EXPENSE','POSTED',c.outsider_member,-300,'BRL',null,null from export_case c;
grant select,update on export_case to authenticated;
grant select on exported_fixture to authenticated;

select set_config('request.jwt.claims',jsonb_build_object('sub',owner_auth,'aal','aal2','role','authenticated')::text,true) from export_case;
set local role authenticated;
update export_case c set first_page=pg_temp.export(c.filters)->'data';
update export_case c set second_page=pg_temp.export(c.filters,c.first_page->'next')->'data';
update export_case c set third_page=pg_temp.export(c.filters,c.second_page->'next')->'data';
select is(jsonb_build_array(jsonb_array_length(first_page->'rows'),jsonb_array_length(second_page->'rows'),
    jsonb_array_length(third_page->'rows'),first_page#>'{source,total}',second_page->'source',third_page#>'{source,total}',third_page->'next'),
  '[50,50,7,107,null,107,null]'::jsonb,'CT-50: 50/50/7 com digest apenas na primeira e última página') from export_case;
select matches(first_page#>>'{source,stamp}','^[0-9a-f]{64}$','Selagem usa SHA-256 textual') from export_case;
select is(first_page->'source',third_page->'source','As duas pontas comprovam a mesma seleção estável') from export_case;
select is((select md5(jsonb_agg(j.row->>0 order by j.n)::text)
  from jsonb_array_elements((c.first_page->'rows')||(c.second_page->'rows')||(c.third_page->'rows')) with ordinality j(row,n)),
  (select md5(jsonb_agg(f.id::text order by f.movement_date,f.id)::text) from exported_fixture f where f.n<=107),
  'Mesmo dia em duas páginas conserva todos IDs em ordem sem repetir ou omitir') from export_case c;
select ok((select bool_and(jsonb_array_length(r)=13 and r->>5='PLUGGY' and r->>6='POSTED' and jsonb_typeof(r->9)='string')
  from jsonb_array_elements(c.first_page->'rows') r),'Colunas seguem ordem acordada, com tipo textual para centavos') from export_case c;
select ok(c.first_page::text not like '%RAW_PROVIDER_PAYLOAD%','Resposta desconsidera origem crua sensível') from export_case c;
select is(pg_temp.export(c.filters||'{"origin":"ONE_OFF"}')->>'code','VALIDATION_ERROR','Allowlist recusa origem de outro dataset') from export_case c;
select is(pg_temp.export(c.filters||'{"status":"CONFIRMED"}')->>'code','VALIDATION_ERROR','Allowlist recusa situação de outro dataset') from export_case c;
select is(pg_temp.export(c.filters||'{"from":"2073-02-02"}')->>'code','VALIDATION_ERROR','Competência exige dia 01') from export_case c;
select is(pg_temp.export(c.filters||'{"timezone":"UTC"}')->>'code','VALIDATION_ERROR','Campos inesperados não ampliam a seleção') from export_case c;
select is(pg_temp.export(c.filters,'{"date":"2073-02-31","key":"00000000-0000-4000-9000-000000000001"}')->>'code',
  'VALIDATION_ERROR','Cursor recusa data civil que não existe') from export_case c;
select is(pg_temp.export(c.filters,'{"date":"2073-02-01","key":"incompatível"}')->>'code','VALIDATION_ERROR','Cursor recusa a chave de tipo errado')
from export_case c;
reset role;
update private.bank_transactions t set original_description='Alteração fora da seleção',version=version+1
from exported_fixture f where t.id=f.id and f.n=108;
set local role authenticated;
select is(pg_temp.export(c.filters)#>'{data,source}',c.first_page->'source','Mudança fora do filtro não invalida a seleção') from export_case c;
reset role;
update private.bank_transactions t set original_description='Alteração do primeiro lote durante exportação',version=version+1
from exported_fixture f where t.id=f.id and f.n=1;
set local role authenticated;
update export_case c set changed_page=pg_temp.export(c.filters,c.second_page->'next')->'data';
select is(changed_page#>>'{source,total}','107','Atualização preserva a contagem do filtro') from export_case;
select isnt(changed_page#>>'{source,stamp}',first_page#>>'{source,stamp}',
  'Edição no primeiro lote reprova o digest no fim mesmo sem mudança na contagem') from export_case;
select is(changed_page->'rows',third_page->'rows','A última página em si permanece igual nesta edição concorrente') from export_case;

select set_config('request.jwt.claims',jsonb_build_object('sub',outsider_auth,'aal','aal2','role','authenticated')::text,true) from export_case;
select is(pg_temp.export(c.filters)#>>'{data,source,total}','1','Outra família exporta exclusivamente seu próprio movimento') from export_case c;
select is(pg_temp.export(c.filters)#>>'{data,rows,0,4}','Movimento sintético de outra família',
  'Filtro de outra família não revela linhas nem IDs da primeira') from export_case c;
select is(pg_temp.export(c.filters||'{"status":"PENDING"}')#>>'{data,source,stamp}',
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  'Seleção vazia sela a string vazia em SHA-256') from export_case c;
reset role;
update private.bank_transactions t set original_description='Nota "ação"'||chr(92)||chr(9)||chr(10)||chr(1)||'🙂'
from export_case c where t.id=c.outsider_movement;
set local role authenticated;
select is(pg_temp.export(c.filters)#>>'{data,source,stamp}',encode(extensions.digest(format(
  $line$["%s","1","2073-02-25","2073-02-01","Nota \"ação\"\\\t\n\u0001🙂","PLUGGY","POSTED","OUT","EXPENSE","300","BRL","%s",null]$line$,
  c.outsider_movement,c.outsider_bank),'sha256'),'hex'),
  'Digest corresponde ao JSON compacto consumido no cliente, com aspas, Unicode, controles e null')
from export_case c;
select set_config('request.jwt.claims',jsonb_build_object('sub',owner_auth,'aal','aal1','role','authenticated')::text,true) from export_case;
-- [MFA removido na 0054] select is(pg_temp.export(c.filters)->>'code','MFA_REQUIRED','AAL1 não gera nenhum lote') from export_case c;
reset role;
select ok(not coalesce(has_function_privilege('anon',to_regprocedure('public.reserve_financial_export(jsonb,jsonb)'),'EXECUTE'),true),
  'Sem sessão, EXECUTE é negado antes de sair qualquer informação');
select is((select count(*) from private.operation_keys k cross join export_case c where k.household_id=c.household_id),
  0::bigint,'Exportação e cancelamento são leituras sem chaves de operação');
select * from finish();
rollback;
