begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_table('private','commitments','US-03-03: compromissos');
select has_table('private','obligations','US-03-03: obrigações');
select has_table('private','obligation_components','US-03-03: componentes');
select has_table('private','component_shares','US-03-03: responsabilidades');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
set local role authenticated;
-- [MFA removido na 0054] select is(public.preview_commitment('{}')->>'code','MFA_REQUIRED','AAL1 não acessa prévia financeira');
reset role;
select is(private.allocate_pair(9223372036854775807,1,1),array[4611686018427387904,4611686018427387903]::bigint[],'Rateio SQL conserva o limite bigint sem divisão arredondada');
select throws_ok(format('select private.allocate_pair(%s,%s,%s)',a,b,c),'22023',null,'Rateio recusa total/pesos inválidos')
  from (values('-1','1','1'),('1','-1','1'),('1','0','0'),('null','1','1')) v(a,b,c);
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1'
  where household_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.period_closures where household_id='11111111-1111-4111-8111-111111111111' and period='2038-03-01';
insert into private.income_periods(household_id,member_id,period,cents,confirmed,version)
  select household_id,id,'2038-03-01',case when member_order=0 then 700000 else 300000 end,true,1
  from public.household_members where household_id='11111111-1111-4111-8111-111111111111'
  on conflict(household_id,member_id,period) do update set cents=excluded.cents,confirmed=true,version=1;
create temp table purchase_case(payload jsonb,preview jsonb,result jsonb);
insert into purchase_case(payload) values ('{"description":"Compra sintética","period":"2038-03-01","dueDate":"2038-03-15","total":"80000","components":[{"description":"Componente sintético","kind":"BASE","cents":"80000","policy":{"mode":"INCOME_RATIO"}}]}');
grant select,update on purchase_case to authenticated;
set local role authenticated;
-- [MFA removido na 0054] select is(public.create_commitment('{}','{}',0,'40000000-0000-4000-8000-000000000001','Sem MFA')->>'code','MFA_REQUIRED','AAL1 não grava compra');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
update purchase_case set preview=public.preview_commitment(payload);
select is(preview->>'ok','true','Prévia financeira disponível em AAL2') from purchase_case;
update purchase_case set preview=preview->'data';
select is(preview->'shares','["56000","24000"]'::jsonb,'CT-01: mesma divisão 560/240 do domínio TS') from purchase_case;
select is(preview->'incomeBasis'->'weights','["700000","300000"]'::jsonb,'Snapshot usa pesos exatos, sem percentual arredondado') from purchase_case;
update purchase_case set result=public.create_commitment(payload,preview,0,'40000000-0000-4000-8000-000000000001','Compra sintética aprovada');
select is(result->>'ok','true','Compra e responsabilidades criadas atomicamente') from purchase_case;
select is(jsonb_typeof(to_jsonb(total)),'string','DTO de centavos textual') from public.obligations_read where id=(select (result->'data'->>'id')::uuid from purchase_case);
select is(snapshot->'shares','["56000","24000"]'::jsonb,'Obrigação mantém snapshot aprovado') from public.obligations_read where id=(select (result->'data'->>'id')::uuid from purchase_case);
select is((select sum(cents)::text from private.obligation_components where obligation_id=(p.result->'data'->>'id')::uuid),'80000','Soma dos componentes preserva total') from purchase_case p;
select is(public.create_commitment(payload,preview,0,'40000000-0000-4000-8000-000000000001','Compra sintética aprovada'),result,'Retry devolve o mesmo resultado') from purchase_case;
select is((select count(*)::int from public.audit_events where correlation_id=(p.result->>'correlationId')::uuid),1,'Retry não duplica auditoria') from purchase_case p;
select is(public.create_commitment(payload,preview,0,'40000000-0000-4000-8000-000000000001','Motivo alterado')->>'code','IDEMPOTENCY_CONFLICT','Chave não aceita outro payload') from purchase_case;
select is(public.create_commitment(payload,jsonb_set(preview,'{total}','"80001"'),0,'40000000-0000-4000-8000-000000000002','Prévia adulterada')->>'code','VERSION_CONFLICT','Prévia adulterada não é autoridade') from purchase_case;
select is(public.create_commitment(payload,preview,1,'40000000-0000-4000-8000-000000000003','Versão incorreta')->>'code','VERSION_CONFLICT','Criação exige versão zero') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{total}','"80001"'))->>'code','VALIDATION_ERROR','Um centavo não explicado impede aprovação') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{components,0,cents}','80000'))->>'code','VALIDATION_ERROR','JSON numérico não substitui DTO textual') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{components,0,policy}','{"mode":"CUSTOM_AMOUNT","amounts":["56000","23999"]}'))->>'code','VALIDATION_ERROR','Valores customizados devem fechar exatamente') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{components,0,policy}','{"mode":"CUSTOM_PERCENT","points":["invalid","10000"]}'))->>'code','VALIDATION_ERROR','Percentual malformado não executa cálculo') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{period}','"2020-01-01"'))->>'code','VALIDATION_ERROR','CT-02: renda ausente não vira 50/50') from purchase_case;
select is(public.preview_commitment(jsonb_set(jsonb_set(payload,'{period}','"2020-01-01"'),'{components,0,policy}','{"mode":"HALF"}'))->>'ok','true','Renda ausente permite outra regra explícita') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{components,0,policy}',policy))->'data'->'shares',expected,'Todos os modos SQL conservam o valor')
  from purchase_case cross join (values
    ('{"mode":"PERSONAL_A"}'::jsonb,'["80000","0"]'::jsonb),
    ('{"mode":"PERSONAL_B"}'::jsonb,'["0","80000"]'::jsonb),
    ('{"mode":"HALF"}'::jsonb,'["40000","40000"]'::jsonb),
    ('{"mode":"CUSTOM_PERCENT","points":["2500","7500"]}'::jsonb,'["20000","60000"]'::jsonb),
    ('{"mode":"CUSTOM_AMOUNT","amounts":["56000","24000"]}'::jsonb,'["56000","24000"]'::jsonb)
  ) v(policy,expected);
