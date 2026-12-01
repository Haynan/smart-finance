begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_table('private','third_party_card_terms','Duas agendas têm vínculo de família e titular documentados');
select to_regprocedure('public.create_third_party_card(jsonb,jsonb,integer,uuid,text)') is not null as card_ready \gset
\if :card_ready
create temp table card_guard as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'guard-a-'||gen_random_uuid()||'@example.test' email_a,'guard-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() category,gen_random_uuid() inactive_category,
  gen_random_uuid() financing_category,gen_random_uuid() cash,gen_random_uuid() creditor,gen_random_uuid() request_key,
  null::jsonb payload,null::jsonb preview,null::jsonb receipt,null::uuid acquisition_obligation,null::uuid repayment_obligation;
select private.initialize_household(household_id,'Proteções sintéticas do titular',email_a,email_b) from card_guard;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from card_guard
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from card_guard;
update card_guard c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from card_guard)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select cash,household_id,'Espécie sintética','CASH','INDIVIDUAL',actor_a from card_guard;
insert into private.categories(id,household_id,name,kind,archived)
  select category,household_id,'Consumo sintético','CONSUMPTION',false from card_guard
  union all select inactive_category,household_id,'Consumo arquivado sintético','CONSUMPTION',true from card_guard
  union all select financing_category,household_id,'Financiamento sintético','FINANCING',false from card_guard;
insert into private.third_parties(id,household_id,name)
  select creditor,household_id,'Titular sintético existente' from card_guard;
update card_guard set payload=jsonb_build_object('description','Plano sintético com centavos','creditor',jsonb_build_object('kind','EXISTING','id',creditor),
  'categoryId',category,'acquiredOn','2055-11-30','acquisitionCents','13','chargesCents','3','responsibility','{"mode":"HALF"}'::jsonb,
  'acquisition','{"firstDueDate":"2055-12-31","installmentCount":3}'::jsonb,'repayment','{"firstDueDate":"2055-12-10","installmentCount":3}'::jsonb);
