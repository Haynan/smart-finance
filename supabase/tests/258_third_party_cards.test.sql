begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','preview_third_party_card',array['jsonb'],'E04/E05 possuem prévia de dois calendários independentes');
select has_function('public','create_third_party_card',array['jsonb','jsonb','integer','uuid','text'],'E04/E05 persistem aquisição e reembolso em uma operação');
select has_view('public','third_party_cards_read','E04/E05 disponibilizam acordo e saldo externo');
select has_view('public','third_party_card_installments_read','E04/E05 expõem sequência, competência e plano de cada parcela');
select to_regprocedure('public.create_third_party_card(jsonb,jsonb,integer,uuid,text)') is not null as card_ready \gset
\if :card_ready
create temp table card_family as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'third-a-'||gen_random_uuid()||'@example.test' email_a,'third-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() category;
select private.initialize_household(household_id,'Duas agendas sintéticas',email_a,email_b) from card_family;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from card_family
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from card_family;
update card_family c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and h.id=(select household_id from card_family);
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Eletrodoméstico sintético','CONSUMPTION' from card_family;
grant select on card_family to authenticated;

create temp table card_cases(label text primary key,payload jsonb,preview jsonb,receipt jsonb,request_key uuid default gen_random_uuid());
grant select,update on card_cases to authenticated;
insert into card_cases(label,payload)
select 'E04',jsonb_build_object('description','Compra sintética com cartão emprestado','creditor',jsonb_build_object('kind','NEW','name','Titular sintético'),
  'categoryId',category,'acquiredOn','2026-11-18','acquisitionCents','240000','chargesCents','0','responsibility','{"mode":"INCOME_RATIO"}'::jsonb,
  'acquisition','{"firstDueDate":"2026-12-10","installmentCount":6}'::jsonb,'repayment','{"firstDueDate":"2026-12-10","installmentCount":6}'::jsonb)
from card_family;
insert into card_cases(label,payload) select 'E05',c.payload||
  '{"description":"Compra sintética com acordo abreviado","acquiredOn":"2055-11-30","responsibility":{"mode":"CUSTOM_AMOUNT","amounts":["168000","72000"]},
  "acquisition":{"firstDueDate":"2055-12-31","installmentCount":6},"repayment":{"firstDueDate":"2055-12-10","installmentCount":3}}'
from card_cases c where label='E04';
insert into card_cases(label,payload) select 'charged',c.payload||
  '{"description":"Compra sintética com encargos conhecidos","acquiredOn":"2056-11-30","acquisitionCents":"3","chargesCents":"8",
  "responsibility":{"mode":"HALF"},"acquisition":{"firstDueDate":"2056-12-31","installmentCount":3},
  "repayment":{"firstDueDate":"2056-12-10","installmentCount":2}}' from card_cases c where label='E05';

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from card_family;
set local role authenticated;
select is(public.preview_third_party_card(c.payload)->>'code','VALIDATION_ERROR','Renda não confirmada exige outra regra de rateio')
  from card_cases c where label='E04';
