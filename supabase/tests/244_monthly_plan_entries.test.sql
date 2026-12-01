begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_table('private','monthly_limits','US-07-04: teto mensal por categoria');
select has_table('private','expected_incomes','US-07-04: receita prevista explicitamente');
select has_view('public','monthly_limits_read','US-07-04: consulta isolada de limites');
select has_view('public','expected_incomes_read','US-07-04: consulta isolada de receitas previstas');
select has_function('public','save_monthly_plan_entry',array['jsonb','integer','uuid','text'],'US-07-04: gravação com versão e auditoria');

select to_regclass('public.monthly_limits_read') is not null
  and to_regclass('public.expected_incomes_read') is not null
  and to_regprocedure('public.save_monthly_plan_entry(jsonb,integer,uuid,text)') is not null as monthly_plan_ready \gset
\if :monthly_plan_ready
create temp table monthly_plan_case as select m.household_id,m.id as actor,gen_random_uuid() as allowed,
  gen_random_uuid() as undecomposed,gen_random_uuid() as financing,gen_random_uuid() as income_category,
  gen_random_uuid() as archived,gen_random_uuid() as external,gen_random_uuid() as limit_key,gen_random_uuid() as income_key,
  null::jsonb as limit_payload,null::jsonb as income_payload,null::jsonb as limit_receipt,null::jsonb as income_receipt,
  (select count(*) from private.payments) as payments_before,(select count(*) from private.settlement_postings) as postings_before
  from public.household_members m where m.user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id;
insert into private.categories(id,household_id,name,kind,archived)
  select v.id,v.household,'Categoria de orçamento '||v.id,v.kind,v.archived
  from monthly_plan_case c cross join lateral (values (c.allowed,c.household_id,'CONSUMPTION',false),
    (c.undecomposed,c.household_id,'UNDECOMPOSED',false),(c.financing,c.household_id,'FINANCING',false),
    (c.income_category,c.household_id,'INCOME',false),(c.archived,c.household_id,'CONSUMPTION',true),
    (c.external,'22222222-2222-4222-8222-222222222222'::uuid,'CONSUMPTION',false)
  ) v(id,household,kind,archived);
insert into private.income_periods(household_id,member_id,period,cents,confirmed)
  select m.household_id,m.id,'2050-03-01',case m.member_order when 0 then 700000 else 300000 end,true
    from public.household_members m join monthly_plan_case c using(household_id)
  on conflict(household_id,member_id,period) do update set cents=excluded.cents,confirmed=true;
update monthly_plan_case set limit_payload=jsonb_build_object('kind','LIMIT','period','2050-03-01','categoryId',allowed,'cents','0'),
  income_payload='{"kind":"INCOME","id":null,"period":"2050-03-01","description":"  Receita sintética esperada  ","expectedOn":"2050-03-18","cents":"420000"}';
grant select,update on monthly_plan_case to authenticated;

select ok(not has_function_privilege('anon','public.save_monthly_plan_entry(jsonb,integer,uuid,text)','EXECUTE'),'Sessão anônima não edita orçamento');
select ok(not has_function_privilege('service_role','public.save_monthly_plan_entry(jsonb,integer,uuid,text)','EXECUTE'),'Serviço não registra em nome da família');
select ok(not has_table_privilege('authenticated','private.monthly_limits','INSERT'),'Limite sem escrita direta pelo cliente');
select ok(not has_table_privilege('authenticated','private.expected_incomes','UPDATE'),'Previsão sem edição direta pelo cliente');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;

select is(public.save_monthly_plan_entry(limit_payload||'{"period":"2050-03-02"}',0,gen_random_uuid(),'Competência inválida')->>'code',
  'VALIDATION_ERROR','Limite exige primeiro dia da competência') from monthly_plan_case;
select is(public.save_monthly_plan_entry(limit_payload||'{"cents":100}',0,gen_random_uuid(),'Valor de tipo inválido')->>'code',
  'VALIDATION_ERROR','Centavos em JSON numérico são recusados') from monthly_plan_case;
select is(public.save_monthly_plan_entry(limit_payload||'{"cents":"1000000000000000"}',0,gen_random_uuid(),'Valor grande demais')->>'code',
  'VALIDATION_ERROR','Centavos acima do limite são recusados') from monthly_plan_case;
select is(public.save_monthly_plan_entry(limit_payload||jsonb_build_object('categoryId',v.id),0,gen_random_uuid(),'Categoria indisponível')->>'code',
  'FORBIDDEN','Índice de consumo não usa categoria financiada, de renda, arquivada ou externa') from monthly_plan_case c
  cross join lateral (values(c.financing),(c.income_category),(c.archived),(c.external)) v(id);
