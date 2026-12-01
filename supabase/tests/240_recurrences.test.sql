begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_function('public','create_recurrence',array['jsonb','uuid'],'US-07-01: cadastrar recorrência');
select has_function('public','set_recurrence_charge',array['uuid','date','text','integer','uuid','text'],'US-07-01: registrar cobrança variável pontual');
select has_view('public','recurrences_read','US-07-01: expor recorrências autorizadas');
select has_view('public','recurrence_charges_read','US-07-01: expor cobranças por competência');
select has_table('private','amount_versions','FIN-30: preservar valores regulares por vigência');

select to_regprocedure('public.create_recurrence(jsonb,uuid)') is not null
  and to_regprocedure('public.set_recurrence_charge(uuid,date,text,integer,uuid,text)') is not null
  and to_regclass('public.recurrences_read') is not null
  and to_regclass('public.recurrence_charges_read') is not null
  and to_regclass('private.amount_versions') is not null as recurrence_schema_ready \gset
\if :recurrence_schema_ready
create temp table recurrence_case as select
  household_id, id as actor, gen_random_uuid() as account, gen_random_uuid() as category,
  (select id from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') as expense_owner,
  (select id from public.household_members where user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc') as outside_owner,
  gen_random_uuid() as wrong_category, gen_random_uuid() as archived_category, gen_random_uuid() as other_account,
  gen_random_uuid() as fixed_key, gen_random_uuid() as variable_key, gen_random_uuid() as charge_key,
  null::jsonb as payload,null::jsonb as fixed_receipt,null::jsonb as variable_receipt,
  null::jsonb as adjustable_receipt,null::jsonb as charge_receipt,null::jsonb as end_receipt,
  (select count(*) from private.obligations o join private.commitments c on c.id=o.commitment_id where c.kind<>'RECURRENCE') as obligations_before,
  (select count(*) from private.payments) as payments_before
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account,household_id,'Cartão de recorrência '||account,'CREDIT_CARD','INDIVIDUAL',actor from recurrence_case;
insert into private.accounts(id,household_id,name,type,ownership)
  select other_account,'22222222-2222-4222-8222-222222222222','Conta externa '||other_account,'BANK','JOINT' from recurrence_case;
insert into private.categories(id,household_id,name,kind,archived)
  select c.id,r.household_id,'Categoria de recorrência '||c.id,c.kind,c.archived from recurrence_case r
  cross join lateral (values (category,'CONSUMPTION',false),(wrong_category,'INCOME',false),(archived_category,'CONSUMPTION',true)) as c(id,kind,archived);
update recurrence_case set payload=jsonb_build_object('description','Conta sintética recorrente','kind','FIXED',
  'categoryId',category,'accountId',account,'beneficiary',null,'operationalPayerId',actor,
  'firstPeriod','2040-01-01','firstDueDate','2040-02-29','intervalMonths',1,'occurrenceCount',null,
  'regularCents','10000','estimatedCents',null,'adjustmentIndex',null,'reviewMonth',null,'reminderDays',0,
  'responsibility','{"mode":"HALF"}'::jsonb);
grant select,update on recurrence_case to authenticated;

select ok(not has_function_privilege('anon','public.create_recurrence(jsonb,uuid)','EXECUTE'),'Sessão anônima não cadastra recorrência');
select ok(not has_function_privilege('service_role','public.set_recurrence_charge(uuid,date,text,integer,uuid,text)','EXECUTE'),'Serviço não registra cobrança');
select ok(not has_table_privilege('authenticated','private.amount_versions','UPDATE'),'Histórico sem escrita direta pelo cliente');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;

select is(public.create_recurrence(payload- 'regularCents',gen_random_uuid())->>'code','VALIDATION_ERROR','Fixa exige valor conhecido') from recurrence_case;
select is(public.create_recurrence(payload||'{"kind":"ADJUSTABLE","regularCents":null}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Reajustável exige valor inicial') from recurrence_case;
select is(public.create_recurrence(payload||'{"regularCents":10000}',gen_random_uuid())->>'code','VALIDATION_ERROR','Centavos JSON devem ser string') from recurrence_case;
select is(public.create_recurrence(payload||'{"firstDueDate":"2041-02-29"}',gen_random_uuid())->>'code','VALIDATION_ERROR','Vencimento civil inválido é recusado') from recurrence_case;
select is(public.create_recurrence(payload||'{"intervalMonths":2.5}',gen_random_uuid())->>'code','VALIDATION_ERROR','Intervalo fracionário é recusado') from recurrence_case;
select is(public.create_recurrence(payload||'{"kind":"VARIABLE","regularCents":null,"estimatedCents":"10000",
    "responsibility":{"mode":"CUSTOM_AMOUNT","amounts":["5000","5000"]}}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Estimativa variável não sustenta rateio por valor absoluto') from recurrence_case;
select is(public.create_recurrence(payload||'{"responsibility":{"mode":"CUSTOM_AMOUNT","amounts":["5000","4000"]}}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Rateio absoluto deve corresponder ao valor regular') from recurrence_case;
select is(public.create_recurrence(payload||'{"adjustmentIntervalMonths":12}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Periodicidade de reajuste exige tipo reajustável') from recurrence_case;
select is(public.create_recurrence(payload||'{"kind":"ADJUSTABLE","adjustmentIntervalMonths":121}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Periodicidade informativa tem limite de 120 meses') from recurrence_case;
select is(public.create_recurrence(payload||'{"kind":"ADJUSTABLE","reviewDate":"2041-02-29"}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','A revisão tem data civil válida') from recurrence_case;
select is(public.create_recurrence(payload||'{"endPeriod":"2039-12-01"}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Fim por data não antecede a primeira competência') from recurrence_case;
select is(public.create_recurrence(payload||'{"endPeriod":"2040-12-01","occurrenceCount":12}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','O fim usa data ou quantidade, em campos mutuamente exclusivos') from recurrence_case;
select is(public.create_recurrence(payload||'{"responsibility":{"mode":"CUSTOM_PERCENT","points":["6000","5000"]}}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Percentuais devem fechar em 100%') from recurrence_case;
select is(public.create_recurrence(payload||jsonb_build_object('categoryId',wrong_category),gen_random_uuid())->>'code',
  'FORBIDDEN','Categoria de renda não classifica conta recorrente') from recurrence_case;
select is(public.create_recurrence(payload||jsonb_build_object('categoryId',archived_category),gen_random_uuid())->>'code',
  'FORBIDDEN','Categoria arquivada não aceita nova recorrência') from recurrence_case;
select is(public.create_recurrence(payload||jsonb_build_object('accountId',other_account),gen_random_uuid())->>'code',
  'FORBIDDEN','Conta de outra família não pode ser usada') from recurrence_case;
select is(public.create_recurrence(payload||jsonb_build_object('operationalPayerId',gen_random_uuid()),gen_random_uuid())->>'code',
  'FORBIDDEN','Responsável precisa ser integrante ativo da família') from recurrence_case;
select is(public.create_recurrence(payload||jsonb_build_object('expenseOwnerId',outside_owner),gen_random_uuid())->>'code',
  'FORBIDDEN','Titular de outra família é recusado') from recurrence_case;
select is(public.create_recurrence(payload||'{"expenseOwnerId":42}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Identificador da titularidade deve ser UUID ou nulo') from recurrence_case;
reset role;
update public.household_members set active=false where id=(select expense_owner from recurrence_case);
set local role authenticated;
select is(public.create_recurrence(payload||jsonb_build_object('expenseOwnerId',expense_owner),gen_random_uuid())->>'code',
  'FORBIDDEN','Titular inativo da família é recusado') from recurrence_case;
reset role;
update public.household_members set active=true where id=(select expense_owner from recurrence_case);
set local role authenticated;

update recurrence_case set fixed_receipt=public.create_recurrence(payload,fixed_key);
select is(fixed_receipt->>'version','1','Fixa com valor inicial é cadastrada') from recurrence_case;
select is(public.create_recurrence(payload,fixed_key),fixed_receipt,'Repetir a chave devolve o recibo da criação') from recurrence_case;
select is(public.create_recurrence(payload||'{"regularCents":"11000"}',fixed_key)->>'code',
  'IDEMPOTENCY_CONFLICT','Repetir a chave com outro valor não altera contrato') from recurrence_case;
select results_eq(
  $$select kind,regular_cents,first_period::text,first_due_date::text,reminder_days::integer
    from public.recurrences_read where id=(select (fixed_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  $$values ('FIXED'::text,'10000'::text,'2040-01-01'::text,'2040-02-29'::text,0)$$,
  'Fixa preserva a competência, o vencimento em outro mês e a antecedência zero');
select ok((select changes->'after' ? 'expenseOwnerId' and changes#>>'{after,expenseOwnerId}' is null
    from public.audit_events where entity_id=(c.fixed_receipt#>>'{data,id}')::uuid and action='recurrence.create'),
  'Cadastro sem titular individual audita titularidade da família') from recurrence_case c;
update recurrence_case set fixed_receipt=public.create_recurrence(payload||jsonb_build_object('expenseOwnerId',expense_owner),gen_random_uuid());
select is((select jsonb_build_array(to_jsonb(r)->>'expense_owner_id',r.operational_payer_id,r.responsibility->>'mode')
    from public.recurrences_read r where r.id=(c.fixed_receipt#>>'{data,id}')::uuid),
  jsonb_build_array(c.expense_owner,c.actor,'HALF'::text),
  'FIN-27: titular individual é independente do pagador e da regra de rateio') from recurrence_case c;
select is((select changes#>>'{after,expenseOwnerId}' from public.audit_events
    where entity_id=(c.fixed_receipt#>>'{data,id}')::uuid and action='recurrence.create'),
  expense_owner::text,'Auditoria preserva o titular individual') from recurrence_case c;
select is(public.create_recurrence(payload||'{"responsibility":{"mode":"CUSTOM_AMOUNT","amounts":["7000","3000"]}}',gen_random_uuid())->>'version',
  '1','FIN-10: fixa aceita rateio absoluto que fecha exatamente o valor regular') from recurrence_case;

update recurrence_case set adjustable_receipt=public.create_recurrence(payload||
  '{"kind":"ADJUSTABLE","intervalMonths":12,"occurrenceCount":3,"reviewMonth":2,"regularCents":"12345"}',gen_random_uuid());
select results_eq(
  $$select kind,regular_cents,adjustment_index,review_month::integer,interval_months::integer,occurrence_count::integer
    from public.recurrences_read where id=(select (adjustable_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  $$values ('ADJUSTABLE'::text,'12345'::text,null::text,2,12,3)$$,
  'Reajustável anual informa mês de revisão e termina após a quantidade definida, com índice ausente');
update recurrence_case set adjustable_receipt=public.create_recurrence(payload||
  '{"kind":"ADJUSTABLE","adjustmentIndex":"IPCA","adjustmentIntervalMonths":12,"adjustmentEvidence":" Cláusula de locação ",
    "reviewDate":"2041-02-28","responsibility":{"mode":"CUSTOM_AMOUNT","amounts":["10000","0"]}}',gen_random_uuid());
select results_eq(
  $$select adjustment_index,to_jsonb(r)->>'adjustment_interval_months',to_jsonb(r)->>'adjustment_evidence',to_jsonb(r)->>'review_date'
    from public.recurrences_read r where id=(select (adjustable_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  $$values ('IPCA'::text,'12'::text,'Cláusula de locação'::text,'2041-02-28'::text)$$,
  'FIN-31: reajustável preserva índice, periodicidade, evidência e data como dados contratuais informativos');

select is(public.create_recurrence(payload||'{"kind":"VARIABLE","estimatedCents":"9000"}',gen_random_uuid())->>'code',
  'VALIDATION_ERROR','Variável não cadastra valor regular inventado') from recurrence_case;
select is(public.create_recurrence(payload||'{"kind":"VARIABLE","regularCents":null}',gen_random_uuid())->>'version',
  '1','Variável aceita estimativa ausente') from recurrence_case;
update recurrence_case set variable_receipt=public.create_recurrence(payload||
  '{"kind":"VARIABLE","regularCents":null,"estimatedCents":"9000","intervalMonths":2,"occurrenceCount":3,
    "responsibility":{"mode":"INCOME_RATIO"}}',variable_key);
select results_eq(
  $$select kind,regular_cents,estimated_cents,responsibility->>'mode'
    from public.recurrences_read where id=(select (variable_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  $$values ('VARIABLE'::text,null::text,'9000'::text,'INCOME_RATIO'::text)$$,
  'Variável mantém orçamento separado e aceita política de renda antes de confirmação da competência');
select is(public.set_recurrence_charge((fixed_receipt#>>'{data,id}')::uuid,'2040-01-01','11000',1,gen_random_uuid(),'Cobrança informada')->>'code',
  'VALIDATION_ERROR','Cobrança avulsa é exclusiva da modalidade variável') from recurrence_case;
select is(public.set_recurrence_charge((variable_receipt#>>'{data,id}')::uuid,'2040-02-01','11000',1,gen_random_uuid(),'Cobrança fora de ciclo')->>'code',
  'VALIDATION_ERROR','Cobrança fora do intervalo é recusada') from recurrence_case;
select is(public.set_recurrence_charge((variable_receipt#>>'{data,id}')::uuid,'2040-07-01','11000',1,gen_random_uuid(),'Cobrança após fim')->>'code',
  'VALIDATION_ERROR','Cobrança após a última ocorrência é recusada') from recurrence_case;
update recurrence_case set end_receipt=public.create_recurrence(payload||
  '{"kind":"VARIABLE","regularCents":null,"intervalMonths":2,"endPeriod":"2040-03-01"}',gen_random_uuid());
select is((select to_jsonb(r)->>'end_period' from public.recurrences_read r where id=(c.end_receipt#>>'{data,id}')::uuid),
  '2040-03-01','FIN-28: fim por competência preserva a data definida') from recurrence_case c;
select is(public.set_recurrence_charge((end_receipt#>>'{data,id}')::uuid,'2040-03-01','10000',1,gen_random_uuid(),'Última cobrança')->>'version',
  '2','Fim por competência inclui a última cobrança do ciclo') from recurrence_case;
select is(public.set_recurrence_charge((end_receipt#>>'{data,id}')::uuid,'2040-05-01','10000',2,gen_random_uuid(),'Cobrança após fim')->>'code',
  'VALIDATION_ERROR','Fim por competência bloqueia a próxima cobrança') from recurrence_case;
update recurrence_case set charge_receipt=public.set_recurrence_charge((variable_receipt#>>'{data,id}')::uuid,'2040-03-01','11234',1,charge_key,'Cobrança informada');
select is(charge_receipt->>'version','2','Cobrança avança a versão da recorrência') from recurrence_case;
select is(public.set_recurrence_charge((variable_receipt#>>'{data,id}')::uuid,'2040-03-01','11234',1,charge_key,'Cobrança informada'),
  charge_receipt,'Replay da cobrança devolve o recibo mesmo com versão anterior') from recurrence_case;
select is(public.set_recurrence_charge((variable_receipt#>>'{data,id}')::uuid,'2040-03-01','11500',1,charge_key,'Cobrança informada')->>'code',
  'IDEMPOTENCY_CONFLICT','Reaproveitar chave com outra cobrança é recusado') from recurrence_case;
select is(public.set_recurrence_charge((variable_receipt#>>'{data,id}')::uuid,'2040-03-01','11500',1,gen_random_uuid(),'Cobrança informada')->>'code',
  'VERSION_CONFLICT','Duas edições da mesma versão não se sobrescrevem') from recurrence_case;
select results_eq(
  $$select period::text,cents from public.recurrence_charges_read
    where recurrence_id=(select (variable_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  $$values ('2040-03-01'::text,'11234'::text)$$,'Cobrança vale para uma única competência');
select is((select estimated_cents from public.recurrences_read where id=(c.variable_receipt#>>'{data,id}')::uuid),
  '9000','Cobrança real preserva estimativa de competências seguintes') from recurrence_case c;
select is((select changes#>>'{after,cents}' from public.audit_events
    where entity_id=(c.variable_receipt#>>'{data,id}')::uuid and action='recurrence.charge'),
  '11234','Auditoria registra valor pontual em centavos textuais') from recurrence_case c;

select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is(public.create_recurrence(payload,gen_random_uuid())->>'code','MFA_REQUIRED','AAL1 não cadastra') from recurrence_case;
-- [MFA removido na 0054] select is((select count(*) from public.recurrences_read),0::bigint,'AAL1 não lê recorrências');
-- [MFA removido na 0054] select is((select count(*) from public.recurrence_charges_read),0::bigint,'AAL1 não lê cobranças');
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(public.set_recurrence_charge((variable_receipt#>>'{data,id}')::uuid,'2040-03-01','12000',2,gen_random_uuid(),'Outra família')->>'code',
  'FORBIDDEN','Outra família não altera a recorrência') from recurrence_case;
select is((select count(*) from public.recurrences_read where id=(c.fixed_receipt#>>'{data,id}')::uuid),0::bigint,
  'Outra família não lê a recorrência') from recurrence_case c;
select is((select count(*) from public.recurrence_charges_read where recurrence_id=(c.variable_receipt#>>'{data,id}')::uuid),0::bigint,
  'Outra família não lê a cobrança') from recurrence_case c;
reset role;

select throws_ok($$update private.recurrences set expense_owner_id=(select outside_owner from recurrence_case)
    where id=(select (fixed_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  '23503',null,'FK composta impede titular de outra família mesmo fora do comando público');
select results_eq(
  $$select effective_period::text,cents from private.amount_versions
    where recurrence_id=(select (fixed_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  $$values ('2040-01-01'::text,10000::bigint)$$,'Valor inicial começa na primeira competência, mesmo quando futura');
select is((select count(*) from private.amount_versions where recurrence_id=(c.variable_receipt#>>'{data,id}')::uuid),0::bigint,
  'Variável não cria histórico de valor regular artificial') from recurrence_case c;
select throws_ok($$update private.amount_versions set cents=5
    where recurrence_id=(select (fixed_receipt#>>'{data,id}')::uuid from recurrence_case)$$,
  '42501',null,'Valor de uma vigência registrada é imutável');
select is((select count(*) from private.obligations o join private.commitments c on c.id=o.commitment_id where c.kind<>'RECURRENCE'),
  obligations_before,'Cadastro e cobrança preservam as obrigações de outros compromissos') from recurrence_case;
select is((select count(*) from private.payments),payments_before,'Cadastro e cobrança não gravam pagamentos') from recurrence_case;
\endif

select * from finish();
rollback;