select is(public.preview_commitment('{"description":"Compra com encargos","period":"2038-03-01","dueDate":"2038-03-15","total":"900","components":[{"description":"Base","kind":"BASE","cents":"1000","policy":{"mode":"HALF"}},{"description":"Encargo de A","kind":"FEE","cents":"100","policy":{"mode":"PERSONAL_A"}},{"description":"Desconto de B","kind":"DISCOUNT","cents":"200","policy":{"mode":"PERSONAL_B"}}]}')->'data'->'shares','["600","300"]'::jsonb,'CT-47: encargo e desconto têm responsáveis próprios');
select is(public.preview_commitment('{"description":"Crédito excedente","period":"2038-03-01","dueDate":"2038-03-15","total":"25","components":[{"description":"Base","kind":"BASE","cents":"100","policy":{"mode":"HALF"}},{"description":"Desconto de A","kind":"DISCOUNT","cents":"75","policy":{"mode":"PERSONAL_A"}}]}')->>'code','VALIDATION_ERROR','Responsabilidade líquida negativa exige crédito separado');
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*)::int from public.obligations_read where id=(p.result->'data'->>'id')::uuid),0,'Outra família não lê obrigação') from purchase_case p;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is((select count(*)::int from public.obligations_read where id=(p.result->'data'->>'id')::uuid),0,'AAL1 não lê obrigação') from purchase_case p;
reset role;
set constraints all immediate;
set constraints all deferred;
select throws_ok(format('insert into private.obligations(household_id,commitment_id,sequence,period,due_date,total_cents,snapshot) values(%L,%L,2,%L,%L,1,%L)',
  '22222222-2222-4222-8222-222222222222',(select commitment_id from private.obligations where id=(p.result->'data'->>'id')::uuid),'2038-03-01','2038-03-15','{}'),
  '23503',null,'FK composta impede compromisso de outra família') from purchase_case p;
select throws_ok($$update private.component_shares set cents=cents+1 where component_id in(select id from private.obligation_components where obligation_id=(select (result->'data'->>'id')::uuid from purchase_case)); set constraints all immediate;$$,'23514',null,'Constraint adiada rejeita um centavo alterado fora do snapshot');
select throws_ok($$update private.obligations set snapshot=jsonb_set(snapshot,'{shares}','["1","79999"]') where id=(select (result->'data'->>'id')::uuid from purchase_case); set constraints all immediate;$$,'23514',null,'Snapshot líquido deve coincidir com os shares persistidos');
select throws_ok(format('insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot) values(%L,%L,%L,1,1,%L)',
  '11111111-1111-4111-8111-111111111111',(select id from private.obligation_components where obligation_id=(p.result->'data'->>'id')::uuid limit 1),
  (select id from public.household_members where user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'),'{}'),
  '23503',null,'FK composta impede share para integrante de outra família') from purchase_case p;
update private.income_periods set cents=0,version=version+1 where household_id='11111111-1111-4111-8111-111111111111' and period='2038-03-01' and member_id in(select id from public.household_members where member_order=0);
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(snapshot->'shares','["56000","24000"]'::jsonb,'CT-08: renda alterada não reescreve obrigação aprovada') from public.obligations_read where id=(select (result->'data'->>'id')::uuid from purchase_case);
select is(public.create_commitment(payload,preview,0,'40000000-0000-4000-8000-000000000004','Renda mudou na revisão')->>'code','VERSION_CONFLICT','Renda alterada após prévia exige nova revisão') from purchase_case;
select is(public.preview_commitment(payload)->'data'->'shares','["0","80000"]'::jsonb,'CT-03: renda de um integrante zero é válida') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{period}','"2038-04-01"'))->'data'->'incomeBasis'->>'status','projection','CT-48: projeção identificada') from purchase_case;
select is(public.preview_commitment(jsonb_set(payload,'{period}','"2038-04-01"'))->'data'->'incomeBasis'->>'sourcePeriod','2038-03-01','Projeção registra origem') from purchase_case;
select throws_ok($$update private.obligations set total_cents=1$$,'42501',null,'Sem DML financeiro direto');
update purchase_case set preview=public.preview_commitment(payload)->'data';
reset role;
insert into public.period_closures(household_id,period,snapshot) values('11111111-1111-4111-8111-111111111111','2038-03-01','{}');
set local role authenticated;
select is(public.create_commitment(payload,preview,0,'40000000-0000-4000-8000-000000000005','Mês fechado')->>'code','PERIOD_CLOSED','Mês fechado não recebe compra nova') from purchase_case;
select is(public.preview_commitment(payload)->>'code','PERIOD_CLOSED','Prévia também informa mês fechado') from purchase_case;
reset role;
update public.household_members set accepted_policy_version='outdated' where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
set local role authenticated;
select is((select count(*)::int from public.obligations_read),0,'Aceite vencido não lê obrigação');
select is(public.preview_commitment(payload)->>'code','FORBIDDEN','Aceite vencido não recebe prévia') from purchase_case;
select is((select count(*)::int from public.audit_events where action='commitment.create'),0,'Aceite vencido não lê histórico financeiro');
reset role;
set local role anon;
select throws_ok($$select public.preview_commitment('{}')$$,'42501',null,'Anon não executa RPC financeira');
reset role;
select * from finish();
rollback;
