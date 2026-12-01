begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create temp table bank_case as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'bank-a-'||gen_random_uuid()||'@example.test' email_a,'bank-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref;
select private.initialize_household(household_id,'Acerto sintético de compras financiadas',email_a,email_b) from bank_case;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from bank_case
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from bank_case;
update bank_case c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from bank_case)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético para quitação','BANK','INDIVIDUAL',actor_a from bank_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Despesa sintética para quitação','CONSUMPTION' from bank_case;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from bank_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'bank-synthetic-reconciliation' from bank_case;

insert into private.accounts(id,household_id,name,type,ownership)
  select b.household_id,b.household_id,'Caixa conjunto sintético de E06','CASH','JOINT' from bank_case b;
create temp table cases (
  label text primary key, expense bigint, principal bigint, receipt_id uuid default gen_random_uuid(),
  movement_id uuid, loan_id uuid, obligation_id uuid, transaction_id uuid,
  payload jsonb, approval jsonb, payment_id uuid
);
insert into cases(label,expense,principal) values ('integral',120000,120000),('parcial',120000,60000);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select c.receipt_id,b.household_id,b.bank,'PLUGGY','2023-03-02','2023-03-02','Entrada sintética '||c.label,c.principal,'IN',
    'UNCLASSIFIED','POSTED',b.actor_a,c.principal,'BRL' from cases c cross join bank_case b;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select b.household_id,b.ref,c.receipt_id::text,c.receipt_id,'{}' from cases c cross join bank_case b;
grant select,update on cases,bank_case to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update cases c set payload=jsonb_build_object('description','Empréstimo sintético '||c.label,
  'creditor',jsonb_build_object('kind','NEW','name','Credor sintético '||c.label),
  'contractDate','2023-03-02','principalCents',c.principal::text,'chargesCents','0','totalToRepayCents',c.principal::text,
  'forgiveness',null,'firstDueDate','2023-04-15','installmentCount',1,
  'responsibility','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'::jsonb,
  'receipt',jsonb_build_object('kind','NEW','transactionId',c.receipt_id,'transactionVersion',1,'confirmCash',false));
