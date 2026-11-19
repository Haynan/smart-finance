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

create temp table loans(label text primary key,source_id uuid default gen_random_uuid(),day date,loan_id uuid,terms jsonb);
insert into loans(label,day) values('early','2024-06-05'),('late','2024-06-20'),('mixed','2024-06-20');
create temp table purchases(label text primary key,obligation_id uuid,terms jsonb);
insert into purchases(label) values('fully'),('mixed');
create temp table outflows(label text primary key,purchase text,id uuid default gen_random_uuid(),day date,cents bigint,
  terms jsonb,preview jsonb,receipt jsonb);
insert into outflows(label,purchase,day,cents) values
  ('early','fully','2024-06-10',5000),('late','fully','2024-06-25',5000),('too_early','fully','2024-06-10',5001),
  ('own','mixed','2024-06-10',5000),('borrowed','mixed','2024-06-25',5000),('excess_own','mixed','2024-06-10',5001);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select l.source_id,b.household_id,b.bank,'PLUGGY',l.day::text,l.day,'Recebimento cronológico '||l.label,5000,'IN',
    'UNCLASSIFIED','POSTED',b.actor_a,5000,'BRL' from loans l cross join bank_case b
  union all
  select l.id,b.household_id,b.bank,'PLUGGY',l.day::text,l.day,'Saída cronológica '||l.label,l.cents,'OUT',
    'UNCLASSIFIED','POSTED',b.actor_a,-l.cents,'BRL' from outflows l cross join bank_case b;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select b.household_id,b.ref,t.id::text,t.id,'{}' from bank_case b
  cross join lateral (select source_id id from loans union all select id from outflows) t;
grant select,update on bank_case,loans,purchases,outflows to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update loans l set terms=jsonb_build_object('description','Crédito sintético '||l.label,
  'creditor',jsonb_build_object('kind','NEW','name','Credor sintético '||l.label),'contractDate',l.day,
  'principalCents','5000','chargesCents','0','totalToRepayCents','5000','forgiveness',null,
  'responsibility','{"mode":"HALF"}'::jsonb,'firstDueDate','2024-07-15','installmentCount',1,
  'receipt',jsonb_build_object('kind','NEW','transactionId',l.source_id,'transactionVersion',1,'confirmCash',false));