select is(public.save_monthly_plan_entry(limit_payload||jsonb_build_object('categoryId',undecomposed),0,gen_random_uuid(),'Grupo não decomposto')->>'version',
  '1','Categoria gerencial sem decomposição permite limite próprio') from monthly_plan_case;

update monthly_plan_case set limit_receipt=public.save_monthly_plan_entry(limit_payload,0,limit_key,'Teto gerencial zero explícito');
select is(limit_receipt->>'version','1','FIN-54: teto zero é informado explicitamente') from monthly_plan_case;
select is((select jsonb_build_array(r.period,r.limit_cents,r.version) from public.monthly_limits_read r
    where r.id=(c.limit_receipt#>>'{data,id}')::uuid),
  '["2050-03-01","0",1]'::jsonb,'Limite zero não vira ausência no DTO') from monthly_plan_case c;
select is(public.save_monthly_plan_entry(limit_payload,0,limit_key,'Teto gerencial zero explícito'),limit_receipt,
  'Replay devolve o recibo sem duplicar o teto') from monthly_plan_case;
select is(public.save_monthly_plan_entry(limit_payload||'{"cents":"200"}',0,limit_key,'Teto gerencial zero explícito')->>'code',
  'IDEMPOTENCY_CONFLICT','Mesma chave com outro valor é recusada') from monthly_plan_case;
select is(public.save_monthly_plan_entry(limit_payload,0,gen_random_uuid(),'Duplicação concorrente do limite')->>'code',
  'VERSION_CONFLICT','Só há um limite por categoria e competência') from monthly_plan_case;
select is(public.save_monthly_plan_entry(limit_payload||'{"cents":"250000"}',1,gen_random_uuid(),'Revisar teto do mês')->>'version',
  '2','Revisão versionada atualiza o mesmo limite') from monthly_plan_case;
select is((select jsonb_build_array(r.limit_cents,r.version) from public.monthly_limits_read r
    where r.id=(c.limit_receipt#>>'{data,id}')::uuid),
  '["250000",2]'::jsonb,'Limite atualizado conserva identificador') from monthly_plan_case c;

select is(public.save_monthly_plan_entry(income_payload||'{"cents":"0"}',0,gen_random_uuid(),'Previsão sem valor')->>'code',
  'VALIDATION_ERROR','Receita prevista exige valor positivo') from monthly_plan_case;
select is(public.save_monthly_plan_entry(income_payload||'{"expectedOn":"2050-02-29"}',0,gen_random_uuid(),'Data civil inválida')->>'code',
  'VALIDATION_ERROR','Receita recusa data civil impossível') from monthly_plan_case;
select is(public.save_monthly_plan_entry(income_payload||'{"expectedOn":"2050-04-01"}',0,gen_random_uuid(),'Data em outro mês')->>'code',
  'VALIDATION_ERROR','Data esperada deve pertencer à competência informada') from monthly_plan_case;
select is(public.save_monthly_plan_entry(income_payload||'{"description":"  "}',0,gen_random_uuid(),'Descrição vazia')->>'code',
  'VALIDATION_ERROR','Receita prevista exige descrição') from monthly_plan_case;
update monthly_plan_case set income_receipt=public.save_monthly_plan_entry(income_payload,0,income_key,'Receita explícita planejada');
select is(income_receipt->>'version','1','FIN-55: previsão é registrada explicitamente') from monthly_plan_case;
select is(public.save_monthly_plan_entry(income_payload,0,income_key,'Receita explícita planejada'),income_receipt,
  'Replay da previsão mantém o ID sem duplicar') from monthly_plan_case;
select is((select jsonb_build_array(r.period,r.expected_on,r.description,r.cents,r.version) from public.expected_incomes_read r
    where r.id=(c.income_receipt#>>'{data,id}')::uuid),
  '["2050-03-01","2050-03-18","Receita sintética esperada","420000",1]'::jsonb,'Data civil, competência derivada e DTO textual')
  from monthly_plan_case c;
select is(public.read_income_basis('2050-03-01')->'weights','["700000","300000"]'::jsonb,
  'Receita prevista não altera renda confirmada para rateio');
select is(public.read_income_basis('2050-04-01',false)->>'status','unavailable',
  'Mês sem renda confirmada mantém denominador indisponível');

reset role;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,'2050-05-01','{"historico":"preservado"}'::jsonb from monthly_plan_case;
set local role authenticated;
select is(public.save_monthly_plan_entry(income_payload||jsonb_build_object('id',income_receipt#>>'{data,id}',
    'period','2050-05-01','expectedOn','2050-05-20'),1,gen_random_uuid(),'Mover ao mês fechado')->>'code',
  'PERIOD_CLOSED','Receita não migra para uma competência fechada') from monthly_plan_case;
select is(public.save_monthly_plan_entry(income_payload||jsonb_build_object('id',income_receipt#>>'{data,id}',
    'period','2050-04-01','expectedOn','2050-04-20','cents','430000'),1,gen_random_uuid(),'Ajustar o mês esperado')->>'version',
  '2','Receita pode mudar entre competências abertas') from monthly_plan_case;
select is((select jsonb_build_array(r.period,r.expected_on,r.cents,r.version) from public.expected_incomes_read r
    where r.id=(c.income_receipt#>>'{data,id}')::uuid),
  '["2050-04-01","2050-04-20","430000",2]'::jsonb,'Mudança conserva ID e recalcula mês pelo vencimento esperado') from monthly_plan_case c;
select is(public.save_monthly_plan_entry(income_payload||jsonb_build_object('id',income_receipt#>>'{data,id}'),1,gen_random_uuid(),'Editar versão desatualizada')->>'code',
  'VERSION_CONFLICT','Versão anterior não restaura previsão obsoleta') from monthly_plan_case;
select is((select e.changes#>>'{before,cents}' from public.audit_events e
    where e.entity_id=(c.income_receipt#>>'{data,id}')::uuid and e.changes#>>'{after,cents}'='430000'),
  '420000','Auditoria de edição conserva valores em centavos textuais') from monthly_plan_case c;

reset role;
insert into public.period_closures(household_id,period,snapshot)
  select c.household_id,p.period,'{"historico":"fechado"}'::jsonb from monthly_plan_case c
  cross join (values(date '2050-03-01'),(date '2050-04-01')) p(period);
set local role authenticated;
select is(public.save_monthly_plan_entry(limit_payload||'{"cents":"999"}',2,gen_random_uuid(),'Mexer no limite fechado')->>'code',
  'PERIOD_CLOSED','Competência fechada preserva limite') from monthly_plan_case;
select is(public.save_monthly_plan_entry(income_payload||jsonb_build_object('id',income_receipt#>>'{data,id}',
    'period','2050-06-01','expectedOn','2050-06-20'),2,gen_random_uuid(),'Mover para outro mês aberto')->>'code',
  'PERIOD_CLOSED','Receita antiga em competência fechada não muda de mês') from monthly_plan_case;
select is((select jsonb_build_array(r.period,r.cents,r.version) from public.expected_incomes_read r
    where r.id=(c.income_receipt#>>'{data,id}')::uuid),
  '["2050-04-01","430000",2]'::jsonb,'Falha de fechamento conserva valor, competência e versão') from monthly_plan_case c;
select is(public.read_income_basis('2050-04-01',false)->>'status','unavailable',
  'Receita planejada no próprio mês continua fora do denominador confirmado');

select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from public.monthly_limits_read r where r.id=(c.limit_receipt#>>'{data,id}')::uuid),
  0::bigint,'Outra família não lê limite') from monthly_plan_case c;
select is((select count(*) from public.expected_incomes_read r where r.id=(c.income_receipt#>>'{data,id}')::uuid),
  0::bigint,'Outra família não lê receita prevista') from monthly_plan_case c;
select is(public.save_monthly_plan_entry(income_payload||jsonb_build_object('id',income_receipt#>>'{data,id}'),
    2,gen_random_uuid(),'Tentar editar de outra família')->>'code',
  'FORBIDDEN','Outra família não edita receita prevista') from monthly_plan_case;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is(public.save_monthly_plan_entry(limit_payload,0,gen_random_uuid(),'Sessão ainda sem MFA')->>'code',
-- [MFA removido na 0054]   'MFA_REQUIRED','AAL1 não altera planejamento') from monthly_plan_case;
-- [MFA removido na 0054] select is((select count(*) from public.expected_incomes_read),0::bigint,'AAL1 não lê previsões');
reset role;
select is((select count(*) from private.payments),payments_before,'Planejar não cria pagamento') from monthly_plan_case;
select is((select count(*) from private.settlement_postings),postings_before,'Planejar não movimenta o acerto') from monthly_plan_case;
\endif

select * from finish();
rollback;