grant select,update on card_guard to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from card_guard;
set local role authenticated;
select is(public.preview_third_party_card(jsonb_set(payload,'{categoryId}',to_jsonb(gen_random_uuid())))->>'ok','false','Categoria de outra família ou ausente é recusada') from card_guard;
select is(public.preview_third_party_card(jsonb_set(payload,'{categoryId}',to_jsonb(inactive_category)))->>'code','VALIDATION_ERROR','Categoria arquivada indisponível') from card_guard;
select is(public.preview_third_party_card(jsonb_set(payload,'{categoryId}',to_jsonb(financing_category)))->>'code','VALIDATION_ERROR','Aquisição precisa categoria de consumo ativa') from card_guard;
select is(public.preview_third_party_card(jsonb_set(payload,'{creditor,id}',to_jsonb(gen_random_uuid())))->>'ok','false','Titular externo à família indisponível') from card_guard;
select is(public.preview_third_party_card(jsonb_set(payload,'{acquisition,installmentCount}','361'))->>'code','VALIDATION_ERROR','Cada agenda tem limite próprio de 360') from card_guard;
select is(public.preview_third_party_card(jsonb_set(payload,'{repayment,installmentCount}','17'))->>'code','VALIDATION_ERROR','Vencimento com valor de zero centavos é recusado') from card_guard;
select is(public.preview_third_party_card(payload||'{"responsibility":{"mode":"CUSTOM_AMOUNT","amounts":["8","8"]}}')->>'code','VALIDATION_ERROR','Cotas personalizadas precisam fechar aquisição, sem encargos') from card_guard;
select is(public.preview_third_party_card(payload||'{"acquiredOn":"2055-02-29"}')->>'code','VALIDATION_ERROR','Data civil inválida é recusada') from card_guard;
update card_guard set preview=public.preview_third_party_card(payload)->'data';
select is((select jsonb_agg(x.value->'shares' order by x.seq) from jsonb_array_elements(preview#>'{acquisition,installments}') with ordinality x(value,seq)),
  '[["2","2"],["2","2"],["3","2"]]'::jsonb,'Rateio usa deltas de prefixo no calendário da aquisição') from card_guard;
select is(public.create_third_party_card(payload,preview,1,request_key,'Versão inválida sintética')->>'code','VERSION_CONFLICT','Criação exige versão zero') from card_guard;
select is(public.create_third_party_card(payload,preview||'{"incomeBasis":{"status":"tampered"}}',0,request_key,'Prévia adulterada sintética')->>'code',
  'VERSION_CONFLICT','CAS rejeita prévia adulterada') from card_guard;
reset role;
insert into public.period_closures(household_id,period,snapshot)
  select household_id,'2056-01-01','{}'::jsonb from card_guard;
set local role authenticated;
select is(public.preview_third_party_card(payload)->>'code','PERIOD_CLOSED','Competência fechada de qualquer agenda suspende registro') from card_guard;
select is(public.create_third_party_card(payload,preview,0,request_key,'Tentar aprovar competência fechada')->>'code',
  'PERIOD_CLOSED','Writer revalida competência após prévia') from card_guard;
reset role;
update public.period_closures c set reopened_at=now() from card_guard g where c.household_id=g.household_id and c.period=date '2056-01-01';
set local role authenticated;
update card_guard set receipt=public.create_third_party_card(payload,preview,0,request_key,'Aprovar duas agendas sintéticas');
select is(receipt->>'ok','true','Cadastro de duas agendas autorizado') from card_guard;
update card_guard c set acquisition_obligation=(select obligation_id from public.third_party_card_installments_read
  where card_id=(c.receipt#>>'{data,id}')::uuid and plan_kind='ACQUISITION' and sequence=1),
  repayment_obligation=(select obligation_id from public.third_party_card_installments_read
  where card_id=(c.receipt#>>'{data,id}')::uuid and plan_kind='REPAYMENT' and sequence=1);
select is((select count(*) from public.obligations_read o where o.id=c.acquisition_obligation and o.commitment_kind='THIRD_PARTY_ACQUISITION'),1::bigint,
  'Leitura comum distingue aquisição no cartão de terceiro') from card_guard c;
select is((select count(*) from public.obligations_history_read o where o.id=c.repayment_obligation and o.commitment_kind='THIRD_PARTY_CARD'),1::bigint,
  'Histórico comum distingue reembolso no cartão de terceiro') from card_guard c;
select is(public.record_manual_entry(jsonb_build_object('accountId',c.cash,'date','2055-12-10','direction','OUT','cents','1',
  'description','Saída genérica sintética','economicType','EXPENSE','payerId',c.actor_a,'operatorId',null,
  'categoryId',c.category,'obligationId',o.target),0,gen_random_uuid(),'Tentar saída comum contra cartão alheio')->>'code',
  'VALIDATION_ERROR','Saída comum não vincula parcela de '||o.label)
  from card_guard c cross join lateral (values(c.acquisition_obligation,'aquisição'),(c.repayment_obligation,'reembolso')) o(target,label);
select is((public.list_reconciliation_targets(date '2055-12-01',1)#>>'{data,total}')::int,1,
  'A fila integrada oferece somente o reembolso, mantendo a compra fora da conciliação');
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from card_guard;
-- [MFA removido na 0054] select is(public.preview_third_party_card(payload)->>'code','MFA_REQUIRED','AAL1 não acessa prévia') from card_guard;
-- [MFA removido na 0054] select is((select count(*) from public.third_party_cards_read),0::bigint,'RLS impede AAL1 no detalhe');
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from public.third_party_cards_read l where l.household_id=c.household_id),0::bigint,'Outra família não lê acordo') from card_guard c;
select is((select count(*) from public.third_party_card_installments_read i where i.household_id=c.household_id),0::bigint,'Outra família não lê parcelas') from card_guard c;
select is(public.create_third_party_card(payload,preview,0,request_key,'Tentar reutilizar prova em outra família')->>'ok','false',
  'Outra família não reutiliza a prévia possuída') from card_guard;
reset role;
select ok(not has_function_privilege('anon','public.preview_third_party_card(jsonb)','EXECUTE')
  and not has_function_privilege('service_role','public.create_third_party_card(jsonb,jsonb,integer,uuid,text)','EXECUTE')
  and not has_table_privilege('authenticated','private.third_party_card_terms','INSERT'),'Escrita só pelo comando autenticado');
\endif
select * from finish();
rollback;
