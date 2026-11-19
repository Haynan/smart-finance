begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create temp table bank_case as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'bank-a-'||gen_random_uuid()||'@example.test' email_a,'bank-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref;
select private.initialize_household(household_id,'Conciliação bancária sintética isolada',email_a,email_b) from bank_case;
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

create temp table funded_purchases(label text primary key,principal bigint,total bigint,source_id uuid default gen_random_uuid(),
  obligation_id uuid,loan_id uuid,request jsonb);
insert into funded_purchases(label,principal,total) values('single',60001,120003),('split',60001,120003),('incremental',60001,120003),('card',601,1001),('other',null,7001);
create temp table funded_outflows(label text primary key,amount bigint,account text,movement_id uuid default gen_random_uuid(),
  request jsonb,preview jsonb,result jsonb);
insert into funded_outflows(label,amount,account) values ('single',120003,'BANK'),('group',37001,'BANK'),
  ('last',90003,'BANK'),('incremental',120003,'BANK'),('bill',1001,'BANK');
create temp table own_card as select gen_random_uuid() account_id,gen_random_uuid() purchase_id,gen_random_uuid() credit_id,gen_random_uuid() refund_id,
  null::uuid plan_id,null::uuid bill_id,null::uuid transfer_id,null::jsonb request from bank_case;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select c.account_id,b.household_id,'Cartão próprio sintético','CREDIT_CARD','INDIVIDUAL',b.actor_a from own_card c cross join bank_case b;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select p.source_id,b.household_id,b.bank,'PLUGGY','2024-03-02',date '2024-03-02','Recebimento sintético '||p.label,p.principal,'IN',
    'UNCLASSIFIED','POSTED',b.actor_a,p.principal,'BRL' from funded_purchases p cross join bank_case b where p.principal is not null
  union all
  select o.movement_id,b.household_id,b.bank,'PLUGGY','2024-03-10',date '2024-03-10','Pagamento sintético '||o.label,o.amount,'OUT',
    'UNCLASSIFIED','POSTED',b.actor_a,-o.amount,'BRL' from funded_outflows o cross join bank_case b
  union all
  select t.id,b.household_id,c.account_id,'PLUGGY',t.day::text,t.day,'Movimento sintético do cartão',1001,t.direction,
    'UNCLASSIFIED','POSTED',b.actor_a,t.original_cents,'BRL' from bank_case b cross join own_card c cross join lateral
    (values(c.purchase_id,date '2024-03-07','OUT',1001),(c.credit_id,date '2024-03-10','IN',-1001),
      (c.refund_id,date '2024-04-08','IN',-1001)) t(id,day,direction,original_cents);
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select b.household_id,b.ref,m.id::text,m.id,'{}' from bank_case b cross join lateral (
    select source_id id from funded_purchases where principal is not null
    union all select movement_id from funded_outflows
  ) m;
grant select,update on bank_case,funded_purchases,funded_outflows,own_card to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update funded_purchases p set request=jsonb_build_object('description','Crédito sintético '||p.label,
  'creditor',jsonb_build_object('kind','NEW','name','Credor sintético '||p.label),'contractDate','2024-03-02',
  'principalCents',p.principal::text,'chargesCents','0','totalToRepayCents',p.principal::text,'forgiveness',null,
  'responsibility','{"mode":"HALF"}'::jsonb,'firstDueDate','2024-04-15','installmentCount',1,
  'receipt',jsonb_build_object('kind','NEW','transactionId',p.source_id,'transactionVersion',1,'confirmCash',false))
