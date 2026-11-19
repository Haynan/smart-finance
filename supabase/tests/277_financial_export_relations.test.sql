begin;
set local search_path=public,extensions;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Apenas a fixture coordena as duas sessões da exportação.
create function pg_temp.export(p_filters jsonb,p_cursor jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare claims text:=current_setting('request.jwt.claims');admission jsonb;result jsonb;
begin
  admission:=public.reserve_financial_export(p_filters,p_cursor);
  if not coalesce((admission->>'ok')::boolean,false) then return admission;end if;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  result:=public.read_reserved_financial_export((claims::jsonb->>'sub')::uuid,claims::jsonb->>'aal',
    (admission#>>'{data,reservationId}')::uuid);
  perform set_config('request.jwt.claims',claims,true);
  return result;
end;$$;

create function pg_temp.export(p_dataset text,p_origin text,p_status text,p_last date default '2074-01-01',p_cursor jsonb default null)
returns jsonb language sql as $$
  select pg_temp.export(jsonb_build_object('dataset',p_dataset,'from','2074-01-01','to',p_last,
    'origin',p_origin,'status',p_status),p_cursor);
$$;

create temp table relations as select gen_random_uuid() household,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'relation-a-'||gen_random_uuid()||'@example.test' email_a,'relation-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid member_a,null::uuid member_b,gen_random_uuid() bank_a,gen_random_uuid() bank_b,
  gen_random_uuid() connection,gen_random_uuid() ref_a,gen_random_uuid() ref_b,gen_random_uuid() category,
  gen_random_uuid() debit,gen_random_uuid() reimbursement_debit,null::uuid payment_id,null::uuid transfer_id,
  null::uuid card_id,null::jsonb payload,null::jsonb preview;
select private.initialize_household(household,'Exportação de relações financeiras sintéticas',email_a,email_b) from relations;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from relations
union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from relations;
update relations c set member_a=(select m.id from public.household_members m where m.user_id=c.auth_a),
  member_b=(select m.id from public.household_members m where m.user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
from public.households h where m.household_id=h.id and h.id=(select household from relations);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select bank_a,household,'Banco sintético de A','BANK','INDIVIDUAL',member_a from relations
union all select bank_b,household,'Banco sintético de B','BANK','INDIVIDUAL',member_b from relations;
insert into private.categories(id,household_id,name,kind)
select category,household,'Categoria sintética de cartão emprestado','CONSUMPTION' from relations;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
select connection,household,member_a,'A','mock',connection::text,17,true,'UPDATED' from relations;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
select ref_a,household,connection,bank_a,'bank-a-export-fixture' from relations
union all select ref_b,household,connection,bank_b,'bank-b-export-fixture' from relations;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency)
select v.id,r.household,v.account_id,'PLUGGY',v.day::text,v.day,'Movimento sintético confirmado para exportação',
  v.cents,'OUT','UNCLASSIFIED','POSTED',v.member,-v.cents,'BRL'
from relations r cross join lateral(values(r.debit,r.bank_a,r.member_a,date '2074-01-15',3000),
  (r.reimbursement_debit,r.bank_b,r.member_b,date '2074-02-14',500)) v(id,account_id,member,day,cents);
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
select r.household,v.ref,v.id::text,v.id,'{"raw":"PROVA_INTERNA_FORA_DO_CSV"}'
from relations r cross join lateral(values(r.debit,r.ref_a),(r.reimbursement_debit,r.ref_b)) v(id,ref);

create temp table obligations as select n,null::uuid id,jsonb_build_object('description','Compra exportável #'||n,
  'period','2074-01-01','dueDate','2074-01-25','total','10000','components',jsonb_build_array(jsonb_build_object(
  'kind','BASE','description','Componente sintético aprovado','cents','10000','policy','{"mode":"HALF"}'::jsonb))) payload
from generate_series(1,26) n;
grant select,update on relations,obligations to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from relations;
set local role authenticated;
update obligations f set id=(public.create_commitment(f.payload,public.preview_commitment(f.payload)->'data',0,
  gen_random_uuid(),'Confirmar compra sintética para exportação')#>>'{data,id}')::uuid;
select is((select count(id) from obligations),26::bigint,'Fixture cria 26 obrigações com 52 cotas aprovadas');
update relations r set payload=jsonb_build_object('transactionId',r.debit,'transactionVersion',1,'contributions','["3000","0"]'::jsonb,
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',(select id from obligations where n=1),
    'obligationVersion',1,'cents','3000','reportVersion',null)));
update relations r set payment_id=(public.record_bank_reconciliation(r.payload,public.preview_bank_reconciliation(r.payload)->'data',
  0,gen_random_uuid(),'Aplicar extrato sintético de três mil centavos')#>>'{data,id}')::uuid;
select ok(r.payment_id is not null,'Fixture confirma alocação bancária parcial') from relations r;
update relations r set payload=jsonb_build_object('paymentId',r.payment_id,'paymentVersion',1,'postingDate','2074-02-10',
  'allocations',jsonb_build_array(jsonb_build_object('obligationId',(select id from obligations where n=1),'cents','1000')));
select is(public.record_bank_reconciliation_reversal(r.payload,public.preview_bank_reconciliation_reversal(r.payload)->'data',
  1,gen_random_uuid(),'Compensar uma parte da alocação em fevereiro')->>'version','3',
  'Fixture conserva v1 confirmada, v2 reversão e v3 confirmada') from relations r;

update relations r set payload=jsonb_build_object('id',null,'kind','COUPLE_SETTLEMENT','fromMemberId',r.member_b,'toMemberId',r.member_a,
  'outgoing',jsonb_build_object('id',r.reimbursement_debit,'version',1),'incoming',null);
update relations r set transfer_id=(public.save_transfer_link(r.payload,public.preview_transfer_link(r.payload)->'data',0,
  gen_random_uuid(),'Declaração sintética de reembolso do casal')#>>'{data,id}')::uuid;
select is(public.record_couple_reimbursement(r.transfer_id,null,public.preview_couple_reimbursement(r.transfer_id)->'data',
  0,gen_random_uuid(),'Confirmar reembolso sintético de quinhentos centavos')->>'ok','true','Fixture registra reembolso sem duas pernas')
from relations r;

update relations r set payload=jsonb_build_object('description','Acordo sintético do cartão de terceiro',
  'creditor','{"kind":"NEW","name":"Titular sintético da compra"}'::jsonb,'categoryId',r.category,'acquiredOn','2074-01-05',
  'acquisitionCents','4000','chargesCents','0','responsibility','{"mode":"HALF"}'::jsonb,
  'acquisition','{"firstDueDate":"2074-01-25","installmentCount":1}'::jsonb,
  'repayment','{"firstDueDate":"2074-02-25","installmentCount":1}'::jsonb);
update relations r set card_id=(public.create_third_party_card(r.payload,public.preview_third_party_card(r.payload)->'data',
  0,gen_random_uuid(),'Aprovar compra e agenda externa do cartão')#>>'{data,id}')::uuid;
select ok(r.card_id is not null,'Fixture distingue compra econômica e reembolso ao titular') from relations r;

select is((select jsonb_build_array(j->0,j->3,j->4,j->8,j->9,j->10)
  from jsonb_array_elements(pg_temp.export('OBLIGATIONS','ONE_OFF','PARTIAL')#>'{data,rows}') j),
  jsonb_build_array(f.id,'ONE_OFF','PARTIAL','10000','2000','8000'),
  'Obrigações exportam saldos da geração vigente depois de reversão parcial')
from obligations f where f.n=1;
select is((select jsonb_build_array(j->3,j->4,j->8,j->9,j->10)
  from jsonb_array_elements(pg_temp.export('OBLIGATIONS','THIRD_PARTY_ACQUISITION','ACQUIRED')#>'{data,rows}') j),
  '["THIRD_PARTY_ACQUISITION","ACQUIRED","4000",null,null]'::jsonb,'Aquisição econômica exporta sem campos de pagamento indevidos');
select is(pg_temp.export('OBLIGATIONS','ONE_OFF','OPEN')#>>'{data,source,total}','25',
  'Origem e situação de abertas excluem aquisição e compromisso parcialmente pago');

create temp table share_pages as select pg_temp.export('SHARES','ONE_OFF','APPROVED')->'data' first_page,null::jsonb second_page;
update share_pages s set second_page=pg_temp.export('SHARES','ONE_OFF','APPROVED','2074-01-01',s.first_page->'next')->'data';
select is(jsonb_build_array(jsonb_array_length(s.first_page->'rows'),jsonb_array_length(s.second_page->'rows'),s.second_page#>'{source,total}'),
  '[50,2,52]'::jsonb,'Cotas aprovadas paginam sem perder a segunda pessoa do mesmo componente') from share_pages s;
select is((select count(distinct jsonb_build_array(j->0,j->1,j->2,j->5)) from jsonb_array_elements((s.first_page->'rows')||(s.second_page->'rows')) j),
  52::bigint,'Chave componente, integrante e versão identifica as 52 linhas sem repetir') from share_pages s;
select is((select sum((j->>11)::numeric) from jsonb_array_elements((s.first_page->'rows')||(s.second_page->'rows')) j),
  260000::numeric,'Rateios exportados conservam centavos das obrigações') from share_pages s;

select is(pg_temp.export('DEBTS','THIRD_PARTY_CARD','OPEN')#>>'{data,source,total}','0',
  'Dívida de cartão usa início de vencimento do reembolso como recorte');
select is((select jsonb_build_array(j->0,j->2,j->3,j->4,j->7,j->10,j->11)
  from jsonb_array_elements(pg_temp.export('DEBTS','THIRD_PARTY_CARD','OPEN','2074-02-01')#>'{data,rows}') j),
  jsonb_build_array(r.card_id,'THIRD_PARTY_CARD','OPEN','OPEN','2074-02-25','4000','1'),
  'Dívida externa exporta referência e situação atuais sem repetir aquisição') from relations r;
select is((select jsonb_agg(jsonb_build_array(j->1,j->3,j->4,j->5,j->9,j->10,j->11) order by (j->>1)::int)
  from jsonb_array_elements(pg_temp.export('RECONCILIATIONS','BANK',null,'2074-02-01')#>'{data,rows}') j where j->>0=r.payment_id::text),
  '[["1","CONFIRMED","2074-01-15","2074-01-15","3000","3000","0"],
    ["2","REVERSED","2074-02-10","2074-01-15","3000","-3000","0"],
    ["3","CONFIRMED","2074-02-10","2074-01-15","3000","2000","1000"]]'::jsonb,
  'Gerações contábeis mantêm origem física, estado correspondente e valores assinados') from relations r;
select is((select jsonb_agg(jsonb_build_array(j->1,j->3,j->8,j->10)) from
  jsonb_array_elements(pg_temp.export('RECONCILIATIONS','BANK','CONFIRMED','2074-02-01')#>'{data,rows}') j
  where j->>8=r.transfer_id::text),jsonb_build_array(jsonb_build_array('1','CONFIRMED',r.transfer_id,'500')),
  'Reembolso do casal aparece só uma vez pelo vínculo, independentemente do par de lançamentos') from relations r;
select is(pg_temp.export('RECONCILIATIONS','BANK','REVERSED','2074-02-01')#>>'{data,source,total}','1',
  'Filtro de situação seleciona apenas a geração de estorno');
select ok(pg_temp.export('RECONCILIATIONS','BANK',null,'2074-02-01')::text not like '%PROVA_INTERNA_FORA_DO_CSV%',
  'Exportação de conciliações omite dados de prova interna');

reset role;
-- A historical projection has known shares but does not imply confirmed income.
update private.obligations o set snapshot=o.snapshot||'{"incomeBasis":{"status":"projection"}}'
from obligations f where o.id=f.id and f.n=26;
set local role authenticated;
select is((select jsonb_agg(distinct j->4) from jsonb_array_elements(pg_temp.export('OBLIGATIONS','ONE_OFF','OPEN')#>'{data,rows}') j
  where j->>0=f.id::text),'["OPEN"]'::jsonb,'Cota projetada não simula pagamento')
from obligations f where f.n=26;
select is(jsonb_build_array(pg_temp.export('SHARES','ONE_OFF','APPROVED')#>'{data,source,total}',
  pg_temp.export('SHARES','ONE_OFF','PROJECTED')#>'{data,source,total}'),'[50,2]'::jsonb,
  'Filtro distingue a situação do snapshot de rateio sem inventar aprovação');
select is((select jsonb_agg(distinct j->7) from jsonb_array_elements(pg_temp.export('SHARES','ONE_OFF','PROJECTED')#>'{data,rows}') j),
  '["PROJECTED"]'::jsonb,'CSV rotula a própria base projetada');

update relations r set payload=jsonb_build_object('action','FORGIVE','debtId',r.card_id,'debtVersion',1,'adjustmentDate','2074-02-26');
select is(public.record_debt_agreement(payload,public.preview_debt_agreement(payload)->'data',1,gen_random_uuid(),
  'Documentar perdão sintético sem desembolso')->>'ok','true','Fixture extingue dívida por ajuste, sem baixa')
from relations;
select is((select jsonb_build_array(j->4,j->8,j->9,j->10) from jsonb_array_elements(
  pg_temp.export('OBLIGATIONS','THIRD_PARTY_CARD','CLOSED_BY_ADJUSTMENT','2074-02-01')#>'{data,rows}') j),
  '["CLOSED_BY_ADJUSTMENT","4000","0","0"]'::jsonb,'Saldo extinto por ajuste preserva nominal e deixa pagamento explícito em zero');
select is(pg_temp.export('OBLIGATIONS','THIRD_PARTY_CARD','PAID','2074-02-01')#>>'{data,source,total}','0',
  'A obrigação perdoada não aparece entre as efetivamente pagas');
reset role;
select lives_ok('set constraints all immediate','Exportação conserva os grafos relacionais');
select * from finish();
rollback;