update cases c set loan_id=(public.create_cash_loan(c.payload,public.preview_cash_loan(c.payload)->'data',0,
  gen_random_uuid(),'Aprovar empréstimo sintético sem encargo')#>>'{data,id}')::uuid;
update cases c set payload=jsonb_build_object('description','Consumo sintético '||c.label,'period','2023-03-01',
  'dueDate','2023-03-10','total',c.expense::text,'components',
  '[{"kind":"BASE","description":"Compra","cents":"120000","policy":{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}}]'::jsonb);
update cases c set obligation_id=(public.create_commitment(c.payload,public.preview_commitment(c.payload)->'data',0,
  gen_random_uuid(),'Aprovar consumo sintético com cotas')#>>'{data,id}')::uuid;
select is(count(*) filter(where loan_id is not null and obligation_id is not null),2::bigint,'E06 dispõe de dois cenários financeiros independentes') from cases;
update cases c set payload=jsonb_build_object('obligationId',c.obligation_id,'obligationVersion',1,'fundingVersion',0,'action','LINK',
  'componentId',(public.read_purchase_funding(c.obligation_id)#>>'{data,components,0,id}')::uuid,
  'loanId',c.loan_id,'loanVersion',1,'cents',c.principal::text,'confirmShareDifference',false);
update cases c set approval=public.preview_purchase_funding(c.payload)->'data';
select is(public.record_purchase_funding(c.payload,c.approval,0,gen_random_uuid(),'Declarar origem sintética de E06')->>'ok',
  'true','Declaração de financiamento '||c.label) from cases c;
update cases c set movement_id=(public.record_manual_entry(jsonb_build_object(
  'accountId',b.household_id,'date','2023-03-01','direction','OUT','cents',c.expense::text,'description','Saída anterior ao recebimento',
  'economicType','EXPENSE','payerId',b.actor_a,'operatorId',null,'categoryId',b.category,'obligationId',c.obligation_id),
  0,gen_random_uuid(),'Registrar movimento sintético anterior ao crédito')#>>'{data,id}')::uuid from bank_case b
where c.label='integral';
select is(public.preview_payment(jsonb_build_object('transactionId',c.movement_id,'date','2023-03-10','confirmed',true,
  'contributions',jsonb_build_array(c.expense::text,'0')))->>'code','VALIDATION_ERROR',
  'Data contábil posterior não autoriza parcela financiada antes do recebimento') from cases c where c.label='integral';

update cases c set movement_id=(public.record_manual_entry(jsonb_build_object(
  'accountId',b.household_id,'date','2023-03-10','direction','OUT','cents',c.expense::text,'description','Compra sintética '||c.label,
  'economicType','EXPENSE','payerId',b.actor_a,'operatorId',null,'categoryId',b.category,'obligationId',c.obligation_id),
  0,gen_random_uuid(),'Saída física sintética')#>>'{data,id}')::uuid from bank_case b;
update cases c set payload=jsonb_build_object('transactionId',c.movement_id,'date','2023-03-10','confirmed',true,
  'contributions',jsonb_build_array(c.expense::text,'0'));
update cases c set approval=public.preview_payment(c.payload)->'data';
select is(approval->'credits','["0","0"]'::jsonb,'CT-32: compra inteiramente financiada não gera crédito') from cases where label='integral';
select is(approval->'credits','["18000","-18000"]'::jsonb,'CT-32: compra parcialmente financiada gera crédito só sobre R$ 600 próprios') from cases where label='parcial';
update cases c set payment_id=(public.record_payment(c.payload,c.approval,0,gen_random_uuid(),'Confirmar gasto sintético em espécie')#>>'{data,id}')::uuid;
set constraints all immediate;
set constraints all deferred;
select is(sum(a.cents::bigint),c.expense::numeric,'Montante bruto baixa a compra integralmente') from cases c
  join public.payment_allocations_read a on a.payment_id=c.payment_id
  group by c.label,c.expense;
select is(jsonb_agg(s.cents order by s.member_id=b.actor_b),case c.label when 'integral' then '["0","0"]'::jsonb
  else '["18000","-18000"]'::jsonb end,'Posting confirmado exclui o adiantamento emprestado '||c.label)
  from cases c join public.settlement_postings_read s on s.payment_id=c.payment_id cross join bank_case b group by c.label;
select is((select total from public.obligations_read where id=c.obligation_id),c.expense::text,'Consumo continua integral') from cases c;
select is((select posting_date from public.payments_read where id=c.payment_id),'2023-03-10'::date,'A data da saída permanece preservada') from cases c;
select is(public.reverse_payment(c.payment_id,'2023-03-16',1,gen_random_uuid(),'Estornar a conciliação da compra sintética')->>'ok',
  'true','Estorno compensatório conserva a origem') from cases c where c.label='parcial';
select is(sum(s.cents::bigint),0::numeric,'Estorno nega somente o crédito próprio') from cases c
  join public.settlement_postings_read s on s.payment_id=c.payment_id cross join bank_case b
  where c.label='parcial' and s.member_id=b.actor_a;
select is(public.read_purchase_funding(c.obligation_id)#>>'{data,fundedCents}','60000','Estorno da baixa preserva elo físico do empréstimo') from cases c where c.label='parcial';


update cases set payload=jsonb_set(payload,'{contributions}','["60000","60000"]') where label='parcial';
select is(public.preview_payment(payload)->>'code','VALIDATION_ERROR','A saída física mista não presume quem usou o empréstimo')
  from cases where label='parcial';
select is(public.preview_payment(payload||'{"borrowedContributionA":"60000"}')#>'{data,credits}','["-42000","42000"]'::jsonb,
  'A usou R$ 600 emprestados e B adiantou R$ 600 próprios') from cases where label='parcial';
select is(public.preview_payment(payload||'{"borrowedContributionA":"0"}')#>'{data,credits}','["18000","-18000"]'::jsonb,
  'B usou R$ 600 emprestados e A adiantou R$ 600 próprios, para o mesmo movimento bruto') from cases where label='parcial';
select is(public.preview_payment(payload||'{"borrowedContributionA":"60001"}')->>'code','VALIDATION_ERROR',
  'Um centavo acima do aporte físico é recusado') from cases where label='parcial';
update cases c set approval=public.preview_payment(c.payload||'{"borrowedContributionA":"60000"}')->'data' where c.label='parcial';
select is(public.record_payment(c.payload||'{"borrowedContributionA":"60000"}',c.approval,2,gen_random_uuid(),
  'Reaplicar compra sem alterar a origem física')->>'ok','true','Reaplicação congela o aporte explicitamente atribuído')
  from cases c where c.label='parcial';
set constraints all immediate;
set constraints all deferred;
select is(public.reverse_payment(c.payment_id,'2023-03-17',3,gen_random_uuid(),'Desfazer a reaplicação sintética')->>'ok',
  'true','Estorno da geração mista nega os R$ 420 aprovados') from cases c where c.label='parcial';
select is(sum(s.cents::bigint),0::numeric,'As duas gerações de contribuição continuam reversíveis sem duplicar crédito') from cases c
  join public.settlement_postings_read s on s.payment_id=c.payment_id cross join bank_case b
  where c.label='parcial' and s.member_id=b.actor_a;

update cases c set movement_id=(public.record_manual_entry(jsonb_build_object(
  'accountId',b.bank,'date','2023-03-12','direction','OUT','cents',c.expense::text,'description','Informado sintético financiado',
  'economicType','EXPENSE','payerId',b.actor_a,'operatorId',null,'categoryId',b.category,'obligationId',c.obligation_id),
  0,gen_random_uuid(),'Relatar saída bancária ainda sem prova')#>>'{data,id}')::uuid from bank_case b where c.label='parcial';
update cases c set payload=jsonb_build_object('transactionId',c.movement_id,'date','2023-03-12','confirmed',false,
  'contributions',jsonb_build_array(c.expense::text,'0')) where c.label='parcial';
update cases c set approval=public.preview_payment(c.payload)->'data' where c.label='parcial';
select is(public.record_payment(c.payload,c.approval,0,gen_random_uuid(),'Salvar previsão de acerto financiada')->>'ok',
  'true','Pagamento bancário meramente relatado fica provisório') from cases c where c.label='parcial';
select is((select provisional from public.settlement_balances_read where member_id=b.actor_a),'18000',
  'Projeção considera só os R$ 600 próprios e não antecipa saldo confirmado') from bank_case b;
select is((select confirmed from public.settlement_balances_read where member_id=b.actor_a),'0',
  'Compra provisória financiada não muda crédito confirmado') from bank_case b;
select is(public.reverse_payment(p.id,'2023-03-17',1,gen_random_uuid(),'Reverter previsão bancária de valor integral')->>'ok',
  'true','Estorno registra a previsão que foi retirada') from public.payments_read p
  where p.transaction_id=(select movement_id from cases where label='parcial');
update cases c set movement_id=(public.record_manual_entry(jsonb_build_object(
  'accountId',b.bank,'date','2023-03-13','direction','OUT','cents','60000','description','Primeira saída provisória financiada',
  'economicType','EXPENSE','payerId',b.actor_a,'operatorId',null,'categoryId',b.category,'obligationId',c.obligation_id),
  0,gen_random_uuid(),'Relatar primeira saída provisória')#>>'{data,id}')::uuid from bank_case b where c.label='parcial';
update cases c set payload=jsonb_build_object('transactionId',c.movement_id,'date','2023-03-13','confirmed',false,
  'contributions','["60000","0"]'::jsonb) where c.label='parcial';
update cases c set approval=public.preview_payment(c.payload)->'data' where c.label='parcial';
select is(public.record_payment(c.payload,c.approval,0,gen_random_uuid(),'Salvar primeira reserva provisória')->>'ok',
  'true','Primeira saída reserva todos os recursos do empréstimo já aplicáveis') from cases c where c.label='parcial';
update cases c set movement_id=(public.record_manual_entry(jsonb_build_object(
  'accountId',b.bank,'date','2023-03-14','direction','OUT','cents','60000','description','Segunda saída provisória a acerto',
  'economicType','EXPENSE','payerId',b.actor_a,'operatorId',null,'categoryId',b.category,'obligationId',c.obligation_id),
  0,gen_random_uuid(),'Relatar segunda saída provisória')#>>'{data,id}')::uuid from bank_case b where c.label='parcial';
update cases c set payload=jsonb_build_object('transactionId',c.movement_id,'date','2023-03-14','confirmed',false,
  'contributions','["30000","30000"]'::jsonb) where c.label='parcial';
update cases c set approval=public.preview_payment(c.payload)->'data' where c.label='parcial';
select is(approval->'credits','["-12000","12000"]'::jsonb,
  'A segunda saída usa a parte própria e preserva os R$ 300 de contribuição física por integrante') from cases c where c.label='parcial';
select is(public.record_payment(c.payload,c.approval,0,gen_random_uuid(),'Salvar segunda reserva provisória')->>'ok',
  'true','Segunda saída provisória conserva cada recurso no snapshot') from cases c where c.label='parcial';
select is((select provisional from public.settlement_balances_read where member_id=b.actor_a),'-12000',
  'A projeção cumulativa não reutiliza o orçamento de empréstimo já reservado pela saída anterior') from bank_case b;

select has_view('public','payment_provisional_credits_read','Detalhe e total provisórios consultam a mesma projeção autorizada');
select to_regclass('public.payment_provisional_credits_read') is not null as projection_reader_ready \gset
\if :projection_reader_ready
select is((select x.credits from public.payment_provisional_credits_read x
  join public.payments_read p on p.id=x.payment_id where p.transaction_id=c.movement_id),
  '["-12000","12000"]'::jsonb,'Detalhe não transforma aportes projetados em recursos de um único integrante')
  from cases c where c.label='parcial';
\endif

reset role;
select * from finish();
rollback;
