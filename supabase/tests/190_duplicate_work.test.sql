begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','preview_duplicate_merge',array['jsonb'],'US-05-04: associação explícita exige prévia');
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table merge_case(a uuid,account_id uuid default gen_random_uuid(),canonical uuid default gen_random_uuid(),shadow uuid default gen_random_uuid(),third uuid default gen_random_uuid(),candidate uuid,other_candidate uuid,merge_id uuid,payload jsonb,preview jsonb,result jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into merge_case(a) select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,'11111111-1111-4111-8111-111111111111','Sobreposição sintética '||account_id,'BANK','INDIVIDUAL',a from merge_case;
create temp table workload_ids(n int,id uuid default gen_random_uuid());
insert into workload_ids(n) select generate_series(1,1050);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by)
 select w.id,'11111111-1111-4111-8111-111111111111',c.account_id,'MANUAL','2056-04-15','2056-04-15',case when n<=50 then 'Página alvo ' else 'Candidatura não relacionada ' end||n,1000,'OUT','UNCLASSIFIED','PENDING',c.a from workload_ids w cross join merge_case c;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
 select '11111111-1111-4111-8111-111111111111',c.account_id,least(a.id,b.id),greatest(a.id,b.id),'ATTRIBUTES' from workload_ids a join workload_ids b on b.n=a.n+1 cross join merge_case c where a.n>50 and a.n%2=1;
-- Associações ativas externas à página tornam a prova independente de seed limpo/E2E anteriores.
grant select on merge_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
do $$declare d private.duplicate_candidates;payload jsonb;preview jsonb;result jsonb;begin
 for d in select * from private.duplicate_candidates where account_id=(select account_id from merge_case) order by id limit 8 loop
  payload:=jsonb_build_object('candidateId',d.id,'first',jsonb_build_object('id',d.first_transaction_id,'version',1),'second',jsonb_build_object('id',d.second_transaction_id,'version',1),
   'effectiveFirst',jsonb_build_object('id',d.first_transaction_id,'version',1),'effectiveSecond',jsonb_build_object('id',d.second_transaction_id,'version',1),'canonicalId',d.first_transaction_id);
  preview:=public.preview_duplicate_merge(payload);
  result:=public.merge_duplicate_transactions(payload,preview->'data',1,gen_random_uuid(),'Associação sintética externa à página medida');
  if result->>'ok' is distinct from 'true' then raise exception 'Fixture de associações externas recusada';end if;
 end loop;
end$$;
reset role;
set local track_functions='all';
create temp table duplicate_work(before_calls bigint,calls bigint,seen int,pending int,before_authorizations bigint,authorizations bigint,counterparties int,before_counterparty_calls bigint,counterparty_calls bigint);
insert into duplicate_work default values;
grant select,update on duplicate_work to authenticated;
grant select on workload_ids to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update duplicate_work set before_calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.effective_transaction_id(uuid,uuid)'::regprocedure),0),before_authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0);
update duplicate_work set seen=(select count(*) from private.identity_group('11111111-1111-4111-8111-111111111111',(select id from workload_ids where n=1)));
update duplicate_work set calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.effective_transaction_id(uuid,uuid)'::regprocedure),0)-before_calls;
update duplicate_work set authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0)-before_authorizations;
select is(authorizations,0::bigint,format('Grupo sem associação não reautoriza associações alheias: %s',authorizations)) from duplicate_work;
select is(seen,1,'Grupo não relacionado às associações ativas mantém uma identidade física') from duplicate_work;
select is(calls,1::bigint,format('Resolver grupo exige uma resolução canônica, independentemente das associações externas: %s',calls)) from duplicate_work;
update duplicate_work set before_authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0);
update duplicate_work set counterparties=(private.effective_counterparty('11111111-1111-4111-8111-111111111111',(select id from workload_ids where n=1)) is not null)::int;
update duplicate_work set authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0)-before_authorizations;
select is(counterparties,0,'Origem unitária sem documento não inventa contraparte efetiva') from duplicate_work;
select is(authorizations,1::bigint,format('Contraparte de grupo unitário autoriza somente sua origem física, sem reautorizar a família: %s',authorizations)) from duplicate_work;
update duplicate_work set before_calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.duplicate_effective_state(private.duplicate_candidates)'::regprocedure),0),before_counterparty_calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.effective_counterparty(uuid,uuid)'::regprocedure),0);
update duplicate_work set (seen,pending,counterparties)=(select count(*)::int,count(*) filter(where needs_review)::int,count(*) filter(where has_counterparty)::int from(select id,needs_review,has_counterparty from public.review_transactions_read where description like 'Página alvo %' and period='2056-04-01' order by id limit 50) page);
update duplicate_work set calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.duplicate_effective_state(private.duplicate_candidates)'::regprocedure),0)-before_calls;
update duplicate_work set counterparty_calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.effective_counterparty(uuid,uuid)'::regprocedure),0)-before_counterparty_calls;
select is(seen,50,'Página autenticada lê cinquenta movimentos com quinhentos candidatos físicos na família') from duplicate_work;
select is(pending,0,'Candidatos não relacionados não causam pendência na página') from duplicate_work;
select is(counterparties,0,'Página projeta a ausência de contraparte das cinquenta origens sem documento') from duplicate_work;
select is(counterparty_calls,seen::bigint,format('Projeção real de has_counterparty: %s consultas para %s linhas',counterparty_calls,seen)) from duplicate_work;
select is(calls,0::bigint,format('Trabalho localizado: %s avaliações de candidatos externos ao grupo',calls)) from duplicate_work;
reset role;
insert into workload_ids(n) select generate_series(1051,1100);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by)
 select w.id,'11111111-1111-4111-8111-111111111111',c.account_id,'MANUAL','2056-04-15','2056-04-15','Par alvo '||n,1000,'OUT','UNCLASSIFIED','PENDING',c.a from workload_ids w cross join merge_case c where n>1050;
