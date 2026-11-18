begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','preview_cash_loan',array['jsonb'],'US-09-01: prévia da entrada, saldo anterior e agenda');
select has_function('public','create_cash_loan',array['jsonb','jsonb','integer','uuid','text'],'US-09-01: criar empréstimo atomicamente');
select has_view('public','cash_loans_read','US-09-01: leitura RLS de dívidas');
select to_regprocedure('public.create_cash_loan(jsonb,jsonb,integer,uuid,text)') is not null as loan_ready \gset
\if :loan_ready
create temp table loan_case as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'bank-a-'||gen_random_uuid()||'@example.test' email_a,'bank-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref,gen_random_uuid() cash;
select private.initialize_household(household_id,'Empréstimos sintéticos isolados',email_a,email_b) from loan_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from loan_case
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from loan_case;
update loan_case c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from loan_case)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético para quitação','BANK','INDIVIDUAL',actor_a from loan_case;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select cash,household_id,'Espécie sintética para recebimento','CASH','INDIVIDUAL',actor_a from loan_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Despesa sintética para quitação','CONSUMPTION' from loan_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from loan_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'bank-synthetic-reconciliation' from loan_case;

create temp table loan_items(label text primary key,id uuid default gen_random_uuid(),source_cents bigint,terms jsonb,
  payload jsonb,preview jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into loan_items(label,source_cents,terms) values
  ('new',120000,'{"principalCents":"120000","chargesCents":"101","totalToRepayCents":"120101","forgiveness":null,
    "firstDueDate":"2055-12-10","installmentCount":6,"responsibility":{"mode":"INCOME_RATIO"}}'),
  ('old',null,'{"principalCents":"240000","chargesCents":"0","totalToRepayCents":"240000","forgiveness":null,
    "firstDueDate":"2057-01-31","installmentCount":4,"responsibility":{"mode":"HALF"}}'),
  ('unknown',null,'{"principalCents":null,"chargesCents":null,"totalToRepayCents":null,"forgiveness":null,
    "firstDueDate":"2024-01-30","installmentCount":1,"responsibility":{"mode":"HALF"}}'),
  ('large forgiveness',123456,'{"principalCents":"123456","chargesCents":"87654","totalToRepayCents":"5",
    "forgiveness":{"cents":"211105","reason":"Perdão sintético informado"},"firstDueDate":"2058-01-31","installmentCount":5,
    "responsibility":{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}}');
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select i.id,c.household_id,c.bank,'PLUGGY','2055-11-20',date '2055-11-20',
    'Entrada bancária sintética '||i.label,i.source_cents,'IN','UNCLASSIFIED','POSTED',c.actor_a,i.source_cents,'BRL'
    from loan_items i cross join loan_case c where i.source_cents is not null;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select c.household_id,c.ref,i.id::text,i.id,'{}' from loan_items i cross join loan_case c where i.source_cents is not null;
grant select,update on loan_items,loan_case to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from loan_case;
set local role authenticated;
select is(public.set_income_period(actor_a,'2055-11-01','700000',0,gen_random_uuid(),'Confirmar renda sintética A',true)->>'ok',
  'true','Fixture confirma renda A') from loan_case;
select is(public.set_income_period(actor_b,'2055-11-01','300000',0,gen_random_uuid(),'Confirmar renda sintética B',true)->>'ok',
  'true','Fixture confirma renda B') from loan_case;
update loan_items i set payload=i.terms||jsonb_build_object('description','Empréstimo sintético '||i.label,
  'creditor',jsonb_build_object('kind','NEW','name','Credor sintético '||i.label),'contractDate',case when i.label='unknown' then '2023-12-20' else '2055-11-20' end,
  'receipt',case when i.source_cents is not null then jsonb_build_object('kind','NEW','transactionId',i.id,'transactionVersion',1,'confirmCash',false)
    when i.label='old' then '{"kind":"OPENING","asOfDate":"2057-01-01","balanceCents":"160000","remainingPrincipalCents":"160000",
      "remainingChargesCents":"0","priorPaidCount":2,"priorPaidCents":"80000"}'::jsonb
    else '{"kind":"OPENING","asOfDate":"2024-02-01","balanceCents":"99","remainingPrincipalCents":null,
      "remainingChargesCents":null,"priorPaidCount":null,"priorPaidCents":"10"}'::jsonb end);