select is(public.set_income_period(actor_a,'2026-11-01','70000',0,gen_random_uuid(),'Renda A da aquisição sintética',true)->>'ok','true','Renda A confirmada') from card_family;
select is(public.set_income_period(actor_b,'2026-11-01','30000',0,gen_random_uuid(),'Renda B da aquisição sintética',true)->>'ok','true','Renda B confirmada') from card_family;
update card_cases set preview=public.preview_third_party_card(payload)->'data' where label='E04';
select is(jsonb_build_array(c.preview#>'{acquisition,totalCents}',c.preview#>'{repayment,totalCents}',c.preview#>'{repayment,lastDueDate}',
  c.preview#>'{repayment,installments,0,shares}',jsonb_array_length(c.preview#>'{repayment,installments}')),
  '["240000","240000","2027-05-10",["28000","12000"],6]'::jsonb,'E04: 6 parcelas de 400, última data e rateio 70/30')
from card_cases c where label='E04';
select is((select count(*) from public.third_party_cards_read),0::bigint,'Prévia não cria dívida');
update card_cases set receipt=public.create_third_party_card(payload,preview,0,request_key,'Aprovar calendário sintético E04') where label='E04';
select is(public.create_third_party_card(payload,preview,0,request_key,'Aprovar calendário sintético E04'),receipt,
  'Repetição da chave conserva compromisso e credor') from card_cases where label='E04';
select is(public.create_third_party_card(payload,preview,0,request_key,'Alterar motivo da confirmação')->>'code','IDEMPOTENCY_CONFLICT',
  'A chave de criação não aceita outro pedido') from card_cases where label='E04';
select is(jsonb_build_array(l.open_cents,l.remaining_installments,l.acquisition_last_due_date,l.repayment_last_due_date),
  '["240000",6,"2027-05-10","2027-05-10"]'::jsonb,'E04: vencimento final não equivale a quitação')
  from card_cases c left join public.third_party_cards_read l on l.id=(c.receipt#>>'{data,id}')::uuid where c.label='E04';
select is((select count(*) from public.third_party_card_installments_read i
  where i.card_id=(c.receipt#>>'{data,id}')::uuid and i.plan_kind='REPAYMENT' and i.sequence>6),0::bigint,
  'E04: não há sétima parcela') from card_cases c where c.label='E04';
select is((select count(*) from public.third_party_card_installments_read i
  where i.card_id=(c.receipt#>>'{data,id}')::uuid and i.plan_kind='ACQUISITION' and i.open_cents='0' and i.paid_cents='0'),6::bigint,
  'Aquisição existe por competência e fica fora do saldo externo') from card_cases c where c.label='E04';

update card_cases set payload=jsonb_set(payload,'{creditor}',(select jsonb_build_object('kind','EXISTING','id',id)
  from public.third_parties_read where name='Titular sintético')) where label in('E05','charged');
update card_cases set preview=public.preview_third_party_card(payload)->'data' where label in('E05','charged');
select is(jsonb_build_array(c.preview#>'{acquisition,lastDueDate}',c.preview#>'{repayment,lastDueDate}',
  c.preview#>'{acquisition,installments,1,dueDate}',c.preview#>'{repayment,installments,0,cents}',
  c.preview#>'{repayment,installments,0,shares}'),
  '["2056-05-31","2056-02-10","2056-01-31","80000",["56000","24000"]]'::jsonb,'E05: calendários independentes e nenhum novo rateio')
  from card_cases c where label='E05';
select is((select sum((d.v->>'chargeCents')::bigint) from jsonb_array_elements(c.preview#>'{repayment,installments}') d(v)),8::numeric,
  'Encargos declarados somam exatamente oito centavos') from card_cases c where label='charged';
select ok(not exists(select from jsonb_array_elements(c.preview#>'{repayment,installments}') d(v)
  where (d.v->>'chargeCents')::bigint>(d.v->>'cents')::bigint),'Encargos por parcela cabem no líquido') from card_cases c where label='charged';
update card_cases set receipt=public.create_third_party_card(payload,preview,0,request_key,'Aprovar acordo sintético com titular')
  where label in('E05','charged');
select is((select count(*) from public.third_party_cards_read),3::bigint,'Três acordos persistem');
select is((select count(*) from public.third_parties_read),1::bigint,'Acordos reutilizam o mesmo credor');
select is((select jsonb_agg(jsonb_build_array(p.kind,p.n,p.amount) order by p.kind) from (
  select i.plan_kind kind,count(*) n,sum(i.total_cents::bigint) amount from public.third_party_card_installments_read i
    where i.card_id=(c.receipt#>>'{data,id}')::uuid group by 1) p),
  '[["ACQUISITION",6,240000],["REPAYMENT",3,240000]]'::jsonb,'E05/CT-31: 6 × 400 na aquisição e 3 × 800 no reembolso')
from card_cases c where c.label='E05';
select is((select jsonb_build_array(sum((p.dat#>>'{categories,rows,0,knownCents}')::bigint),
  sum((p.dat#>>'{cash,knownDueCents}')::bigint),sum((p.dat#>>'{cash,financingDueCents}')::bigint))
  from generate_series(0,5) s(i)
  cross join lateral (select public.read_monthly_plan((date '2055-12-01'+make_interval(months=>s.i))::date)->'data' dat) p),
  '[240000,240000,240000]'::jsonb,'E05/CT-31: consumo e caixa somam cada um 2.400 na própria visão');
select is(jsonb_build_array(p.dat#>'{categories,rows,0,name}',p.dat#>'{categories,rows,0,knownCents}',p.dat#>'{cash,knownDueCents}'),
  '["Eletrodoméstico sintético","40000","0"]'::jsonb,'E05: categoria e compra continuam após fim do calendário de reembolso')
from (select public.read_monthly_plan(date '2056-05-01')->'data' dat) p;
select is(jsonb_build_array(p.dat#>'{categories,rows,0,name}',p.dat#>'{categories,rows,0,knownCents}',
  p.dat#>'{categories,rows,1,name}',p.dat#>'{categories,rows,1,knownCents}',p.dat#>'{cash,knownDueCents}'),
  '["Eletrodoméstico sintético","1","Sem categoria","3","5"]'::jsonb,'Encargo conhecido em competência separada; caixa tem a prestação líquida uma vez')
from (select public.read_monthly_plan(date '2056-12-01')->'data' dat) p;
select is((select count(*) from public.review_transactions_read t where t.household_id=f.household_id),0::bigint,'Registro de calendários não declara saída efetiva') from card_family f;
select is((select count(*) from public.settlement_postings_read t where t.household_id=f.household_id),0::bigint,'Registro do acordo não cria adiantamento') from card_family f;
select is((select count(*) from public.audit_events a where a.household_id=f.household_id and a.action='third_party_card.create' and a.changes?'after'),
  3::bigint,'Cada acordo é auditado uma única vez') from card_family f;
reset role;
select lives_ok('set constraints all immediate','Cotas, componentes e total das duas agendas fecham');
\endif
select * from finish();
rollback;
