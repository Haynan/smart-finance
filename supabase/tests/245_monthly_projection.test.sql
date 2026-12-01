begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','read_monthly_plan',array['date','integer'],'US-07-04: ler projeção, cobertura e consumo do mês');
select to_regprocedure('public.read_monthly_plan(date,integer)') is not null as month_plan_ready \gset
\if :month_plan_ready
create temp table projection_case as
  select gen_random_uuid() as household_id,gen_random_uuid() as auth_a,gen_random_uuid() as auth_b,null::uuid as actor,
    'projection-a-'||gen_random_uuid()||'@example.test' as email_a,'projection-b-'||gen_random_uuid()||'@example.test' as email_b,
    gen_random_uuid() as cash,gen_random_uuid() as card,gen_random_uuid() as category,gen_random_uuid() as financing,
    gen_random_uuid() as bill,gen_random_uuid() as tx,0::numeric as starting_cash,
    null::uuid as card_purchase,null::uuid as card_obligation,null::jsonb as base;
select private.initialize_household(household_id,'Projeção sintética isolada',email_a,email_b) from projection_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from projection_case
  union all
  select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from projection_case;
update projection_case p set actor=m.id from public.household_members m where m.household_id=p.household_id and m.user_id=p.auth_a;
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h join projection_case p on p.household_id=h.id where h.id=m.household_id;
insert into private.accounts(id,household_id,name,type,ownership,balance_cents,balance_date)
  select cash,household_id,'Saldo sintético de caixa '||cash,'CASH','JOINT',100000,(now() at time zone 'America/Fortaleza')::date from projection_case
  union all
  select card,household_id,'Limite de cartão sintético '||card,'CREDIT_CARD','JOINT',999999,date '2070-03-31' from projection_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Categoria sintética consumo '||category,'CONSUMPTION' from projection_case
  union all
  select financing,household_id,'Principal sintético '||financing,'FINANCING' from projection_case;

