begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create temp table families as select x.label,gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'settle-a-'||gen_random_uuid()||'@example.test' email_a,'settle-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank,gen_random_uuid() category,
  gen_random_uuid() connection,gen_random_uuid() ref,null::uuid debt_id
from (values('advance'),('direct')) x(label);
select private.initialize_household(household_id,'Família sintética E04 '||label,email_a,email_b) from families;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from families
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from families;
update families c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h join families f on f.household_id=h.id where m.household_id=h.id;
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético E04','BANK','INDIVIDUAL',actor_a from families;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Consumo sintético E04','CONSUMPTION' from families;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from families;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,'extrato-sintetico-e04' from families;

create temp table outflows as select f.label,f.household_id,v.seq,v.day,v.a,v.b,gen_random_uuid() id,null::uuid payment_id
  from families f cross join lateral (
    values(1,date '2043-12-10',case f.label when 'advance' then 40000 else 28000 end,0),
      (2,date '2044-01-10',case f.label when 'advance' then 40000 else 28000 end,0),
      (1,date '2043-12-11',0,12000),(2,date '2044-01-11',0,12000)
  ) v(seq,day,a,b) where f.label='direct' or v.b=0;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select o.id,f.household_id,f.bank,'PLUGGY',o.day::text,o.day,'Desembolso de terceiro E04',o.a+o.b,'OUT',
    'LOAN_REPAYMENT','POSTED',f.actor_a,-(o.a+o.b),'BRL' from outflows o join families f using(household_id);
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select f.household_id,f.ref,o.id::text,o.id,'{}' from outflows o join families f using(household_id);
grant select,update on families,outflows to authenticated;

