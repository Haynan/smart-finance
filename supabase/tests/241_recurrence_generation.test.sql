begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_table('private','recurrence_occurrences','US-07-02: série com uma ocorrência por sequência');
select has_view('public','recurrence_occurrences_read','US-07-02: consulta autorizada das ocorrências');
select has_function('private','generate_recurrence_horizon',array['uuid','uuid','date'],'US-07-02: geração de horizonte com data-base');
select has_function('private','recurrence_approval',array['uuid','uuid','date','date','bigint','jsonb'],'FIN-12: aprovação com snapshot de renda');
select has_function('public','advance_recurrence_horizons',array[]::text[],'FIN-28: avanço do horizonte pelo cron');

select to_regclass('public.recurrence_occurrences_read') is not null
  and to_regprocedure('private.generate_recurrence_horizon(uuid,uuid,date)') is not null
  and to_regprocedure('public.advance_recurrence_horizons()') is not null as generation_ready \gset
\if :generation_ready
create temp table generation_context as select
  m.household_id,m.id as actor,gen_random_uuid() as category,gen_random_uuid() as cash_account,
  (now() at time zone 'America/Fortaleza')::date as today,
  date_trunc('month',now() at time zone 'America/Fortaleza')::date as current_period
  from public.household_members m where m.user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Categoria de geração '||category,'CONSUMPTION' from generation_context;
insert into private.accounts(id,household_id,name,type,ownership)
  select cash_account,household_id,'Espécie para teste '||cash_account,'CASH','JOINT' from generation_context;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,'2001-02-01','{"historico":"intacto"}'::jsonb from generation_context;
delete from private.income_periods where household_id=(select household_id from generation_context);
create temp table generation_case as select c.household_id,case_data.name,
  jsonb_build_object('description','Recorrência sintética '||case_data.name,'kind','FIXED','categoryId',c.category,
    'operationalPayerId',c.actor,'firstPeriod','2040-01-01','firstDueDate','2040-01-31','intervalMonths',1,'regularCents','10000',
    'responsibility',jsonb_build_object('mode','HALF'))||case_data.overrides as payload,
  null::jsonb as receipt,null::uuid as recurrence_id from generation_context c
  cross join lateral (values
    ('monthly','{}'::jsonb),
    ('annual','{"intervalMonths":12}'::jsonb),
    ('finite','{"firstPeriod":"2040-12-01","firstDueDate":"2040-12-10","occurrenceCount":6}'::jsonb),
    ('dated','{"intervalMonths":2,"endPeriod":"2040-04-01","firstDueDate":"2040-02-29"}'::jsonb),
    ('late','{"firstPeriod":"2000-01-01","firstDueDate":"2000-01-31","occurrenceCount":1}'::jsonb),
    ('late_dated','{"firstPeriod":"2001-01-01","firstDueDate":"2001-01-31","endPeriod":"2001-03-01"}'::jsonb),
    ('late_backlog','{"firstPeriod":"1997-01-01","firstDueDate":"1997-01-31","occurrenceCount":25}'::jsonb),
    ('variable','{"kind":"VARIABLE","regularCents":null,"estimatedCents":"8000"}'::jsonb),
    ('variable_early','{"kind":"VARIABLE","regularCents":null,"estimatedCents":"8000"}'::jsonb),
    ('variable_early_unknown','{"kind":"VARIABLE","regularCents":null}'::jsonb),
    ('revised','{"kind":"ADJUSTABLE"}'::jsonb),
    ('unavailable','{"responsibility":{"mode":"INCOME_RATIO"}}'::jsonb),
    ('projected','{"firstPeriod":"2041-01-01","firstDueDate":"2041-01-31","responsibility":{"mode":"INCOME_RATIO"}}'::jsonb),
    ('current',jsonb_build_object('firstPeriod',c.current_period,'firstDueDate',c.today,'occurrenceCount',1))
  ) case_data(name,overrides);
grant select on generation_context to authenticated;
grant select,update on generation_case to authenticated;
create temp table generation_payment(result jsonb);
create temp table generation_charge_obligation(obligation_id uuid);
grant select,insert on generation_payment,generation_charge_obligation to authenticated;
create temp table generation_cron(step integer,result jsonb);
grant insert on generation_cron to service_role;