update private.duplicate_candidates set state='DISTINCT',decided_by=(select a from merge_case),decided_at=now(),decision_reason='Pares externos distintos' where account_id=(select account_id from merge_case);
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
 select '11111111-1111-4111-8111-111111111111',c.account_id,least(a.id,b.id),greatest(a.id,b.id),'ATTRIBUTES' from workload_ids a join workload_ids b on b.n=a.n+1050 cross join merge_case c where a.n<=50;
set local role authenticated;
update duplicate_work set before_calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.effective_transaction_id(uuid,uuid)'::regprocedure),0);
update duplicate_work set (seen,pending)=(select count(*)::int,count(*) filter(where needs_review)::int from(select id,needs_review from public.review_transactions_read where description like 'Página alvo %' and period='2056-04-01' order by id limit 50) page);
update duplicate_work set calls=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.effective_transaction_id(uuid,uuid)'::regprocedure),0)-before_calls;
select is(pending,50,'Cinquenta candidatos relacionados continuam pendentes entre quinhentas decisões DISTINCT externas') from duplicate_work;
select cmp_ok(calls,'<=',40::bigint*seen,format('Resolução localizada: %s chamadas para %s linhas e 500 DISTINCT externos',calls,seen)) from duplicate_work;
update duplicate_work set before_authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0);
update duplicate_work set seen=(select count(*)::int from private.bank_transactions where account_id=(select account_id from merge_case));
update duplicate_work set authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0)-before_authorizations;
select is(seen,1100,'A família continua vendo todos os seus movimentos físicos') from duplicate_work;
select cmp_ok(authorizations,'<=',1::bigint,format('Autorizar a leitura uma vez por consulta, não %s vezes para as linhas',authorizations)) from duplicate_work;
update duplicate_work set before_authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0);
update duplicate_work set seen=(select count(*)::int from public.review_transactions_history_read where canonical_id=(select id from workload_ids where n=1));
update duplicate_work set authorizations=coalesce((select calls from pg_stat_xact_user_functions where funcid='private.financial_member(uuid)'::regprocedure),0)-before_authorizations;
select is(seen,1,'A história de uma origem unitária devolve a mesma identidade') from duplicate_work;
select cmp_ok(authorizations,'<=',100::bigint,format('Histórico unitário evita reautorizar cada movimento: %s chamadas',authorizations)) from duplicate_work;

reset role;
create temp table card_page_probe as
  select '11111111-1111-4111-8111-111111111111'::uuid household_id,a actor,
    gen_random_uuid() account_id,gen_random_uuid() bill_id from merge_case;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select account_id,household_id,'Cartão sintético para isolar leitura de itens','CREDIT_CARD','INDIVIDUAL',actor from card_page_probe;
insert into private.card_bills(id,household_id,account_id,total_cents,confirmed_by)
select bill_id,household_id,account_id,5100,actor from card_page_probe;
insert into private.card_bill_items(household_id,bill_id,kind,description,cents,approved_basis,created_by)
select p.household_id,p.bill_id,'ADJUSTMENT','Ajuste manual sintético '||n,100,'{}',p.actor
from card_page_probe p cross join generate_series(1,51) n;
grant select on card_page_probe to authenticated;
create function pg_temp.card_items_history_scans(p_household uuid,p_bill uuid,p_offset integer) returns bigint
language plpgsql set plan_cache_mode='force_generic_plan' set jit=off as $$
declare plan jsonb;
begin
  execute format('explain (analyze, timing off, format json) execute card_items_history_probe(%L,%L,50,%s)',
    p_household,p_bill,p_offset) into plan;
  return (with recursive nodes(node) as (
    select plan#>'{0,Plan}'
    union all
    select children.value from nodes n cross join lateral jsonb_array_elements(coalesce(n.node->'Plans','[]')) children
  ) select coalesce(sum((node->>'Actual Loops')::bigint),0)::bigint from nodes where node->>'Relation Name'='bank_transactions');
end;$$;
set local role authenticated;
prepare card_items_history_probe(uuid,uuid,integer,integer) as
with page as (
  select * from public.card_bill_items_read
  where household_id=$1 and bill_id=$2 and removed_at is null order by created_at,id limit $3 offset $4
), total as (
  select 1 from public.card_bill_items_read where household_id=$1 and bill_id=$2 and removed_at is null
)
select (select count(*) from total),coalesce(jsonb_agg(to_jsonb(page)),'[]') from page;
select is(pg_temp.card_items_history_scans(p.household_id,p.bill_id,0),0::bigint,
  'Página 1 da fatura com 51 ajustes não executa leituras de movimentos') from card_page_probe p;
select is(pg_temp.card_items_history_scans(p.household_id,p.bill_id,50),0::bigint,
  'Página 2 da fatura com 51 ajustes não executa leituras de movimentos') from card_page_probe p;
deallocate card_items_history_probe;

select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from merge_case)),0,'AAL1 não lê movimentos');
reset role;
update public.household_members set shared_policy_accepted_at=null,accepted_policy_version=null where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*)::int from private.bank_transactions where account_id=(select account_id from merge_case)),0,'Aceite revogado retira acesso na consulta seguinte');
reset role;
select * from finish();
rollback;