where p.principal is not null;
update funded_purchases p set loan_id=(public.create_cash_loan(p.request,public.preview_cash_loan(p.request)->'data',0,gen_random_uuid(),
  'Confirmar recebimento sintético para a comparação')#>>'{data,id}')::uuid where p.principal is not null;
update funded_purchases p set request=jsonb_build_object('description','Compra sintética '||p.label,'period','2024-03-01',
  'dueDate','2024-03-10','total',p.total::text,'components',case when p.label='other'
    then '[{"kind":"BASE","description":"Compra de A","cents":"7001","policy":{"mode":"PERSONAL_A"}}]'::jsonb
    else '[{"kind":"BASE","description":"Compra a 70/30","cents":"126000","policy":{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}},
      {"kind":"FEE","description":"Encargo de B","cents":"11","policy":{"mode":"PERSONAL_B"}},
      {"kind":"DISCOUNT","description":"Desconto de A","cents":"6008","policy":{"mode":"PERSONAL_A"}}]'::jsonb end)
where p.label<>'card';
update funded_purchases p set obligation_id=(public.create_commitment(p.request,public.preview_commitment(p.request)->'data',0,gen_random_uuid(),
  'Confirmar compra sintética com encargos e descontos')#>>'{data,id}')::uuid where p.label<>'card';
update own_card c set request=jsonb_build_object('accountId',c.account_id,'categoryId',b.category,
  'description','Compra sintética no cartão próprio','contractDate','2024-03-07','totalCents','1001',
  'installmentCount',1,'firstPeriod','2024-03-01','firstDueDate','2024-03-10','responsibility','{"mode":"HALF"}'::jsonb,
  'adoptOccurrences','[]'::jsonb) from bank_case b;
update own_card c set plan_id=(public.create_card_purchase_plan(c.request,public.preview_card_purchase_plan(c.request)->'data',0,gen_random_uuid(),
  'Confirmar compra financiada no cartão próprio')#>>'{data,id}')::uuid;
update funded_purchases p set obligation_id=o.id from own_card c join public.obligations_read o on o.commitment_id=c.plan_id
  where p.label='card' and o.commitment_kind='CARD_PURCHASE';
update own_card c set request=jsonb_build_object('economicType','EXPENSE','categoryId',b.category,'operatorId',null,
  'records',jsonb_build_array(jsonb_build_object('id',c.purchase_id,'version',1,'obligationId',p.obligation_id,'obligationVersion',1,'purchase',null)))
from bank_case b,funded_purchases p where p.label='card';
select is(public.classify_transactions(c.request,public.preview_transaction_classification(c.request)->'data',0,gen_random_uuid(),
  'Associar compra à obrigação contratada')->>'ok','true','Fixture associa item físico ao cartão próprio') from own_card c;
select is((select count(*) from funded_purchases where obligation_id is not null and (principal is null or loan_id is not null)),5::bigint,
  'Fixture cria cinco compras e quatro recebimentos comprovados');

update funded_purchases p set request=jsonb_build_object('obligationId',p.obligation_id,'obligationVersion',o.version,'fundingVersion',0,
  'action','LINK','componentId',(public.read_purchase_funding(p.obligation_id)#>>'{data,components,0,id}')::uuid,
  'loanId',p.loan_id,'loanVersion',1,'cents',p.principal::text,'confirmShareDifference',true)
from public.obligations_read o where p.obligation_id=o.id and p.principal is not null;
select is(public.record_purchase_funding(p.request,public.preview_purchase_funding(p.request)->'data',0,gen_random_uuid(),
  'Confirmar uso parcial do empréstimo com cotas explícitas')->>'ok','true','Vínculo liberado para '||p.label)
from funded_purchases p where p.principal is not null;
select is(jsonb_build_array(s.d#>'{links,0,purchaseShares}',s.d#>'{links,0,loanShares}',
  s.d->'fundedCents',s.d->'ownCents'),'[["42001","18000"],["30001","30000"],"60001","60002"]'::jsonb,
  'CT-47: vínculo congela cotas próprias de cada origem e respeita líquido com desconto/encargo')
from funded_purchases p cross join lateral (select public.read_purchase_funding(p.obligation_id)->'data' d) s where p.label='single';

select is(public.read_purchase_funding(p.obligation_id)#>>'{data,originStatus}','NOT_REQUIRED',
  'Compras sem origem vinculada não ficam pendentes quando todo o principal anterior já foi atribuído')
from funded_purchases p where p.label='other';
select is((public.list_purchase_funding_pending('2024-03-01',1)#>>'{data,total}')::integer,0,
  'Fila não repete alerta quando o casal já atribuiu todo o principal anterior');
create function pg_temp.funded_target(p_label text,p_cents text) returns jsonb language sql as $$
  select jsonb_build_object('obligationId',p.obligation_id,'obligationVersion',o.version,'cents',p_cents,'reportVersion',null)
  from funded_purchases p join public.obligations_read o on o.id=p.obligation_id where p.label=p_label;
$$;
update funded_outflows o set request=jsonb_build_object('transactionId',o.movement_id,'transactionVersion',1,
  'contributions',jsonb_build_array(o.amount::text,'0'),'allocations',
  case o.label when 'single' then jsonb_build_array(pg_temp.funded_target('single','120003'))
    when 'group' then jsonb_build_array(pg_temp.funded_target('split','30000'),pg_temp.funded_target('other','7001'))
    when 'last' then jsonb_build_array(pg_temp.funded_target('split','90003')) end)
where o.label in('single','group','last');
select is(public.preview_bank_reconciliation(o.request||'{"contributions":["60001","60002"]}')->>'code',
  'VALIDATION_ERROR','Origem financiada numa saída de ambos exige escolha explícita') from funded_outflows o where o.label='single';
select is(public.preview_bank_reconciliation(o.request||'{"contributions":["60001","60002"],"borrowedContributionA":"60001"}')#>'{data,credits}',
  '["-40191","40191"]'::jsonb,'CT-47: B aporta os recursos próprios quando A usa o empréstimo')
from funded_outflows o where o.label='single';
select is(public.preview_bank_reconciliation(o.request||'{"contributions":["60001","60002"],"borrowedContributionA":"0"}')#>'{data,credits}',
  '["19810","-19810"]'::jsonb,'CT-47: mesma baixa física com empréstimo usado por B reflete o aporte próprio de A')
from funded_outflows o where o.label='single';
select is(public.preview_bank_reconciliation(o.request||'{"contributions":["60001","60002"],"borrowedContributionA":"60002"}')->>'code',
  'VALIDATION_ERROR','Um centavo a mais do que o aporte físico não pode ser declarado emprestado') from funded_outflows o where o.label='single';

create function pg_temp.confirm_funded_bank(p_label text) returns jsonb language plpgsql as $$
declare terms jsonb; approved jsonb; receipt jsonb;
begin
  select o.request into terms from funded_outflows o where o.label=p_label;
  approved:=public.preview_bank_reconciliation(terms)->'data';
  receipt:=public.record_bank_reconciliation(terms,approved,0,gen_random_uuid(),'Confirmar saída bancária sintética');
  update funded_outflows o set preview=approved,result=receipt where o.label=p_label;
  return receipt;
end;$$;
select is(pg_temp.confirm_funded_bank('single')->>'ok','true','CT-53: confirma baixa em uma única saída');
select is(pg_temp.confirm_funded_bank('group')->>'ok','true','CT-53: saída agrupada baixa dois destinos sem duplicar origem');
select is((select count(*) from jsonb_array_elements(o.preview#>'{funding,allocations}') f(value)),1::bigint,
  'Saída agrupada só atribui empréstimo à compra vinculada') from funded_outflows o where o.label='group';
select is(public.read_payment_candidates((pg_temp.funded_target('split','90003')->>'obligationId')::uuid)#>>'{data,obligation,openCents}',
  '90003','Pagamento parcial reduz devido bruto em 30000 sem descontar empréstimo duas vezes');
select is(pg_temp.confirm_funded_bank('last')->>'ok','true','CT-53: confirma complemento em movimento distinto');

with summarized as (
  select case when o.label='single' then 'single' else 'split' end pattern,
    sum((o.preview#>>'{credits,0}')::bigint) credit,
    sum((o.preview#>>'{funding,responsibility,0}')::bigint) funded_a,
    sum((o.preview#>>'{funding,responsibility,1}')::bigint) funded_b
  from funded_outflows o where o.label in('single','group','last') group by 1
)
select is(jsonb_agg(jsonb_build_array(pattern,credit,funded_a,funded_b) order by pattern),
  '[["single",19811,42001,18000],["split",19811,42001,18000]]'::jsonb,
  'CT-47/53: pagamentos fracionados e agrupados conservam crédito, encargos e centavo residual da baixa única')
from summarized;
select is((select sum(a.cents::bigint) from public.payment_allocations_read a
  join public.payments_read p on p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED'
  where a.obligation_id=i.obligation_id),120003::numeric,'Dívida bruta liquidada exatamente em '||i.label)
from funded_purchases i where i.label in('single','split');

create temp table funded_reversal as select jsonb_build_object('paymentId',o.result#>>'{data,id}','paymentVersion',1,
  'postingDate','2024-03-14','allocations',jsonb_build_array(jsonb_build_object('obligationId',p.obligation_id,'cents','10000'))) request,
  null::jsonb preview,null::jsonb receipt from funded_outflows o cross join funded_purchases p where o.label='group' and p.label='split';
update funded_reversal r set preview=public.preview_bank_reconciliation_reversal(r.request)->'data';
select is(jsonb_build_array(r.preview->'resultStatus',r.preview->'pendingAfterCents',r.preview->'creditsAfter'),
  '["CONFIRMED","10000",["0","0"]]'::jsonb,'Estorno parcial restitui somente o trecho financiado sem criar adiantamento')
from funded_reversal r;
update funded_reversal r set receipt=public.record_bank_reconciliation_reversal(r.request,r.preview,1,gen_random_uuid(),
  'Estornar parte sintética agrupada');
select is(r.receipt->>'version','3','Estorno preserva gerações e confirma o trecho retido') from funded_reversal r;
select is(public.read_payment_candidates((pg_temp.funded_target('split','10000')->>'obligationId')::uuid)#>>'{data,obligation,openCents}',
  '10000','Estorno reabre apenas o montante efetivamente removido');
select is(s.status,'POSTED','Estorno de alocação não muda a saída bancária de origem') from funded_outflows o
  join public.review_transactions_read s on s.id=o.movement_id where o.label='group';
select is(public.read_purchase_funding(p.obligation_id)#>>'{data,fundedCents}','60001',
  'Estorno conserva o vínculo do principal original') from funded_purchases p where p.label='split';

create temp table funded_generations as select o.movement_id,
  jsonb_build_object('transactionId',o.movement_id,'transactionVersion',1,'contributions','["60000","60003"]'::jsonb,
    'allocations',jsonb_build_array(pg_temp.funded_target('incremental','60001')),'borrowedContributionA','29900') request,
  null::jsonb initial_preview,null::jsonb final_preview,null::jsonb initial_receipt,null::jsonb final_receipt,
  null::jsonb reverse_request,null::jsonb reverse_preview,null::jsonb reverse_receipt
from funded_outflows o where o.label='incremental';
update funded_generations g set initial_preview=public.preview_bank_reconciliation(g.request)->'data';
select is(jsonb_build_array(g.initial_preview->'credits',g.initial_preview#>'{funding,contributions}'),
  '[["100","-100"],["29900","29196"]]'::jsonb,'Primeira geração comprova quem usou os recursos emprestados')
from funded_generations g;
update funded_generations g set initial_receipt=public.record_bank_reconciliation(g.request,g.initial_preview,0,gen_random_uuid(),
  'Aplicar primeira parte do mesmo movimento sintético');
select is(g.initial_receipt->>'version','1','Primeira geração registra aplicação parcial') from funded_generations g;
update funded_generations g set request=g.request||jsonb_build_object('allocations',
  jsonb_build_array(pg_temp.funded_target('incremental','60002')),'borrowedContributionA','0');
update funded_generations g set final_preview=public.preview_bank_reconciliation(g.request)->'data';
select is(jsonb_build_array(g.final_preview->'credits',g.final_preview#>'{funding,contributions}'),
  '[["-10091","10091"],["29900","30101"]]'::jsonb,'Na continuação somente B usa mais empréstimo e o uso de A fica congelado')
from funded_generations g;
update funded_generations g set final_receipt=public.record_bank_reconciliation(g.request,g.final_preview,1,gen_random_uuid(),
  'Aplicar restante mesmo movimento com aporte diferente');
select is(g.final_receipt->>'version','3','Continuação recalcula nova geração da mesma origem') from funded_generations g;

update funded_generations g set reverse_request=jsonb_build_object('paymentId',g.final_receipt#>>'{data,id}',
  'paymentVersion',3,'postingDate','2024-03-16','allocations',jsonb_build_array(
    jsonb_build_object('obligationId',pg_temp.funded_target('incremental','60002')->'obligationId','cents','60002')));
update funded_generations g set reverse_preview=public.preview_bank_reconciliation_reversal(g.reverse_request)->'data';
select is(g.reverse_preview->'creditsAfter',g.initial_preview->'credits',
  'Reversão ao predecessor restaura crédito exato, sem redistribuir quem usou empréstimo')
from funded_generations g;
update funded_generations g set reverse_receipt=public.record_bank_reconciliation_reversal(g.reverse_request,g.reverse_preview,3,
  gen_random_uuid(),'Retornar à primeira aplicação do mesmo movimento');
select is(g.reverse_receipt->>'version','5','Retorno ao predecessor preserva geração histórica') from funded_generations g;
select is(f.basis,g.initial_preview->'funding','Geração restaurada tem a mesma prova de financiamento do predecessor')
from funded_generations g join public.payment_funding_read f on f.payment_id=(g.reverse_receipt#>>'{data,id}')::uuid and f.payment_version=5;
update own_card c set request=jsonb_build_object('id',null,'accountId',c.account_id,'importedBillId',null,
  'closingDate',null,'dueDate','2024-03-10','totalCents','1001',
  'addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',c.purchase_id,'transactionVersion',2)),
  'removeItemIds','[]'::jsonb);
update own_card c set bill_id=(public.save_card_bill(c.request,public.preview_card_bill(c.request)->'data',0,gen_random_uuid(),
  'Aprovar fatura sintética de compra financiada')#>>'{data,id}')::uuid;
update own_card c set request=jsonb_build_object('id',null,'kind','CARD_PAYMENT',
  'outgoing',jsonb_build_object('id',o.movement_id,'version',1),'incoming',jsonb_build_object('id',c.credit_id,'version',1),
  'fromMemberId',null,'toMemberId',null)
from funded_outflows o where o.label='bill';
update own_card c set transfer_id=(public.save_transfer_link(c.request,public.preview_transfer_link(c.request)->'data',0,gen_random_uuid(),
  'Associar débito e crédito da fatura')#>>'{data,id}')::uuid;
select ok(c.bill_id is not null and c.transfer_id is not null,'Fixture exige fatura e dupla física no cartão próprio') from own_card c;
create temp table refund_funding as select null::uuid bill_id,null::jsonb request,null::jsonb preview,null::jsonb receipt from own_card;
update refund_funding r set request=jsonb_build_object('id',null,'accountId',c.account_id,'importedBillId',null,
  'closingDate','2024-04-20','dueDate','2024-04-25','totalCents','-1001','addItems','[]'::jsonb,'removeItemIds','[]'::jsonb)
from own_card c;
update refund_funding r set bill_id=(public.save_card_bill(r.request,public.preview_card_bill(r.request)->'data',0,
  gen_random_uuid(),'Conferir fatura do estorno sintético')#>>'{data,id}')::uuid;
update refund_funding r set request=jsonb_build_object('kind','REFUND','billId',r.bill_id,'billVersion',1,'postingDate','2024-04-08',
  'transactionId',c.refund_id,'transactionVersion',1,'itemId',null,
  'originals',jsonb_build_array(jsonb_build_object('itemId',i.id,'cents','1001')))
from own_card c join public.card_bill_items_read i on i.bill_id=c.bill_id and i.transaction_id=c.purchase_id;
select ok(r.bill_id is not null and (r.request#>>'{originals,0,itemId}') is not null,
  'Fixture tem comprovante e crédito de estorno separado') from refund_funding r;
select is(public.preview_card_bill_adjustment(r.request)->>'code','VALIDATION_ERROR',
  'Estorno da compra não pode eliminar capacidade de vínculo ainda não usada') from refund_funding r;
update funded_outflows o set request=jsonb_build_object('operation','RECORD','billId',c.bill_id,'billVersion',1,'transferId',c.transfer_id,
  'transferVersion',1,'paymentId',null,'paymentVersion',0,'postingDate','2024-03-10','confirmed',true,'contributions','["1001","0"]'::jsonb,
  'distribution','{"mode":"PROPORTIONAL","targets":[]}'::jsonb)
from own_card c where o.label='bill';
update funded_outflows o set preview=public.preview_card_bill_payment(o.request)->'data' where o.label='bill';
select is(jsonb_build_array(o.preview->'credits',o.preview#>'{funding,contributions}',o.preview#>'{funding,responsibility}'),
  '[["200","-200"],["601","0"],["301","300"]]'::jsonb,'Fatura de cartão próprio reconhece somente 400 de recursos próprios no acerto')
from funded_outflows o where o.label='bill';
update funded_outflows o set result=public.record_card_bill_payment(o.request,o.preview,0,gen_random_uuid(),'Confirmar fatura sem acerto duplicado')
  where o.label='bill';
select is(o.result->>'ok','true','Quitação da fatura grava junto sua base financiada') from funded_outflows o where o.label='bill';
select is(s.open_cents,'0','Fatura baixa pelo desembolso bruto') from own_card c join public.card_bill_payment_states_read s on s.bill_id=c.bill_id;
select is((select count(*) from public.payments_read p where p.transaction_id=c.credit_id),0::bigint,
  'A contrapartida do cartão não cria nova baixa') from own_card c;
select is(public.preview_card_bill_adjustment(r.request)->>'ok','true',
  'Estorno pode reconhecer crédito depois que pagamento consumiu o empréstimo') from refund_funding r;
select is(public.reverse_payment(id,'2024-03-17',1,gen_random_uuid(),'Compensar fatura financiada sintética',
  public.preview_payment_reversal(id,'2024-03-17',1)->'data')->>'ok','true','Estorno da fatura preserva a compra e a origem')
from (select (o.result#>>'{data,id}')::uuid id from funded_outflows o where o.label='bill') p;
select is(s.open_cents,'1001','Estorno reabre valor bruto da fatura') from own_card c join public.card_bill_payment_states_read s on s.bill_id=c.bill_id;
select is(jsonb_build_array(o.total,public.read_purchase_funding(p.obligation_id)#>'{data,fundedCents}'),'["1001","601"]'::jsonb,
  'Consumo e vínculo do cartão próprio continuam presentes') from funded_purchases p join public.obligations_read o on o.id=p.obligation_id
where p.label='card';

with c as (
  select jsonb_build_object('obligationId',p.obligation_id,'obligationVersion',o.version,'fundingVersion',1,'action','CLEAR',
    'componentId',p.request->'componentId') request
  from funded_purchases p join public.obligations_read o on o.id=p.obligation_id where p.label='card'
)
select is(public.record_purchase_funding(c.request,public.preview_purchase_funding(c.request)->'data',1,gen_random_uuid(),
  'Liberar reserva não consumida após estorno da baixa')->>'version','2','Retirada explícita após reversão libera vínculo antigo')
from c;
update refund_funding r set preview=public.preview_card_bill_adjustment(r.request)->'data';
update refund_funding r set receipt=public.record_card_bill_adjustment(r.request,r.preview,1,gen_random_uuid(),'Registrar estorno total já sem reserva');
select is(r.receipt->>'ok','true','Devolução total se torna possível após resolver vínculo') from refund_funding r;
select is(public.preview_purchase_funding(p.request||jsonb_build_object('fundingVersion',2,'obligationVersion',o.version))->>'code',
  'VALIDATION_ERROR','Compra já estornada não oferece capacidade para novo financiamento')
from funded_purchases p join public.obligations_read o on o.id=p.obligation_id where p.label='card';
reset role;
select lives_ok('set constraints all immediate','Grafo de crédito e histórico conserva os centavos em todos os caminhos');
select * from finish();
rollback;