select ok(not has_function_privilege('authenticated','private.generate_recurrence_horizon(uuid,uuid,date)','EXECUTE'),'Data de teste não pode ser informada pelo cliente');
select ok(not has_function_privilege('authenticated','public.advance_recurrence_horizons()','EXECUTE'),'Cron não atende sessão de usuário');
select ok(not has_schema_privilege('service_role','private','USAGE'),'A chave do cron não recebe acesso direto ao schema financeiro');
select ok(has_function_privilege('service_role','public.advance_recurrence_horizons()','EXECUTE'),'Serviço pode avançar o horizonte');
select ok(not has_table_privilege('authenticated','private.recurrence_occurrences','UPDATE'),'Ocorrência não aceita escrita direta do cliente');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update generation_case set receipt=public.create_recurrence(payload,gen_random_uuid()) where name<>'projected';
update generation_case set recurrence_id=(receipt#>>'{data,id}')::uuid where name<>'projected';
select is((select count(*) from generation_case where recurrence_id is null and name<>'projected'),0::bigint,'Cadastro de recorrências sintéticas retorna identificadores');
select is((select count(*) from public.recurrence_occurrences_read o where o.recurrence_id=c.recurrence_id),12::bigint,
  'Cadastro abre 12 meses mesmo quando a primeira competência é futura') from generation_case c where name='monthly';
select is((select count(*) from public.recurrence_occurrences_read o where o.recurrence_id=c.recurrence_id),1::bigint,
  'Cadastro finito disponível imediatamente na competência atual') from generation_case c where name='current';
select is((select array_agg(v.sequence order by v.sequence) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id and v.overdue
    and v.payment_status='OPEN'),
  array[1,3],'Cadastro totalmente vencido preserva parcelas abertas e omite competência fechada') from generation_case c where name='late_dated';
select is((select jsonb_build_array(v.payment_status,v.overdue,v.paid_cents) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id),
  '["OPEN",true,"0"]'::jsonb,'CT-34: cadastro finito encerrado não quita parcela em atraso') from generation_case c where name='late';
select is((select count(*) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id and v.overdue),
  12::bigint,'Cadastro com atraso extenso processa a primeira faixa sem exceder o lote') from generation_case c where name='late_backlog';
select is(public.set_recurrence_charge(c.recurrence_id,'2041-01-01','9300',1,gen_random_uuid(),'Cobrança pontual antecipada')->>'version',
  '2','Cobrança pode ser registrada antes de a competência entrar no horizonte')
  from generation_case c where c.name in ('variable_early','variable_early_unknown');
select is((select count(*) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id and v.period='2041-01-01'),
  0::bigint,'Cobrança antecipada não expande o horizonte')
  from generation_case c where c.name in ('variable_early','variable_early_unknown');
reset role;
select is((select p.snapshot from public.period_closures p join generation_context c using(household_id) where p.period='2001-02-01'),
  '{"historico":"intacto"}'::jsonb,'Geração de atrasos preserva o retrato do mês fechado');
select is(private.generate_recurrence_horizon(c.household_id,c.recurrence_id,'2040-02-01'),1,
  'Horizonte alcança a competência da cobrança antecipada') from generation_case c where c.name in ('variable_early','variable_early_unknown');
select is((select jsonb_build_array(v.original_amount_cents::text,v.original_approval,v.charge_cents::text,v.approval->>'total')
    from private.recurrence_occurrences v where v.recurrence_id=c.recurrence_id and v.period='2041-01-01'),
  case c.name when 'variable_early' then '["8000",null,"9300","9300"]'::jsonb else '[null,null,"9300","9300"]'::jsonb end,
  'Cobrança antecipada conserva estimativa original ou ausência de previsão e aprovação') from generation_case c
  where c.name in ('variable_early','variable_early_unknown');

select is(private.generate_recurrence_horizon(household_id,recurrence_id,'2040-01-01'),0,'Repetição do mesmo horizonte não cria outras ocorrências')
  from generation_case where name='monthly';
select results_eq($$select o.due_date::text from private.recurrence_occurrences o join generation_case c on c.recurrence_id=o.recurrence_id
    where c.name='monthly' and o.sequence<=3 order by o.sequence$$,
  $$values ('2040-01-31'::text),('2040-02-29'::text),('2040-03-31'::text)$$,'CT-06: fevereiro bissexto e retorno ao dia-âncora 31');
select is(private.generate_recurrence_horizon(household_id,recurrence_id,'2040-02-01'),1,'Horizonte deslizante adiciona somente o mês novo')
  from generation_case where name='monthly';
select is((select array_agg(o.sequence order by o.sequence) from private.recurrence_occurrences o where o.recurrence_id=c.recurrence_id),
  array[1,2,3,4,5,6,7,8,9,10,11,12,13],'Horizonte mantém ocorrências de meses anteriores') from generation_case c where name='monthly';
select is(private.generate_recurrence_horizon(household_id,recurrence_id,'2040-02-01'),1,'Anual acrescenta um ciclo quando janeiro seguinte entra no horizonte')
  from generation_case where name='annual';
select results_eq($$select o.period::text,o.due_date::text from private.recurrence_occurrences o join generation_case c on c.recurrence_id=o.recurrence_id
    where c.name='annual' order by o.sequence$$,
  $$values ('2040-01-01'::text,'2040-01-31'::text),('2041-01-01'::text,'2041-01-31'::text)$$,'Anual conserva mês e dia de vencimento');
select is((select max(o.due_date) from private.recurrence_occurrences o where o.recurrence_id=c.recurrence_id),
  date '2041-05-10','CT-07: sexta parcela em 10 de maio a partir de 10 de dezembro') from generation_case c where name='finite';
select is((select jsonb_build_array(r.final_period,r.final_due_date) from public.recurrences_read r where r.id=c.recurrence_id),
  '["2041-05-01","2041-05-10"]'::jsonb,'O fim contratual considera periodicidade e quantidade') from generation_case c where name='finite';
select is(private.generate_recurrence_horizon(household_id,recurrence_id,'2041-06-01'),0,'Plano finito não admite sétima parcela após o fim')
  from generation_case where name='finite';
select results_eq($$select o.period::text,o.due_date::text from private.recurrence_occurrences o join generation_case c on c.recurrence_id=o.recurrence_id
    where c.name='dated' order by o.sequence$$,
  $$values ('2040-01-01'::text,'2040-02-29'::text),('2040-03-01'::text,'2040-04-29'::text)$$,
  'Fim em data fora do ciclo e deslocamento entre competência e vencimento');
select is((select jsonb_build_array(r.final_period,r.final_due_date) from public.recurrences_read r where r.id=c.recurrence_id),
  '["2040-03-01","2040-04-29"]'::jsonb,'Fim inclusivo segue a última competência que coincide com o ciclo')
  from generation_case c where name='dated';
select is(private.generate_recurrence_horizon(household_id,recurrence_id,'2000-01-01'),0,'Repetir geração histórica não cria outra ocorrência')
  from generation_case where name='late';
select is((select jsonb_build_array(v.payment_status,v.overdue,v.paid_cents) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id),
  '["OPEN",true,"0"]'::jsonb,'CT-34: fim previsto e vencimento passado deixam parcela aberta') from generation_case c where name='late';

select is((select jsonb_build_array(v.estimated_cents,v.expected_cents,v.charge_cents,v.obligation_id) from public.recurrence_occurrences_read v
    where v.recurrence_id=c.recurrence_id and v.sequence=1),'["8000",null,null,null]'::jsonb,
  'Estimativa variável aparece separadamente, sem valor devido ou obrigação para conciliar') from generation_case c where name='variable';
select is((select jsonb_build_array(v.responsibility_status,v.expected_cents,v.obligation_id) from public.recurrence_occurrences_read v
    where v.recurrence_id=c.recurrence_id and v.sequence=1),'["UNAVAILABLE","10000",null]'::jsonb,
  'CT-02: renda ausente mantém valor previsto sem inventar rateio') from generation_case c where name='unavailable';
insert into private.amount_versions(household_id,recurrence_id,effective_period,cents,revision,responsibility,actor_id,reason)
  select c.household_id,c.recurrence_id,date '2041-01-01',v.cents,v.revision,v.policy,g.actor,'Revisão sintética de teste'
  from generation_case c cross join generation_context g
  cross join lateral (values(12000,1,null::jsonb),(13000,2,'{"mode":"CUSTOM_AMOUNT","amounts":["8000","5000"]}'::jsonb)) v(cents,revision,policy)
  where c.name='revised';
select is(private.generate_recurrence_horizon(household_id,recurrence_id,'2040-02-01'),1,'Nova competência usa a vigência revisada')
  from generation_case where name='revised';
select is((select jsonb_build_array(v.amount_effective_period,v.amount_revision,v.regular_cents,v.approval->'shares')
    from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id and v.sequence=13),
  '["2041-01-01",2,"13000",["8000","5000"]]'::jsonb,
  'FIN-30: maior revisão da vigência prevalece com seu rateio e mantém as versões anteriores') from generation_case c where name='revised';
insert into private.income_periods(household_id,member_id,period,cents,confirmed)
  select m.household_id,m.id,'2040-12-01',case m.member_order when 0 then 700000 else 300000 end,true
    from public.household_members m join generation_context c using(household_id);
set local role authenticated;
update generation_case set receipt=public.create_recurrence(payload,gen_random_uuid()) where name='projected';
update generation_case set recurrence_id=(receipt#>>'{data,id}')::uuid where name='projected';
select is(public.set_recurrence_charge(c.recurrence_id,'2040-01-01','9300',1,gen_random_uuid(),'Cobrança pontual confirmada')->>'ok',
  'true','Cobrança variável materializa somente sua ocorrência') from generation_case c where name='variable';
select is((select jsonb_build_array(v.original_amount_cents,v.expected_cents,v.charge_cents,o.total)
    from public.recurrence_occurrences_read v join public.obligations_read o on o.id=v.obligation_id
    where v.recurrence_id=c.recurrence_id and v.sequence=1),'["8000","9300","9300","9300"]'::jsonb,
  'Cobrança real preserva previsão original e usa valor próprio na obrigação') from generation_case c where name='variable';
select is((select jsonb_build_array(v.estimated_cents,v.expected_cents,v.charge_cents,v.obligation_id) from public.recurrence_occurrences_read v
    where v.recurrence_id=c.recurrence_id and v.sequence=2),'["8000",null,null,null]'::jsonb,
  'Cobrança não se propaga para o próximo mês') from generation_case c where name='variable';
insert into generation_charge_obligation select v.obligation_id
  from public.recurrence_occurrences_read v join generation_case c on c.recurrence_id=v.recurrence_id
  where c.name='variable' and v.sequence=1;
select is(public.set_recurrence_charge(c.recurrence_id,'2040-01-01','9400',2,gen_random_uuid(),'Correção da cobrança pontual')->>'version',
  '3','Corrigir cobrança sem vínculo avança a versão da recorrência') from generation_case c where name='variable';
select is((select jsonb_build_array(v.obligation_id,o.total,v.original_amount_cents)
    from public.recurrence_occurrences_read v join public.obligations_read o on o.id=v.obligation_id
    where v.recurrence_id=c.recurrence_id and v.sequence=1),
  jsonb_build_array((select obligation_id from generation_charge_obligation),'9400'::text,'8000'::text),
  'Corrigir cobrança mantém uma única obrigação com a previsão original') from generation_case c where name='variable';
select is(public.record_manual_entry(jsonb_build_object('accountId',g.cash_account,'date',g.today,'direction','OUT',
    'cents','500','description','Movimento sintético ligado à cobrança variável','economicType','EXPENSE','payerId',g.actor,
    'operatorId',null,'categoryId',null,'obligationId',o.obligation_id),0,gen_random_uuid(),'Vincular cobrança variável')->>'ok',
  'true','Cobrança efetiva pode receber vínculo autorizado') from generation_context g cross join generation_charge_obligation o;
select is(public.set_recurrence_charge(c.recurrence_id,'2040-01-01','9500',3,gen_random_uuid(),'Alteração em cobrança vinculada')->>'code',
  'VERSION_CONFLICT','Cobrança vinculada exige revisão do vínculo') from generation_case c where name='variable';
select is((select v.charge_cents from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id and v.sequence=1),
  '9400','Conflito na cobrança preserva a obrigação e o valor correntes') from generation_case c where name='variable';
select is((select jsonb_build_array(v.responsibility_status,v.approval#>>'{incomeBasis,sourcePeriod}',v.approval->'shares',v.obligation_id)
    from public.recurrence_occurrences_read v
    where v.recurrence_id=c.recurrence_id and v.sequence=1),'["PROJECTED","2040-12-01",["7000","3000"],null]'::jsonb,
  'CT-48: último peso confirmado aparece como projeção identificada, sem entrada para quitação') from generation_case c where name='projected';
reset role;
insert into private.income_periods(household_id,member_id,period,cents,confirmed)
  select m.household_id,m.id,'2041-01-01',500000,true from public.household_members m join generation_context c using(household_id);
select is(private.generate_recurrence_horizon(household_id,recurrence_id,'2041-01-01'),0,'Nova renda não altera cron idempotente')
  from generation_case where name='projected';
select is((select r.approval->'shares' from private.recurrence_occurrences r
    where r.recurrence_id=c.recurrence_id and r.sequence=1),'["7000","3000"]'::jsonb,
  'CT-08: mudança na renda não reescreve parcelas já previstas') from generation_case c where name='projected';
select throws_ok($$update private.recurrence_occurrences set original_amount_cents=1
  where recurrence_id=(select recurrence_id from generation_case where name='variable') and sequence=1$$,
  '23514',null,'Previsão original imutável mesmo após cobrança pontual');

set local role authenticated;
do $$
declare target uuid; c generation_context; movement jsonb; payment_payload jsonb;
begin
  select v.obligation_id into strict target from public.recurrence_occurrences_read v join generation_case t on t.recurrence_id=v.recurrence_id
    where t.name='late';
  select * into strict c from generation_context;
  movement:=public.record_manual_entry(jsonb_build_object('accountId',c.cash_account,'date',c.today,'direction','OUT','cents','10000',
    'description','Pagamento sintético de recorrência','economicType','EXPENSE','payerId',c.actor,'operatorId',null,
    'categoryId',null,'obligationId',target),0,gen_random_uuid(),'Relatar pagamento da recorrência');
  payment_payload:=jsonb_build_object('transactionId',movement#>>'{data,id}','date',c.today,'confirmed',true,'contributions',jsonb_build_array('10000','0'));
  insert into generation_payment values(public.record_payment(payment_payload,public.preview_payment(payment_payload)->'data',0,gen_random_uuid(),'Confirmar pagamento sintético'));
end;
$$;
select is(result->>'ok','true','Pagamento confirmado usa a obrigação efetiva da recorrência') from generation_payment;
select is((select jsonb_build_array(v.payment_status,v.overdue,v.paid_cents) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id),
  '["SETTLED",false,"10000"]'::jsonb,'Somente pagamento confirmado gera quitação') from generation_case c where name='late';
select is(public.reverse_payment((p.result#>>'{data,id}')::uuid,g.today::text,1,gen_random_uuid(),'Reverter pagamento sintético')->>'ok',
  'true','Reverter pagamento conserva o histórico') from generation_payment p cross join generation_context g;
select is((select jsonb_build_array(v.payment_status,v.overdue,v.paid_cents) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id),
  '["OPEN",true,"0"]'::jsonb,'Alocação em versão revertida deixa de quitar a ocorrência') from generation_case c where name='late';

select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from public.recurrence_occurrences_read v join generation_case c on c.recurrence_id=v.recurrence_id),
  0::bigint,'Família externa não recebe previsão, valor ou estado financeiro');
reset role;
update private.recurrences r set last_horizon_checked_on=(select today from generation_context)
  where id<>(select recurrence_id from generation_case where name='late_backlog');
set constraints all immediate;
set constraints all deferred;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
insert into generation_cron values(1,public.advance_recurrence_horizons());
insert into generation_cron values(2,public.advance_recurrence_horizons());
select lives_ok('set constraints all immediate','Cron finaliza a transação REST sem conceder acesso direto ao grafo privado');
set constraints all deferred;
reset role;
select is(result->'data','{"generated":12,"hasMore":true}'::jsonb,'Cron retoma histórico finito em lote e indica o restante')
  from generation_cron where step=1;
select is(result->'data','{"generated":1,"hasMore":false}'::jsonb,'Cron conclui histórico sem repetir parcelas')
  from generation_cron where step=2;
select is((select count(*) from public.recurrence_occurrences_read v where v.recurrence_id=c.recurrence_id and v.overdue),
  25::bigint,'Histórico finito é integralmente recuperado após retomada') from generation_case c where name='late_backlog';

update private.recurrences r set last_horizon_checked_on=(select today from generation_context);
with contracts as (
  insert into private.commitments(household_id,kind,description)
    select c.household_id,'RECURRENCE','Contrato de lote sintético '||n.i
    from generation_context c cross join generate_series(1,21) n(i)
    returning household_id,id
)
insert into private.recurrences(household_id,id,kind,category_id,operational_payer_id,first_period,first_due_date,interval_months,occurrence_count,responsibility)
  select r.household_id,r.id,'VARIABLE',c.category,c.actor,c.current_period,c.today,1,1,'{"mode":"HALF"}'::jsonb
  from contracts r join generation_context c using(household_id);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
insert into generation_cron values(3,public.advance_recurrence_horizons());
insert into generation_cron values(4,public.advance_recurrence_horizons());
reset role;
select is(result->'data','{"generated":20,"hasMore":true}'::jsonb,'Cron processa um lote de 20 e sinaliza continuação')
  from generation_cron where step=3;
select is(result->'data','{"generated":1,"hasMore":false}'::jsonb,'Cron continua no item restante e encerra sem duplicar')
  from generation_cron where step=4;
set constraints all immediate;
\endif

select * from finish();
rollback;