select is(public.preview_cash_loan(i.payload||'{"forgiveness":null}')->>'code','VALIDATION_ERROR',
  'Desconto ou perdão explícito é obrigatório quando o líquido é menor que o principal') from loan_items i where i.label='large forgiveness';
select is(public.preview_cash_loan(i.payload||'{"chargesCents":null,"totalToRepayCents":"239999"}')->>'code','VALIDATION_ERROR',
  'Total original menor que o principal exige perdão mesmo sem encargo conhecido') from loan_items i where i.label='old';
select is(public.preview_cash_loan(i.payload||jsonb_build_object('receipt',i.payload->'receipt'||'{"balanceCents":"240000","remainingPrincipalCents":"240000"}'))->>'code',
  'VALIDATION_ERROR','CT-55: saldo mais valor pago deve fechar o total declarado') from loan_items i where i.label='old';
select is(public.preview_cash_loan(i.payload||jsonb_build_object('receipt',i.payload->'receipt'||
    '{"balanceCents":"240001","remainingPrincipalCents":"240001","priorPaidCents":null}'))->>'code','VALIDATION_ERROR',
  'Saldo de abertura não supera o total original mesmo sem valor pago conhecido') from loan_items i where i.label='old';
select is(public.preview_cash_loan(i.payload||'{"installmentCount":361}')->>'code','VALIDATION_ERROR',
  'Agenda do empréstimo limita a 360 parcelas') from loan_items i where i.label='new';
select is(public.preview_cash_loan(i.payload||'{"installmentCount":1.5}')->>'code','VALIDATION_ERROR',
  'Quantidade de parcelas é inteira') from loan_items i where i.label='new';
select is(public.preview_cash_loan(i.payload||'{"installmentCount":6}')->>'code','VALIDATION_ERROR',
  'Líquido abaixo de um centavo por parcela não forma agenda') from loan_items i where i.label='large forgiveness';
