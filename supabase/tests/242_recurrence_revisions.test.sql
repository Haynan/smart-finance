begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_function('public','preview_recurrence_revision',array['jsonb'],'US-07-02: prévia de revisão de ocorrência');
select has_function('public','save_recurrence_revision',array['jsonb','jsonb','integer','uuid','text'],'US-07-02: confirmação versionada');
select to_regprocedure('public.preview_recurrence_revision(jsonb)') is not null
  and to_regprocedure('public.save_recurrence_revision(jsonb,jsonb,integer,uuid,text)') is not null as recurrence_revision_ready \gset
\if :recurrence_revision_ready
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and m.user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

create temp table revision_case as select household_id, id as actor, gen_random_uuid() as category,
  gen_random_uuid() as command_key, null::uuid as recurrence, null::jsonb as payload, null::jsonb as preview, null::jsonb as receipt
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Reajuste sintético '||category,'CONSUMPTION' from revision_case;
grant select,update on revision_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update revision_case set recurrence=(public.create_recurrence(jsonb_build_object(
  'description','Conta reajustável sintética','kind','ADJUSTABLE','categoryId',category,'operationalPayerId',actor,
  'firstPeriod','2056-01-01','firstDueDate','2056-01-31','intervalMonths',1,'occurrenceCount',3,
  'regularCents','250000','responsibility','{"mode":"CUSTOM_AMOUNT","amounts":["175000","75000"]}'::jsonb),
  gen_random_uuid())#>>'{data,id}')::uuid;
select ok(recurrence is not null,'Cadastro produz a regra a revisar') from revision_case;
update revision_case set payload=jsonb_build_object('id',recurrence,'kind','AMOUNT','period','2056-02-01',
  'cents','262500','customAmounts',jsonb_build_array('183750'::text,'78750'::text));
select is(public.preview_recurrence_revision(payload||'{"customAmounts":null}')->>'code',
  'VALIDATION_ERROR','Valores absolutos exigem confirmação explícita do novo rateio') from revision_case;
select is(public.preview_recurrence_revision(payload||'{"period":"2056-04-01"}')->>'code',
  'VALIDATION_ERROR','Vigência além do fim de um contrato não grava versão sem efeito') from revision_case;
update revision_case set preview=public.preview_recurrence_revision(payload)->'data';
select is(jsonb_array_length(preview->'occurrences'),2,'Vigência em fevereiro inclui somente fevereiro e março') from revision_case;
select is(preview#>>'{occurrences,0,current,dueDate}','2056-02-29','Prévia preserva dia civil bissexto') from revision_case;
select is(preview#>>'{occurrences,0,next,cents}','262500','Próximo valor vem do reajuste confirmado') from revision_case;
select is(preview#>'{occurrences,0,next,shares}','["183750","78750"]'::jsonb,'Próxima divisão usa centavos confirmados') from revision_case;
select is(public.save_recurrence_revision(payload,preview,1,command_key,'A') ->>'code',
  'VALIDATION_ERROR','Reajuste exige motivo explícito') from revision_case;
select is(public.save_recurrence_revision(payload,preview#-'{occurrences,0}',1,command_key,'Reajuste contratual sintético')->>'code',
  'VERSION_CONFLICT','Prévia incompleta é recusada') from revision_case;

update revision_case set receipt=public.save_recurrence_revision(payload,preview,1,command_key,'Reajuste contratual sintético');
select is(receipt->>'version','2','Revisão cria versão efetiva') from revision_case;
select is(public.save_recurrence_revision(payload,preview,1,command_key,'Reajuste contratual sintético'),receipt,'Replay retorna recibo inicial') from revision_case;
select is(public.save_recurrence_revision(payload,preview,1,command_key,'Outra revisão sintética')->>'code',
  'IDEMPOTENCY_CONFLICT','Chave não pode confirmar outra intenção') from revision_case;

select results_eq(
  $$select period::text,original_amount_cents,regular_cents from public.recurrence_occurrences_read
    where recurrence_id=(select recurrence from revision_case) order by sequence$$,
  $$values ('2056-01-01'::text,'250000'::text,'250000'::text),
           ('2056-02-01','250000','262500'),('2056-03-01','250000','262500')$$,
  'Reajuste preserva as previsões originais e as competências anteriores');
select is((select count(*)::integer from public.audit_events where entity_id=recurrence and action='recurrence.revise'),
  1,'Uma chave gera um único evento de histórico') from revision_case;

update revision_case set payload=jsonb_build_object('id',recurrence,'kind','DUE_DATE','period','2056-02-01','dueDate','2056-03-02'),
  command_key=gen_random_uuid();
update revision_case set preview=public.preview_recurrence_revision(payload)->'data';
select is(public.save_recurrence_revision(payload,preview,2,command_key,'Vencimento informado no contrato')->>'version',
  '3','Confirma vencimento efetivo mantendo a âncora') from revision_case;
select results_eq(
  $$select original_due_date::text,due_date::text from public.recurrence_occurrences_read
    where recurrence_id=(select recurrence from revision_case) order by sequence$$,
  $$values ('2056-01-31'::text,'2056-01-31'::text),('2056-02-29','2056-03-02'),('2056-03-31','2056-03-31')$$,
  'Vencimento efetivo diferente não desloca as próximas ocorrências');
select is((select due_date::text from public.obligations_read where commitment_id=recurrence and period=date '2056-02-01'),
  '2056-03-02','Obrigação conciliável usa o mesmo vencimento efetivo') from revision_case;
select lives_ok('set constraints all immediate','A revisão do vencimento conserva o grafo no commit');
set constraints all deferred;

reset role;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,date '2056-04-01','{}'::jsonb from revision_case;
set local role authenticated;
select is(public.preview_recurrence_revision(payload||'{"dueDate":"2056-04-02"}')->>'code',
  'PERIOD_CLOSED','Prévia recusa um vencimento de destino fechado') from revision_case;

reset role;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,date '2056-02-01','{}'::jsonb from revision_case;
set local role authenticated;
select is(public.preview_recurrence_revision(payload)->>'code','PERIOD_CLOSED',
  'Clicar direto em prévia de mês fechado não permite revisar a obrigação') from revision_case;
reset role;
insert into private.income_periods(household_id,member_id,period,cents,confirmed)
  select m.household_id,m.id,date '2057-01-01',100,true
  from public.household_members m join revision_case r on r.household_id=m.household_id where m.active;
set local role authenticated;
update revision_case set recurrence=(public.create_recurrence(jsonb_build_object(
  'description','Conta sintética proporcional','kind','FIXED','categoryId',category,'operationalPayerId',actor,
  'firstPeriod','2057-01-01','firstDueDate','2057-01-31','intervalMonths',1,'occurrenceCount',1,
  'regularCents','10000','responsibility','{"mode":"INCOME_RATIO"}'::jsonb),
  gen_random_uuid())#>>'{data,id}')::uuid;
update revision_case set payload=jsonb_build_object('id',recurrence,'kind','AMOUNT','period','2057-01-01',
  'cents','15000','customAmounts',null),command_key=gen_random_uuid();
update revision_case set preview=public.preview_recurrence_revision(payload)->'data';
select is(preview#>'{occurrences,0,next,shares}','["7500","7500"]'::jsonb,'Prévia calcula a divisão com renda vigente') from revision_case;
reset role;
update private.income_periods set cents=200,version=version+1
  where household_id=(select household_id from revision_case) and period=date '2057-01-01';
set local role authenticated;
select is(public.save_recurrence_revision(payload,preview,1,command_key,'Reajuste proporcional sintético')->>'code',
  'VERSION_CONFLICT','Mudança dos pesos confirmados invalida a prévia mesmo com mesmos centavos') from revision_case;
reset role;
\endif
select * from finish();
rollback;