create function pg_temp.prepare_e04(p_label text) returns integer language plpgsql as $$
declare terms jsonb; approved jsonb; selected_debt uuid; payment_outflow record; recognized integer:=0;
begin
  select jsonb_build_object('description','Cartão de terceiro sintético E04','creditor',jsonb_build_object('kind','NEW','name','Titular sintético'),
    'categoryId',f.category,'acquiredOn','2043-11-30','acquisitionCents','240000','chargesCents','0',
    'responsibility','{"mode":"CUSTOM_PERCENT","points":["7000","3000"]}'::jsonb,
    'acquisition','{"firstDueDate":"2043-12-10","installmentCount":6}'::jsonb,
    'repayment','{"firstDueDate":"2043-12-10","installmentCount":6}'::jsonb) into terms
  from families f where f.label=p_label;
  approved:=public.preview_third_party_card(terms)->'data';
  selected_debt:=(public.create_third_party_card(terms,approved,0,gen_random_uuid(),'Aprovar duas agendas E04')#>>'{data,id}')::uuid;
  update families f set debt_id=selected_debt where f.label=p_label;

  for payment_outflow in select o.* from outflows o where o.label=p_label order by o.day loop
    select jsonb_build_object('transactionId',payment_outflow.id,'transactionVersion',1,
      'contributions',jsonb_build_array(payment_outflow.a::text,payment_outflow.b::text),
      'allocations',jsonb_build_array(jsonb_build_object('obligationId',i.obligation_id,'obligationVersion',1,
        'cents',(payment_outflow.a+payment_outflow.b)::text,'reportVersion',null))) into terms
    from public.third_party_card_installments_read i
    where i.card_id=selected_debt and i.plan_kind='REPAYMENT' and i.sequence=payment_outflow.seq;
    approved:=public.record_bank_reconciliation(terms,public.preview_bank_reconciliation(terms)->'data',0,
      gen_random_uuid(),'Confirmar pagamento direto ao titular sintético');
    update outflows o set payment_id=(approved#>>'{data,id}')::uuid where o.id=payment_outflow.id;
    recognized:=recognized+coalesce((approved->>'ok')::boolean,false)::integer;
  end loop;
  return recognized;
end;$$;

set local role authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from families where label='advance';
select is(pg_temp.prepare_e04('advance'),2,'Fixture A adiantou as duas parcelas ao titular');
select is(jsonb_build_array(d#>'{previousCredit}',d#>'{confirmed,paid}',d#>'{confirmed,responsibility}',d#>'{confirmed,advance}',
  d#>'{confirmed,endingCredit}',d#>'{forecast,externalOpenCents}',d#>'{forecast,approvedDue}'),
  '[["12000","-12000"],["40000","0"],["28000","12000"],["12000","-12000"],["24000","-24000"],"160000",["0","0"]]'::jsonb,
  'CT-29: R$240 de crédito ao fim do mês e R$1.600 de saldo externo separado')
from (select public.read_monthly_settlement('2044-01-01')->'data' d) s;
select is(jsonb_build_array(d#>'{forecast,approvedDue}',d#>'{confirmed,periodCredit}',d#>'{forecast,externalOpenCents}'),
  '[["28000","12000"],["0","0"],"160000"]'::jsonb,'E04 em fevereiro prevê uma parcela, sem duplicar compra e reembolso')
from (select public.read_monthly_settlement('2044-02-01')->'data' d) s;
select is((select count(*) from jsonb_array_elements(public.list_monthly_settlement_lines('2044-02-01','FORECAST',1)#>'{data,rows}') l
  where l->>'kind'='THIRD_PARTY_CARD'),1::bigint,'Previsão rastreia um reembolso, sem linha de aquisição');
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from families where label='direct';
select is(pg_temp.prepare_e04('direct'),4,'Fixture A e B pagam quatro saídas pelas respectivas cotas');
select is(jsonb_build_array(d#>'{previousCredit}',d#>'{confirmed,paid}',d#>'{confirmed,responsibility}',d#>'{confirmed,advance}',
  d#>'{confirmed,endingCredit}',d#>'{forecast,externalOpenCents}',d#>'{forecast,approvedDue}'),
  '[["0","0"],["28000","12000"],["28000","12000"],["0","0"],["0","0"],"160000",["0","0"]]'::jsonb,
  'CT-30: outro casal mantém a mesma dívida externa e acerto zero')
from (select public.read_monthly_settlement('2044-01-01')->'data' d) s;
select is((select count(*) from jsonb_array_elements(public.list_monthly_settlement_lines('2044-01-01','CONFIRMED',1)#>'{data,rows}') x
  join outflows o on o.payment_id::text=x->>'referenceId' and o.label='advance'),0::bigint,
  'Bases confirmadas não divulgam desembolsos de outro casal');
reset role;

create temp table financing as
select f.household_id,f.actor_a,f.auth_a,f.bank,f.ref,gen_random_uuid() receipt_id,gen_random_uuid() financed_id,gen_random_uuid() own_id,
  null::uuid loan_id,null::uuid obligation_id,null::jsonb terms
from families f where f.label='advance';
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select t.id,f.household_id,f.bank,'PLUGGY',t.day::text,t.day,'Origem de compra parcialmente financiada',abs(t.cents),t.direction,
    'UNCLASSIFIED','POSTED',f.actor_a,t.cents,'BRL' from financing f cross join lateral
      (values(f.receipt_id,date '2045-06-05','IN',5000),(f.financed_id,date '2045-06-10','OUT',-7000),(f.own_id,date '2045-06-15','OUT',-3000))
      t(id,day,direction,cents);
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select f.household_id,f.ref,t.id::text,t.id,'{}' from financing f cross join lateral (values(f.receipt_id),(f.financed_id),(f.own_id)) t(id);
grant select,update on financing to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from financing;
set local role authenticated;
update financing f set terms=jsonb_build_object('description','Empréstimo sintético do painel',
  'creditor','{"kind":"NEW","name":"Credor do painel"}'::jsonb,'contractDate','2045-06-05',
  'principalCents','5000','chargesCents','0','totalToRepayCents','5000','forgiveness',null,'responsibility','{"mode":"HALF"}'::jsonb,
  'firstDueDate','2045-07-10','installmentCount',1,
  'receipt',jsonb_build_object('kind','NEW','transactionId',f.receipt_id,'transactionVersion',1,'confirmCash',false));
update financing f set loan_id=(public.create_cash_loan(f.terms,public.preview_cash_loan(f.terms)->'data',0,gen_random_uuid(),
  'Confirmar entrada sintética para compra financiada')#>>'{data,id}')::uuid;
update financing f set terms='{"description":"Compra sintética financiada","period":"2045-06-01","dueDate":"2045-06-30","total":"10000",
  "components":[{"description":"Consumo","kind":"BASE","cents":"10000","policy":{"mode":"HALF"}}]}'::jsonb;
update financing f set obligation_id=(public.create_commitment(f.terms,public.preview_commitment(f.terms)->'data',0,gen_random_uuid(),
  'Confirmar compromisso parcialmente financiado')#>>'{data,id}')::uuid;
update financing f set terms=jsonb_build_object('obligationId',f.obligation_id,'obligationVersion',1,'fundingVersion',0,
  'action','LINK','componentId',public.read_purchase_funding(f.obligation_id)#>'{data,components,0,id}',
  'loanId',f.loan_id,'loanVersion',1,'cents','5000','confirmShareDifference',false);
select is(public.record_purchase_funding(f.terms,public.preview_purchase_funding(f.terms)->'data',0,gen_random_uuid(),
  'Separar financiamento da parte própria')->>'ok','true','Fixture vincula apenas metade da compra ao empréstimo')
from financing f;
create function pg_temp.pay_funding_portion(p_transaction uuid,p_obligation uuid,p_cash text,p_apply text,p_version integer default 0) returns jsonb language plpgsql as $$
declare terms jsonb;
begin
  terms:=jsonb_build_object('transactionId',p_transaction,'transactionVersion',1,'contributions',jsonb_build_array(p_cash,'0'),
    'allocations',jsonb_build_array(jsonb_build_object('obligationId',p_obligation,'obligationVersion',1,'cents',p_apply,'reportVersion',null)));
  return public.record_bank_reconciliation(terms,public.preview_bank_reconciliation(terms)->'data',p_version,gen_random_uuid(),
    'Confirmar consumo por origem comprovada');
end;$$;
select is(pg_temp.pay_funding_portion(f.financed_id,f.obligation_id,'7000','5000')->>'ok','true','Primeira baixa consome metade financiada') from financing f;
select is(jsonb_build_array(d#>'{confirmed,paid}',d#>'{confirmed,contributions}',d#>'{forecast,approvedDue}'),
  '[["5000","0"],["0","0"],["2500","2500"]]'::jsonb,'Fundo já consumido não reduz por engano a previsão própria')
from (select public.read_monthly_settlement('2045-06-01')->'data' d) s;
select is(jsonb_build_array(d#>'{pending,bankCents}',d#>'{pending,cardCents}',d#>'{pending,differences}',d#>'{pending,reported}'),
  '["2000","0",0,0]'::jsonb,'Excedente de movimento bancário confirmado aparece independentemente de fatura ou informe')
from (select public.read_monthly_settlement('2045-06-01')->'data' d) s;
select is(pg_temp.pay_funding_portion(f.financed_id,f.obligation_id,'7000','2000',1)->>'version','3',
  'Aplicar excedente na mesma origem gera versão sem duplicar confirmação') from financing f;
select is(public.read_monthly_settlement('2045-06-01')#>>'{data,pending,bankCents}','0',
  'Ao aplicar excedente, geração antiga e nova não duplicam pendência');
select is(pg_temp.pay_funding_portion(f.own_id,f.obligation_id,'3000','3000')->>'ok','true','Segunda saída liquida apenas a parte própria') from financing f;
select is(jsonb_build_array(d#>'{confirmed,paid}',d#>'{confirmed,contributions}',d#>'{confirmed,responsibility}',
  d#>'{confirmed,advance}',d#>'{forecast,approvedDue}'),
  '[["10000","0"],["5000","0"],["2500","2500"],["2500","-2500"],["0","0"]]'::jsonb,
  'Compra financiada já liquidada sai da previsão, mantendo bruto, cota própria e crédito sem duplicação')
from (select public.read_monthly_settlement('2045-06-01')->'data' d) s;
reset role;
select lives_ok('set constraints all immediate','Conservação do ledger e origens financeiras permanecem válidas');
select * from finish();
rollback;
