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

update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table card_export as
  select household_id,id as actor,gen_random_uuid() bank,gen_random_uuid() card,gen_random_uuid() debit,
    gen_random_uuid() connection,gen_random_uuid() account_ref,null::uuid bill_a,null::uuid bill_b,
    null::uuid transfer_a,null::uuid transfer_b,null::uuid payment_id,null::jsonb payload
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select a.bank,a.household_id,'Banco sintético para exportar histórico de cartão','BANK','INDIVIDUAL',a.actor from card_export a
union all select a.card,a.household_id,'Cartão sintético para exportar histórico','CREDIT_CARD','INDIVIDUAL',a.actor from card_export a;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
select connection,household_id,actor,'A','mock',connection::text,10,true,'UPDATED' from card_export;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
select account_ref,household_id,connection,bank,'card-export-history-fixture' from card_export;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency)
select debit,household_id,bank,'PLUGGY','2048-12-10','2048-12-10','Desembolso sintético para fatura',
  10000,'OUT','UNCLASSIFIED','POSTED',actor,-10000,'BRL' from card_export;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
select household_id,account_ref,debit::text,debit,'{}' from card_export;

create function pg_temp.bill(p_card uuid,p_due text) returns uuid language plpgsql as $$
declare q jsonb:=jsonb_build_object('id',null,'accountId',p_card,'importedBillId',null,'closingDate',null,
  'dueDate',p_due,'totalCents',null,'addItems','[]'::jsonb,'removeItemIds','[]'::jsonb);
begin
  return (public.save_card_bill(q,public.preview_card_bill(q)->'data',0,gen_random_uuid(),'Conferir total ainda desconhecido')#>>'{data,id}')::uuid;
end;$$;

create function pg_temp.card_transfer(p_debit uuid) returns uuid language plpgsql as $$
declare q jsonb:=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',p_debit,
  'version',(select version from public.transfer_transactions_read where id=p_debit)),
  'incoming',null,'fromMemberId',null,'toMemberId',null);
begin
  return (public.save_transfer_link(q,public.preview_transfer_link(q)->'data',0,gen_random_uuid(),
    'Vincular a mesma saída comprovada')#>>'{data,id}')::uuid;
end;$$;

create function pg_temp.settle_card(p_bill uuid,p_transfer uuid,p_payment uuid,p_version integer,p_posted text)
returns jsonb language plpgsql as $$
declare q jsonb:=jsonb_build_object('operation','RECORD','billId',p_bill,'billVersion',1,'transferId',p_transfer,'transferVersion',1,
  'paymentId',p_payment,'paymentVersion',p_version,'postingDate',p_posted,'confirmed',true,'contributions','["10000","0"]'::jsonb,
  'distribution','{"mode":"EXPLICIT","targets":[{"itemId":null,"cents":"10000"}]}'::jsonb);
begin
  return public.record_card_bill_payment(q,public.preview_card_bill_payment(q)->'data',p_version,gen_random_uuid(),
    'Registrar desembolso comprovado em fatura');
end;$$;

grant select,update on card_export to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update card_export set bill_a=pg_temp.bill(card,'2048-12-10'),bill_b=pg_temp.bill(card,'2048-12-17'),transfer_a=pg_temp.card_transfer(debit);
update card_export c set payment_id=(pg_temp.settle_card(c.bill_a,c.transfer_a,null,0,'2048-12-10')#>>'{data,id}')::uuid;
select ok(payment_id is not null,'Fixture registra a saída para a primeira fatura') from card_export;
select is(public.reverse_payment(payment_id,'2048-12-11',1,gen_random_uuid(),'Corrigir primeira fatura',
  public.preview_payment_reversal(payment_id,'2048-12-11',1)->'data')->>'version','2','Fixture reverte a primeira geração')
from card_export;
select is(public.reverse_transfer_link(transfer_a,public.preview_transfer_reversal(transfer_a,1)->'data',1,
  gen_random_uuid(),'Desfazer o primeiro vínculo')->>'ok','true','Fixture solta a saída para reaplicação') from card_export;
update card_export set transfer_b=pg_temp.card_transfer(debit);
select is(pg_temp.settle_card(bill_b,transfer_b,payment_id,2,'2048-12-12')#>>'{data,id}',payment_id::text,
  'Fixture reaplica mesma saída para outra fatura') from card_export;
select is((select jsonb_agg(jsonb_build_array(j->1,j->3,j->7,j->8) order by (j->>1)::integer)
  from jsonb_array_elements(pg_temp.export('{"dataset":"RECONCILIATIONS","from":"2048-12-01","to":"2048-12-01","origin":"CARD"}')#>'{data,rows}') j
  where j->>0=c.payment_id::text),jsonb_build_array(
  jsonb_build_array('1','CONFIRMED',c.bill_a,c.transfer_a),jsonb_build_array('2','REVERSED',c.bill_a,c.transfer_a),
  jsonb_build_array('3','CONFIRMED',c.bill_b,c.transfer_b)),
  'Cada geração de fatura preserva seus próprios IDs em vez de apontar para a reaplicação') from card_export c;
reset role;
select lives_ok('set constraints all immediate','Exportação conserva ambos os contextos de fatura');
select * from finish();
rollback;