update loans l set loan_id=(public.create_cash_loan(l.terms,public.preview_cash_loan(l.terms)->'data',0,gen_random_uuid(),
  'Confirmar empréstimo em sua data sintética')#>>'{data,id}')::uuid;
update purchases p set terms=jsonb_build_object('description','Compra sintética cronológica '||p.label,
  'period','2024-06-01','dueDate','2024-06-30','total','10000','components','[
    {"kind":"BASE","description":"Primeiro componente","cents":"5000","policy":{"mode":"HALF"}},
    {"kind":"BASE","description":"Segundo componente","cents":"5000","policy":{"mode":"HALF"}}]'::jsonb);
update purchases p set obligation_id=(public.create_commitment(p.terms,public.preview_commitment(p.terms)->'data',0,
  gen_random_uuid(),'Criar compra com dois componentes')#>>'{data,id}')::uuid;
select is((select count(*) from loans where loan_id is not null),3::bigint,'Fixture comprova os três recebimentos');
select is((select count(*) from purchases where obligation_id is not null),2::bigint,'Fixture aprova as duas compras');
create function pg_temp.link_by_date(p_purchase text,p_loan text,p_component integer,p_version integer) returns jsonb
language plpgsql as $$
declare payload jsonb;
begin
  select jsonb_build_object('obligationId',p.obligation_id,'obligationVersion',1,'fundingVersion',p_version,'action','LINK',
    'componentId',(public.read_purchase_funding(p.obligation_id)->'data'->'components'->p_component->>'id')::uuid,
    'loanId',l.loan_id,'loanVersion',1,'cents','5000','confirmShareDifference',false) into payload
  from purchases p cross join loans l where p.label=p_purchase and l.label=p_loan;
  return public.record_purchase_funding(payload,public.preview_purchase_funding(payload)->'data',p_version,gen_random_uuid(),
    'Vincular recebimento à composição selecionada');
end;$$;
select is(pg_temp.link_by_date('fully','early',0,0)->>'version','1','Primeiro componente usa o recebimento do dia 5');
select is(pg_temp.link_by_date('fully','late',1,1)->>'version','2','Segundo componente usa o recebimento do dia 20');
select is(pg_temp.link_by_date('mixed','mixed',1,0)->>'version','1','Compra mista deixa primeiro componente em recursos próprios');
update outflows f set terms=jsonb_build_object('transactionId',f.id,'transactionVersion',1,
  'contributions',jsonb_build_array(f.cents::text,'0'),
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',p.obligation_id,'obligationVersion',1,'cents',f.cents::text,'reportVersion',null)))
from purchases p where p.label=f.purchase;
select is(public.preview_bank_reconciliation(o.terms)->>'code','VALIDATION_ERROR',
  'Um centavo acima da capacidade do empréstimo já recebido não pode consumir o recebimento futuro')
from outflows o where o.label='too_early';
select is(public.preview_bank_reconciliation(o.terms)->>'code','VALIDATION_ERROR',
  'Um centavo acima de recursos próprios não pode antecipar empréstimo ainda não recebido')
from outflows o where o.label='excess_own';
create function pg_temp.confirm_by_date(p_flow text) returns jsonb language plpgsql as $$
declare payload jsonb; approved jsonb; saved jsonb;
begin
  select o.terms into payload from outflows o where o.label=p_flow;
  approved:=public.preview_bank_reconciliation(payload)->'data';
  saved:=public.record_bank_reconciliation(payload,approved,0,gen_random_uuid(),'Confirmar fluxo na data comprovada');
  update outflows o set preview=approved,receipt=saved where o.label=p_flow;
  return saved;
end;$$;

select is(pg_temp.confirm_by_date('early')->>'ok','true','Dia 10 aplica só empréstimo já recebido no dia 5');
select is(jsonb_build_array(o.preview->'paidOn',o.preview#>'{funding,contributions}',o.preview#>'{funding,responsibility}',o.preview->'credits'),
  '["2024-06-10",["5000","0"],["2500","2500"],["0","0"]]'::jsonb,'Primeira baixa bruta cobre uma única origem recebida e não gera crédito')
from outflows o where o.label='early';
select is(pg_temp.confirm_by_date('late')->>'ok','true','Dia 25 baixa a segunda origem, disponível desde dia 20');
select is(jsonb_build_array(o.preview->'paidOn',o.preview#>'{funding,contributions}',o.preview#>'{funding,responsibility}',o.preview->'credits'),
  '["2024-06-25",["5000","0"],["2500","2500"],["0","0"]]'::jsonb,'Segunda baixa não reutiliza centavos do primeiro principal')
from outflows o where o.label='late';

select is(pg_temp.confirm_by_date('own')->>'ok','true','Pagamento antecipado cabe integralmente na cota própria conhecida');
select is(jsonb_build_array(o.preview->'funding',o.preview->'credits'),
  '[null,["2500","-2500"]]'::jsonb,'Recursos próprios geram crédito sem atribuição fictícia ao empréstimo futuro')
from outflows o where o.label='own';
select is(pg_temp.confirm_by_date('borrowed')->>'ok','true','Complemento posterior usa financiamento sem repetir o adiantamento');
select is(o.preview->'credits','["0","0"]'::jsonb,'Complemento emprestado permanece fora do acerto')
from outflows o where o.label='borrowed';
select is((select sum(p.amount::bigint) from public.payments_read p where p.status='CONFIRMED'),20000::numeric,
  'Quatro saídas comprovadas somam o desembolso dos dois compromissos');
select is((select confirmed from public.settlement_balances_read s where s.member_id=b.actor_a),'2500',
  'Acerto final inclui apenas recursos próprios confirmados') from bank_case b;
select is(public.read_monthly_plan('2024-06-01',1)#>>'{data,cash,knownDueCents}','0','Caixa não reapresenta os valores já baixados');
reset role;
select lives_ok('set constraints all immediate','Prova e centavos de todas as gerações fecham no banco');
select * from finish();
rollback;