grant select,update on projection_case to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from projection_case;
set local role authenticated;
update projection_case set card_purchase=(public.create_recurrence(jsonb_build_object(
  'description','Despesa sintética em cartão','kind','FIXED','categoryId',category,'accountId',card,'operationalPayerId',actor,
  'firstPeriod','2070-03-01','firstDueDate','2070-04-10','intervalMonths',1,'occurrenceCount',1,
  'regularCents','10000','responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid;
update projection_case set card_obligation=(select o.id from public.obligations_read o where o.commitment_id=card_purchase);
select ok(card_obligation is not null,'Compra sintética tem obrigação da competência de março') from projection_case;
select is(public.create_recurrence(jsonb_build_object(
  'description','Principal de empréstimo','kind','FIXED','categoryId',financing,'accountId',cash,'operationalPayerId',actor,
  'firstPeriod','2070-04-01','firstDueDate','2070-04-15','intervalMonths',1,'occurrenceCount',1,
  'regularCents','3000','responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())->>'version','1','Principal tem compromisso próprio') from projection_case;
select is(public.create_recurrence(jsonb_build_object(
  'description','Serviço variável estimado','kind','VARIABLE','categoryId',category,'accountId',cash,'operationalPayerId',actor,
  'firstPeriod','2070-04-01','firstDueDate','2070-04-29','intervalMonths',1,'occurrenceCount',1,
  'estimatedCents','2500','responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())->>'version','1','Estimativa opcional entra separada') from projection_case;
select is(public.save_monthly_plan_entry(jsonb_build_object(
  'kind','LIMIT','period','2070-04-01','categoryId',category,'cents','12000'),0,gen_random_uuid(),'Limite sintético')->>'version','1',
  'Teto gerencial registrado no mês') from projection_case;
select is(public.save_monthly_plan_entry(jsonb_build_object(
  'kind','INCOME','id',null,'period','2070-04-01','description','Receita sintética prevista','expectedOn','2070-04-10','cents','4000'),
  0,gen_random_uuid(),'Receita explícita')->>'version','1','Receita prevista fica separada') from projection_case;

reset role;
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,reported_by,review_state,reviewed_by,reviewed_at)
  select tx,household_id,card,'2070-03-19',date '2070-03-19','Despesa sintética em cartão',10000,'OUT','EXPENSE',actor,'CONFIRMED',actor,now() from projection_case;
insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents)
  select household_id,tx,card_obligation,10000 from projection_case;
insert into private.card_bills(id,household_id,account_id,due_date,total_cents,confirmed_by)
  select bill,household_id,card,date '2070-04-10',10000,actor from projection_case;
insert into private.card_bill_items(household_id,bill_id,kind,transaction_id,description,cents,approved_basis,created_by)
  select household_id,bill,'TRANSACTION',tx,'Despesa sintética em cartão',10000,
    private.card_bill_transaction_basis(household_id,tx),actor from projection_case;

set local role authenticated;
update projection_case set base=public.read_monthly_plan(date '2070-04-01',1)->'data';
select is(base#>>'{cash,knownBalanceCents}',(starting_cash+100000)::text,
  'CT-51: limite de cartão não vira saldo conhecido de caixa') from projection_case;
select is(base#>>'{cash,knownDueCents}','13000','Cartão já em fatura conta uma saída, mais o principal') from projection_case;
select is(base#>>'{cash,financingDueCents}','3000','Principal fica separado do consumo') from projection_case;
select is(base#>>'{cash,estimatedDueCents}','2500','Previsão sem cobrança real aparece como estimativa') from projection_case;
select is(base->>'expectedIncomeCents','4000','Receitas expressas entram na previsão') from projection_case;
select is(base->>'confirmedIncomeCents',null,'Receitas previstas não confirmam a renda') from projection_case;
select is(base#>>'{cash,committedBasisPoints}',null,'CT-48: renda ausente não gera percentual') from projection_case;
select is(base#>>'{categories,rows,0,limitCents}','12000','Limite gerencial do mês usa centavos') from projection_case;
select is(base#>>'{categories,rows,0,knownCents}','0','Compra de março não vira consumo de abril') from projection_case;
select is(base#>>'{categories,rows,0,estimatedCents}','2500','Estimativa de consumo permanece separada') from projection_case;
select is(public.read_monthly_plan(date '2070-03-01',1)#>>'{data,categories,rows,0,knownCents}','10000',
  'Despesa aparece pela competência em março') from projection_case;
select is(public.read_monthly_plan(date '2070-03-01',1)#>>'{data,cash,knownDueCents}','0',
  'Fatura de abril não vira saída ainda em março') from projection_case;

reset role;
insert into private.income_periods(household_id,member_id,period,cents,confirmed)
  select m.household_id,m.id,date '2070-04-01',20000,true from public.household_members m
    join projection_case p on p.household_id=m.household_id where m.active;
set local role authenticated;
select is(public.read_monthly_plan(date '2070-04-01',1)#>>'{data,cash,committedBasisPoints}','3875',
  'Renda confirmada serve de denominador e mantém centavos e pontos-base exatos') from projection_case;
select is(public.read_monthly_plan(date '2070-05-01',1)#>>'{data,cash,netCents}',null,
  'Caixa não projeta saldo de mês distante pulando fluxos do mês intermediário');
select is(public.record_manual_entry(jsonb_build_object('accountId',cash,'date','2070-04-17','direction','OUT',
  'cents','3250','description','Despesa informada sem obrigação','economicType','EXPENSE','payerId',actor,
  'categoryId',category,'operatorId',null,'obligationId',null),0,gen_random_uuid(),'Despesa sintética sem duplicação')->>'ok','true',
  'Despesa manual pode existir sem obrigação') from projection_case;
select is(public.read_monthly_plan(date '2070-04-01',1)#>>'{data,categories,rows,0,estimatedCents}','5750',
  'Despesa manual pendente entra no consumo estimado junto com a cobrança variável');

reset role;
update private.bank_transactions t set cents=4000,original_cents=4000
  from projection_case p where t.id=p.tx;
update private.transaction_obligation_links l set cents=4000 from projection_case p where l.transaction_id=p.tx;
update private.card_bills b set total_cents=4000 from projection_case p where b.id=p.bill;
update private.card_bill_items i set removed_at=now(),removed_by=p.actor
  from projection_case p where i.bill_id=p.bill and i.removed_at is null;
insert into private.card_bill_items(household_id,bill_id,kind,transaction_id,description,cents,approved_basis,created_by)
  select household_id,bill,'TRANSACTION',tx,'Despesa parcialmente incluída na fatura',4000,
    private.card_bill_transaction_basis(household_id,tx),actor from projection_case;
set local role authenticated;
select is(public.read_monthly_plan(date '2070-04-01',1)#>>'{data,cash,knownDueCents}','13000',
  'Fatura cobre 40, o vencimento original preserva o restante 60, além de 30 de principal');
select is(public.create_recurrence(jsonb_build_object(
  'description','Cobrança com valor não informado','kind','VARIABLE','categoryId',category,'accountId',cash,'operationalPayerId',actor,
  'firstPeriod','2070-04-01','firstDueDate','2070-04-25','intervalMonths',1,'occurrenceCount',1,
  'responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())->>'version','1','Conta variável sem valor é mantida') from projection_case;
select is(public.read_monthly_plan(date '2070-04-01',1)#>>'{data,categories,rows,0,unknownCount}','1',
  'Categoria com item sem valor deixa cobertura explícita');
reset role;
insert into private.card_bills(household_id,account_id,confirmed_by)
  select household_id,card,actor from projection_case;
set local role authenticated;
select is(public.read_monthly_plan(date '2070-04-01',1)#>>'{data,cash,unknownDueCount}','2',
  'Fatura sem vencimento ou valor fica como cobertura pendente');
select is(public.read_monthly_plan(date '2070-04-01',1)#>>'{data,cash,committedBasisPoints}',null,
  'Cobertura de vencimentos incompleta impede um percentual enganoso');
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from projection_case;
-- [MFA removido na 0054] select is(public.read_monthly_plan(date '2070-04-01',1)->>'code','MFA_REQUIRED','AAL1 não recebe projeções');
reset role;
select lives_ok('set constraints all immediate','Grafo financeiro sintético válido no commit');
\endif
select * from finish();
rollback;