select is(jsonb_array_length(public.preview_cash_loan(i.payload||'{"installmentCount":360}')#>'{data,installments}'),360,
  'Limite de 360 conserva agenda sem gerar parcela extra') from loan_items i where i.label='old';
update loan_items i set preview=public.preview_cash_loan(i.payload)->'data';
select is(jsonb_build_array(preview->'outstandingCents',preview->'lastDueDate',preview#>'{approval,shares}',
  jsonb_array_length(preview->'installments')),'["120101","2056-05-10",["84071","36030"],6]'::jsonb,
  'CT-07: seis parcelas, término civil e rateio da contratação') from loan_items where label='new';
select is((select jsonb_agg(p.value->'totalCents' order by n) from jsonb_array_elements(i.preview->'installments') with ordinality p(value,n)),
  '["20016","20017","20017","20017","20017","20017"]'::jsonb,'Resíduo em centavos fica nas últimas parcelas')
  from loan_items i where label='new';
select is((select jsonb_agg(p.value->'dueDate' order by n) from jsonb_array_elements(i.preview->'installments') with ordinality p(value,n)),
  '["2057-01-31","2057-02-28","2057-03-31","2057-04-30"]'::jsonb,'Saldo anterior usa a âncora do próximo dia 31')
  from loan_items i where label='old';
select is(jsonb_build_array(preview->'receipt',preview->'composition',preview->'warnings',preview#>'{installments,0,components,0,kind}'),
  '[null,"PENDING",["PAST_DUE","UNDECOMPOSED_BALANCE"],"UNDECOMPOSED_BALANCE"]'::jsonb,
  'Valor conhecido sem composição não inventa principal nem rejeita atraso de implantação') from loan_items where label='unknown';
select is((select jsonb_agg(jsonb_build_array(q.kind,q.cents) order by q.kind) from (
  select c.v->>'kind' kind,sum((c.v->>'signedCents')::bigint) cents from jsonb_array_elements(i.preview->'installments') a(v)
  cross join lateral jsonb_array_elements(a.v->'components') c(v) group by 1) q),
  '[["CHARGE",87654],["FORGIVENESS",-211105],["PRINCIPAL",123456]]'::jsonb,
  'Perdão elevado mantém principal, encargos e desconto exatos') from loan_items i where label='large forgiveness';
select ok(not exists(select from jsonb_array_elements(i.preview->'installments') a(v)
  where a.v->>'totalCents'<>'1' or (a.v#>>'{shares,0}')::bigint<0 or (a.v#>>'{shares,1}')::bigint<0),
  'Cada parcela conserva líquido positivo e responsabilidade não negativa') from loan_items i where label='large forgiveness';
select is((select count(*) from public.cash_loans_read),0::bigint,'Prévia não cria dívida nem recebe dinheiro');
update loan_items i set receipt=public.create_cash_loan(i.payload,i.preview,0,i.key,'Confirmar termos sintéticos do empréstimo');
select is((select count(*) from loan_items where receipt->>'version'='1'),4::bigint,'Os quatro contratos são gravados atomicamente');
select is(public.create_cash_loan(i.payload,i.preview,0,i.key,'Confirmar termos sintéticos do empréstimo'),i.receipt,
  'Replay conserva a mesma dívida após a reserva da entrada') from loan_items i where i.label='new';
select is(public.create_cash_loan(i.payload,i.preview,0,i.key,'Alterar o motivo após confirmada')->>'code','IDEMPOTENCY_CONFLICT',
  'Chave usada não admite outro motivo') from loan_items i where i.label='new';
select is((select jsonb_build_array(l.open_cents,l.remaining_installments,l.preview#>'{payload,receipt,priorPaidCount}',
  l.preview#>'{payload,receipt,priorPaidCents}') from public.cash_loans_read l where l.id=(i.receipt#>>'{data,id}')::uuid),
  '["160000",4,2,"80000"]'::jsonb,'CT-55: parcela histórica declarada não recria saldo nem agenda quitada') from loan_items i where i.label='old';
select is((select sum(o.total_cents::bigint) from public.cash_loan_installments_read o where o.loan_id=(i.receipt#>>'{data,id}')::uuid),
  120101::numeric,'Agenda persistida conserva o centavo e o total') from loan_items i where i.label='new';
select is((select count(*) from public.obligations_read a join public.obligations_history_read h on h.household_id=a.household_id and h.id=a.id
  where a.commitment_id=(i.receipt#>>'{data,id}')::uuid and a.commitment_kind='CASH_LOAN' and h.commitment_kind='CASH_LOAN'),
  6::bigint,'Leituras geral e histórica distinguem prestação de empréstimo de compras') from loan_items i where i.label='new';
select is(public.read_income_basis(date '2055-11-01')->'weights','["700000","300000"]'::jsonb,'CT-32: recebimento não muda base de renda');
select is((select jsonb_build_array(t.economic_type,t.cents,t.source,t.original_cents,t.version) from public.review_transactions_read t where t.id=i.id),
  '["LOAN_RECEIPT","120000","PLUGGY","120000",2]'::jsonb,'Entrada conserva origem e valor bruto e muda apenas classificação') from loan_items i where i.label='new';
select is((select count(*) from public.review_transactions_read t where t.household_id=c.household_id),2::bigint,'Nenhuma entrada/saída fictícia de saldo anterior')
  from loan_case c;
select is((select count(*) from public.settlement_postings_read s where s.household_id=c.household_id),0::bigint,'Criar empréstimo não movimenta acerto')
  from loan_case c;
select is(jsonb_build_array(q.data#>'{cash,knownDueCents}',q.data#>'{cash,financingDueCents}',q.data#>'{categories,rows,0,name}',q.data#>'{categories,rows,0,knownCents}'),
  '["20016","20016","Sem categoria","17"]'::jsonb,'Parcela líquida entra uma vez em caixa e financiamento e só encargos entram no consumo')
  from (select public.read_monthly_plan(date '2055-12-01')->'data' data) q;
select is((select count(*) from public.third_parties_read),4::bigint,'Credores mínimos são isolados por família');
reset role;
select lives_ok('set constraints all immediate','Decomposição e cotas fecham o grafo persistido');
\endif
select * from finish();
rollback;
