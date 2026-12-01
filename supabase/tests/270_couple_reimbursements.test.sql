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

select has_function('public','preview_couple_reimbursement',array['uuid'],'US-10-02 prévia de reembolso verificado');
select has_function('public','record_couple_reimbursement',array['uuid','text','jsonb','integer','uuid','text'],'US-10-02 confirmação bilateral e idempotente');
select has_function('public','reverse_couple_reimbursement',array['uuid','date','jsonb','integer','uuid','text'],'US-10-02 estorno compensatório');

alter table bank_case add column cash uuid default gen_random_uuid(),add column bank_b uuid default gen_random_uuid(),add column ref_b uuid default gen_random_uuid();
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select cash,household_id,'Caixa sintético E01','CASH','JOINT',null from bank_case
  union all select bank_b,household_id,'Banco sintético de B','BANK','INDIVIDUAL',actor_b from bank_case;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref_b,household_id,connection,bank_b,'bank-b-synthetic-reimbursement' from bank_case;

create temp table expenses(n integer,amount bigint,share_a bigint,share_b bigint,payer_a boolean,obligation_id uuid,transaction_id uuid,
  payload jsonb,receipt jsonb);
insert into expenses(n,amount,share_a,share_b,payer_a) values
  (1,100000,70000,30000,true),(2,20000,10000,10000,false),(3,30000,0,30000,true),(4,10000,7000,3000,false);
create temp table transfers(label text primary key,amount bigint,day date,starting_side text default 'OUT',source_status text default 'POSTED',
  wrong_owner boolean default false,outgoing uuid default gen_random_uuid(),incoming uuid default gen_random_uuid(),
  transfer_id uuid,payload jsonb,preview jsonb,receipt jsonb,request_key uuid default gen_random_uuid());
insert into transfers(label,amount,day,starting_side,source_status,wrong_owner) values
  ('early',20000,'2041-03-11','OUT','POSTED',false),('partial',20000,'2041-03-16','OUT','POSTED',false),
  ('excess',25000,'2041-03-18','IN','POSTED',false),('zero',500,'2041-03-19','OUT','POSTED',false),
  ('pending',1000,'2041-03-20','OUT','PENDING',false),('wrong',1000,'2041-03-21','OUT','POSTED',true),
  ('closed',1000,'2041-03-22','OUT','POSTED',false);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency)
select d.id,b.household_id,d.account,'PLUGGY',d.day::text,d.day,'Reembolso sintético '||x.label,x.amount,d.direction,
  'UNCLASSIFIED',d.status,b.actor_a,case d.direction when 'OUT' then -x.amount else x.amount end,'BRL'
from transfers x cross join bank_case b cross join lateral (
  values(x.outgoing,case when x.wrong_owner then b.bank else b.bank_b end,x.day,'OUT',x.source_status),
    (x.incoming,b.bank,x.day+1,'IN','POSTED')
) d(id,account,day,direction,status);
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select b.household_id,v.ref,v.id::text,v.id,'{}' from transfers x cross join bank_case b
  cross join lateral(values(x.outgoing,case when x.wrong_owner then b.ref else b.ref_b end),(x.incoming,b.ref)) v(id,ref);
grant select,update on expenses,bank_case,transfers to authenticated;

create function pg_temp.reimbursement_read(p_id uuid) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.read_couple_reimbursement(uuid)') is null then return null;end if;
  return public.read_couple_reimbursement(p_id);
end;$$;
create function pg_temp.reimbursement_preview(p_id uuid) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.preview_couple_reimbursement(uuid)') is null then return null;end if;
  return public.preview_couple_reimbursement(p_id);
end;$$;
create function pg_temp.reimbursement_record(p_id uuid,p_excess text,p_preview jsonb,p_key uuid,p_reason text) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.record_couple_reimbursement(uuid,text,jsonb,integer,uuid,text)') is null then return null;end if;
  return public.record_couple_reimbursement(p_id,p_excess,p_preview,0,p_key,p_reason);
end;$$;
create function pg_temp.reimbursement_reverse_preview(p_id uuid,p_on date) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.preview_couple_reimbursement_reversal(uuid,date)') is null then return null;end if;
  return public.preview_couple_reimbursement_reversal(p_id,p_on);
end;$$;
create function pg_temp.reimbursement_reverse(p_id uuid,p_on date,p_preview jsonb,p_key uuid,p_reason text) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.reverse_couple_reimbursement(uuid,date,jsonb,integer,uuid,text)') is null then return null;end if;
  return public.reverse_couple_reimbursement(p_id,p_on,p_preview,1,p_key,p_reason);
end;$$;
create function pg_temp.reimbursement_list() returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.list_couple_reimbursement_links(integer)') is null then return null;end if;
  return public.list_couple_reimbursement_links(1);
end;$$;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from bank_case;
set local role authenticated;
update expenses f set payload=jsonb_build_object('description','Despesa sintética E01 #'||f.n,'period','2041-03-01','dueDate','2041-03-15',
  'total',f.amount::text,'components',jsonb_build_array(jsonb_build_object('kind','BASE','description','Compra',
    'cents',f.amount::text,'policy',jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',jsonb_build_array(f.share_a::text,f.share_b::text)))));
update expenses f set obligation_id=(public.create_commitment(f.payload,public.preview_commitment(f.payload)->'data',0,gen_random_uuid(),
  'Aprovar consumo E01 sintético')#>>'{data,id}')::uuid;
update expenses f set transaction_id=(public.record_manual_entry(jsonb_build_object('accountId',b.cash,'date','2041-03-15','direction','OUT',
  'cents',f.amount::text,'description','Saída sintética E01','economicType','EXPENSE','categoryId',null,'operatorId',null,
  'payerId',case when f.payer_a then b.actor_a else b.actor_b end,'obligationId',f.obligation_id),0,
  gen_random_uuid(),'Registrar despesa sintética em espécie')#>>'{data,id}')::uuid from bank_case b;
update expenses f set payload=jsonb_build_object('transactionId',f.transaction_id,'date','2041-03-15','confirmed',true,
  'contributions',case when f.payer_a then jsonb_build_array(f.amount::text,'0') else jsonb_build_array('0',f.amount::text) end);
update expenses f set receipt=public.record_payment(f.payload,public.preview_payment(f.payload)->'data',0,gen_random_uuid(),'Confirmar E01 em espécie');
select is((select count(*) from expenses where receipt->>'ok'='true'),4::bigint,'Fixture confirma quatro saídas de E01');
select is(public.read_monthly_settlement('2041-03-01')#>'{data,confirmed,endingCredit}','["43000","-43000"]'::jsonb,
  'Fixture comprova saldo devedor de R$430');

update transfers x set payload=jsonb_build_object('id',null,'kind','COUPLE_SETTLEMENT','fromMemberId',b.actor_b,'toMemberId',b.actor_a,
  'outgoing',case when x.starting_side='OUT' then jsonb_build_object('id',x.outgoing,'version',1) end,
  'incoming',case when x.starting_side='IN' then jsonb_build_object('id',x.incoming,'version',1) end)
from bank_case b;
update transfers x set transfer_id=(public.save_transfer_link(x.payload,public.preview_transfer_link(x.payload)->'data',0,gen_random_uuid(),
  'Registrar vínculo sintético com uma ponta')#>>'{data,id}')::uuid;
select is((select count(*) from transfers where transfer_id is not null),7::bigint,'Vínculos reais guardam classificação e uma ponta');
select is(pg_temp.reimbursement_read(x.transfer_id)#>>'{data,proofStatus}','AWAITING_POSTED','Origem prevista não é prova')
from transfers x where x.label='pending';
select is(pg_temp.reimbursement_preview(x.transfer_id)->>'code','VALIDATION_ERROR','Origem prevista não autoriza baixa')
from transfers x where x.label='pending';
select is(pg_temp.reimbursement_preview(x.transfer_id)->>'code','VALIDATION_ERROR','Conta individual incompatível não comprova pagador declarado')
from transfers x where x.label='wrong';
select is(pg_temp.reimbursement_preview(x.transfer_id)#>>'{data,appliedCents}','0','Saldo futuro não financia saída anterior a E01')
from transfers x where x.label='early';

create temp table mirror_link as select payload||jsonb_build_object('outgoing',null,
  'incoming',jsonb_build_object('id',incoming,'version',1)) payload,null::uuid id from transfers where label='partial';
update mirror_link x set id=(public.save_transfer_link(x.payload,public.preview_transfer_link(x.payload)->'data',0,gen_random_uuid(),
  'Registrar crédito correspondente em vínculo separado')#>>'{data,id}')::uuid;
select ok(x.id is not null,'IN e OUT podem constar em vínculos legados separados') from mirror_link x;
select is(pg_temp.reimbursement_read(x.id)#>>'{data,proofStatus}','AWAITING_OUTGOING',
  'CT-46: crédito em vínculo distinto aguarda débito de origem') from mirror_link x;
select is(pg_temp.reimbursement_preview(x.id)->>'code','VALIDATION_ERROR',
  'CT-46: crédito separado não consome saldo outra vez') from mirror_link x;

update transfers x set preview=pg_temp.reimbursement_preview(x.transfer_id)->'data' where x.label='partial';
select is(jsonb_build_array(x.preview->'id',x.preview->'version',x.preview->'paidOn',x.preview->'appliedCents',x.preview->'creditsAfter'),
  jsonb_build_array(x.transfer_id,0,'2041-03-16','20000','["23000","-23000"]'::jsonb),'Reembolso parcial usa uma ponta verificada e preserva saldo devedor')
from transfers x where x.label='partial';
select is(pg_temp.reimbursement_record(x.transfer_id,null,x.preview||'{"appliedCents":"1"}',gen_random_uuid(),'Tentar confirmar prévia adulterada')->>'code',
  'VERSION_CONFLICT','Confirmação recalcula efeito sob lock') from transfers x where x.label='partial';
update transfers x set receipt=pg_temp.reimbursement_record(x.transfer_id,null,x.preview,x.request_key,'Confirmar primeira baixa de E01') where x.label='partial';
select is(x.receipt->>'version','1','Primeira baixa de R$200 confirmada') from transfers x where x.label='partial';
select is(public.preview_transfer_reversal(x.transfer_id,1)->>'code','VALIDATION_ERROR',
  'Vínculo com baixa ativa exige estorno contábil antes de romper a prova')
from transfers x where x.label='partial';
select is(public.reverse_transfer_link(x.id,public.preview_transfer_reversal(x.id,1)->'data',1,gen_random_uuid(),
  'Liberar crédito sem baixa do vínculo separado')->>'ok','true','A segunda ponta sem baixa pode ser anexada ao vínculo correto')
from mirror_link x;
update transfers x set payload=x.payload||jsonb_build_object('id',x.transfer_id,'outgoing',jsonb_build_object('id',x.outgoing,'version',2),
  'incoming',jsonb_build_object('id',x.incoming,'version',(select t.version from public.review_transactions_read t where t.id=x.incoming)))
where x.label='partial';
reset role;
update private.bank_transactions t set civil_date=x.day+1
from transfers x where t.id=x.outgoing and x.label='partial';
set local role authenticated;
select is(public.preview_transfer_link(x.payload)->>'code','VALIDATION_ERROR',
  'Complemento não substitui a prova da saída se a data da fonte mudou') from transfers x where x.label='partial';
reset role;
update private.bank_transactions t set civil_date=x.day
from transfers x where t.id=x.outgoing and x.label='partial';
set local role authenticated;
select is(public.save_transfer_link(x.payload,public.preview_transfer_link(x.payload)->'data',1,gen_random_uuid(),
  'Completar segunda ponta de E01')->>'version','2','CT-46: completar segunda ponta mantém a mesma identidade')
from transfers x where x.label='partial';
select is(jsonb_build_array(r.d->'status',r.d->'transferVersion',r.d->'version',r.d->'appliedCents'),
  '["CONFIRMED",2,1,"20000"]'::jsonb,'CT-46: segunda ponta não gera nova baixa nem afeta a geração')
from transfers x cross join lateral(select pg_temp.reimbursement_read(x.transfer_id)->'data' d) r where x.label='partial';
select is(pg_temp.reimbursement_record(x.transfer_id,null,x.preview,x.request_key,'Confirmar primeira baixa de E01'),x.receipt,
  'CT-54: replay conserva o recibo mesmo após segunda ponta')
from transfers x where x.label='partial';
select is(pg_temp.reimbursement_record(x.transfer_id,null,x.preview,x.request_key,'Mudar razão já aprovada')->>'code',
  'IDEMPOTENCY_CONFLICT','CT-54: mesma chave com justificativa diferente não cria outro efeito')
from transfers x where x.label='partial';

select is(pg_temp.reimbursement_read(x.transfer_id)#>>'{data,proofStatus}','AWAITING_OUTGOING',
  'Transferência iniciada pelo crédito aguarda débito original') from transfers x where x.label='excess';
update transfers x set payload=x.payload||jsonb_build_object('id',x.transfer_id,
  'outgoing',jsonb_build_object('id',x.outgoing,'version',1),'incoming',jsonb_build_object('id',x.incoming,'version',2))
where x.label='excess';
select is(public.save_transfer_link(x.payload,public.preview_transfer_link(x.payload)->'data',1,gen_random_uuid(),
  'Completar débito da transferência iniciada pelo crédito')->>'version','2','Vínculo iniciado pelo crédito aceita o débito comprovado')
from transfers x where x.label='excess';
update transfers x set preview=pg_temp.reimbursement_preview(x.transfer_id)->'data' where x.label='excess';
select is(jsonb_build_array(x.preview->'paidOn',x.preview->'appliedCents',x.preview->'excessCents',x.preview->'creditsAfter'),
  '["2041-03-18","23000","2000",["0","0"]]'::jsonb,'Débito original comprova o reembolso, inclusive o excesso')
from transfers x where x.label='excess';
select is(pg_temp.reimbursement_record(x.transfer_id,null,x.preview,gen_random_uuid(),'Não definir destino do excesso')->>'code',
  'VALIDATION_ERROR','Excedente não fica implícito')
from transfers x where x.label='excess';
update transfers x set receipt=pg_temp.reimbursement_record(x.transfer_id,'KEEP_PENDING',x.preview,x.request_key,'Confirmar e guardar excesso para revisão') where x.label='excess';
select is(x.receipt->>'version','1','CT-09: R$230 completam a dívida, R$20 ficam pendentes') from transfers x where x.label='excess';
select is(jsonb_build_array(s.d#>'{confirmed,paid}',s.d#>'{confirmed,advance}',s.d#>'{confirmed,reimbursed}',
  s.d#>'{confirmed,endingCredit}',s.d#>'{pending,reimbursementCents}'),
  '[["130000","30000"],["43000","-43000"],["-43000","43000"],["0","0"],"2000"]'::jsonb,
  'Acerto zera E01 sem duplicar consumo ou crédito confirmado')
from (select public.read_monthly_settlement('2041-03-01')->'data' d) s;
select is((select count(*) from jsonb_array_elements(pg_temp.reimbursement_list()#>'{data,rows}') r
  where r->>'id'=x.transfer_id::text and r->>'pendingCents'='2000'),1::bigint,'Fila mantém excesso explicitamente pendente')
from transfers x where x.label='excess';
update transfers x set preview=pg_temp.reimbursement_preview(x.transfer_id)->'data' where x.label='zero';
select is(pg_temp.reimbursement_record(x.transfer_id,'KEEP_PENDING',x.preview,x.request_key,'Guardar pagamento excedente sem adiantamento')->>'ok',
  'true','Excesso sem saldo fica pendente para revisão')
from transfers x where x.label='zero';
select is((select count(*) from jsonb_array_elements(public.list_monthly_settlement_lines('2041-03-01','CONFIRMED',1)#>'{data,rows}') r
  where r->>'referenceId'=x.transfer_id::text),0::bigint,'Excesso integral não fabrica lançamento de crédito zero')
from transfers x where x.label='zero';

reset role;
insert into public.period_closures(household_id,period,snapshot) select household_id,'2041-03-01','{}' from bank_case;
set local role authenticated;
select is(pg_temp.reimbursement_preview(x.transfer_id)->>'code','PERIOD_CLOSED','Nova baixa exige competência aberta')
from transfers x where x.label='closed';
select is(pg_temp.reimbursement_reverse_preview(x.transfer_id,'2041-03-22')->>'code','PERIOD_CLOSED',
  'Estorno não edita competência histórica fechada')
from transfers x where x.label='excess';
update transfers x set preview=pg_temp.reimbursement_reverse_preview(x.transfer_id,'2041-04-02')->'data' where x.label='excess';
select is(jsonb_build_array(x.preview->'version',x.preview->'reversalDate',x.preview->'creditsDelta'),
  '[1,"2041-04-02",["23000","-23000"]]'::jsonb,'Estorno posterior inverte a geração exata e preserva data original')
from transfers x where x.label='excess';
update transfers x set receipt=pg_temp.reimbursement_reverse(x.transfer_id,'2041-04-02',x.preview,gen_random_uuid(),'Compensar baixa em competência aberta')
where x.label='excess';
select is(x.receipt->>'version','2','Estorno aditivo de reembolso confirmado') from transfers x where x.label='excess';
select is(public.read_monthly_settlement('2041-03-01')#>'{data,confirmed,endingCredit}','["0","0"]'::jsonb,
  'Março mantém o acerto original, mesmo após estorno em abril');
select is(jsonb_build_array(s.d#>'{confirmed,reimbursed}',s.d#>'{confirmed,endingCredit}',s.d#>'{confirmed,paid}'),
  '[["23000","-23000"],["23000","-23000"],["0","0"]]'::jsonb,
  'Abril reabre apenas crédito do reembolso revertido')
from (select public.read_monthly_settlement('2041-04-01')->'data' d) s;
select is((select count(*) from jsonb_array_elements(public.list_monthly_settlement_lines('2041-04-01','CONFIRMED',1)#>'{data,rows}') r
  where r->>'kind'='REIMBURSEMENT_REVERSE' and r->>'referenceId'=x.transfer_id::text and r->>'reversesId' is not null),
  1::bigint,'Histórico de reembolso aponta à base original do mesmo vínculo')
from transfers x where x.label='excess';
select is((select count(*) from public.audit_events reverse
  join public.audit_events original on original.id=reverse.reverses and original.household_id=reverse.household_id
  where reverse.entity_id=x.transfer_id and original.entity_id=x.transfer_id
    and reverse.action='reimbursement.reverse' and original.action='reimbursement.record'
    and original.changes#>>'{after,paidOn}'='2041-03-18' and reverse.changes#>>'{after,reversalDate}'='2041-04-02'),
  1::bigint,'Auditoria relaciona compensação e decisão original pelo mesmo vínculo')
from transfers x where x.label='excess';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from bank_case;
-- [MFA removido na 0054] select is(pg_temp.reimbursement_read(x.transfer_id)->>'code','MFA_REQUIRED','AAL1 não lê baixa')
-- [MFA removido na 0054] from transfers x where x.label='partial';
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(pg_temp.reimbursement_read(x.transfer_id)->>'code','FORBIDDEN','Outra família não lê reembolso')
from transfers x where x.label='partial';
reset role;
select lives_ok('set constraints all immediate','Grafo do acerto sintético conserva pares e valores');
select * from finish();
rollback;
