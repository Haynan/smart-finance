begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table carry_case as select household_id,id actor,gen_random_uuid() card,gen_random_uuid() half_a,gen_random_uuid() half_b,
  gen_random_uuid() full_a,gen_random_uuid() full_b,null::uuid partial_obligation,null::uuid full_obligation,
  null::uuid first_bill,null::uuid alternate_bill,null::uuid next_bill,null::uuid last_bill,
  null::uuid half_item,null::uuid first_full_item,null::uuid alternate_full_item,null::uuid carried_item,
  null::jsonb request,null::jsonb preview,null::jsonb alternate_request,null::jsonb alternate_preview
from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
select card,household_id,'Cartão de origens sintéticas '||card,'CREDIT_CARD','INDIVIDUAL',actor from carry_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
select x.id,c.household_id,c.card,'PLUGGY',x.day::text,x.day,'Origem sintética '||x.id,10000,'OUT','UNCLASSIFIED','POSTED',c.actor,10000,'BRL'
from carry_case c cross join lateral(values(c.half_a,date '2054-01-03'),(c.half_b,date '2054-01-04'),
  (c.full_a,date '2054-01-06'),(c.full_b,date '2054-02-03')) x(id,day);

create function pg_temp.create_obligation(p_cents text) returns uuid language plpgsql as $$
declare q jsonb;
begin
  q:=jsonb_build_object('description','Obrigação sintética de origem','period','2054-01-01','dueDate','2054-01-25','total',p_cents,
    'components',jsonb_build_array(jsonb_build_object('description','Compra','kind','BASE','cents',p_cents,'policy','{"mode":"PERSONAL_A"}'::jsonb)));
  return (public.create_commitment(q,public.preview_commitment(q)->'data',0,gen_random_uuid(),'Aprovar obrigação sintética')#>>'{data,id}')::uuid;
end;$$;
create function pg_temp.link_origin(p_obligation uuid,p_tx uuid) returns jsonb language plpgsql as $$
declare q jsonb;
begin
  q:=jsonb_build_object('economicType','EXPENSE','categoryId',null,'operatorId',null,'records',jsonb_build_array(jsonb_build_object(
    'id',p_tx,'version',1,'obligationId',p_obligation,'obligationVersion',1,'purchase',null)));
  return public.classify_transactions(q,public.preview_transaction_classification(q)->'data',0,gen_random_uuid(),'Identificar origem da obrigação');
end;$$;
create function pg_temp.bill(p_card uuid,p_day date,p_cents text,p_origins uuid[]) returns uuid language plpgsql as $$
declare q jsonb;
begin
  q:=jsonb_build_object('id',null,'accountId',p_card,'importedBillId',null,'closingDate',p_day,'dueDate',p_day+5,'totalCents',p_cents,
    'addItems',(select coalesce(jsonb_agg(jsonb_build_object('kind','TRANSACTION','transactionId',x,'transactionVersion',2)),'[]') from unnest(p_origins) x),
    'removeItemIds','[]'::jsonb);
  return (public.save_card_bill(q,public.preview_card_bill(q)->'data',0,gen_random_uuid(),'Conferir fatura com origens sintéticas')#>>'{data,id}')::uuid;
end;$$;
create function pg_temp.carry(p_bill uuid,p_prior uuid,p_item uuid,p_cents text,p_day date) returns jsonb language sql as $$
  select jsonb_build_object('kind','CARRY','billId',p_bill,'billVersion',1,'postingDate',p_day,
    'priorBillId',p_prior,'sourceItemId',p_item,'itemId',null,'cents',p_cents);$$;

grant select,update on carry_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update carry_case set partial_obligation=pg_temp.create_obligation('20000'),full_obligation=pg_temp.create_obligation('10000');
select ok(partial_obligation is not null and full_obligation is not null,'Duas obrigações distintas e aprovadas') from carry_case;
select is(pg_temp.link_origin(partial_obligation,half_a)->>'ok','true','Primeira evidência cobre metade do devido') from carry_case;
select is(pg_temp.link_origin(partial_obligation,half_b)->>'ok','true','Segunda evidência cobre a outra metade') from carry_case;
select is(pg_temp.link_origin(full_obligation,full_a)->>'ok','true','Origem A cobre todo o devido') from carry_case;
select is(pg_temp.link_origin(full_obligation,full_b)->>'ok','true','Origem B também aponta para o mesmo devido integral') from carry_case;
update carry_case set first_bill=pg_temp.bill(card,'2054-01-20','30000',array[half_a,half_b,full_a]),
  alternate_bill=pg_temp.bill(card,'2054-02-20','10000',array[full_b]),
  next_bill=pg_temp.bill(card,'2054-03-20','10000','{}'),last_bill=pg_temp.bill(card,'2054-04-20','10000','{}');
update carry_case c set half_item=i.id from public.card_bill_items_read i where i.bill_id=c.first_bill and i.transaction_id=c.half_a;
update carry_case c set first_full_item=i.id from public.card_bill_items_read i where i.bill_id=c.first_bill and i.transaction_id=c.full_a;
update carry_case c set alternate_full_item=i.id from public.card_bill_items_read i where i.bill_id=c.alternate_bill and i.transaction_id=c.full_b;
select ok(half_item is not null and first_full_item is not null and alternate_full_item is not null and last_bill is not null,'Linhas físicas aprovadas estão disponíveis') from carry_case;
select is((select c.needs_review from public.card_bill_adjustment_candidates_read c where c.kind='CARRY' and c.item_id=f.half_item),true,
  'Origem parcial exige revisão antes de carregar obrigação integral') from carry_case f;
select is(public.preview_card_bill_adjustment(pg_temp.carry(next_bill,first_bill,half_item,'10000','2054-03-20'))->>'code',
  'VALIDATION_ERROR','O comando preserva recusa da origem parcial') from carry_case;
update carry_case set alternate_request=pg_temp.carry(last_bill,alternate_bill,alternate_full_item,'10000','2054-04-20');
update carry_case set alternate_preview=public.preview_card_bill_adjustment(alternate_request);
select is(alternate_preview->>'ok','true','A segunda origem ainda era elegível antes da primeira confirmação') from carry_case;
update carry_case set request=pg_temp.carry(next_bill,first_bill,first_full_item,'10000','2054-03-20');
update carry_case set preview=public.preview_card_bill_adjustment(request);
select is(public.record_card_bill_adjustment(request,preview->'data',1,gen_random_uuid(),'Transportar a origem integral')->>'ok','true',
  'A primeira cadeia transporta o devido uma única vez') from carry_case;
update carry_case c set carried_item=a.item_id from public.card_bill_adjustments_read a where a.bill_id=c.next_bill and a.kind='CARRY';
select is((select c.needs_review from public.card_bill_adjustment_candidates_read c where c.kind='CARRY' and c.item_id=f.alternate_full_item),true,
  'A origem integral concorrente da mesma obrigação fica em revisão') from carry_case f;
select is(public.preview_card_bill_adjustment(pg_temp.carry(last_bill,alternate_bill,alternate_full_item,'10000','2054-04-20'))->>'code',
  'VERSION_CONFLICT','Uma segunda origem física não pode iniciar cadeia concorrente da mesma dívida') from carry_case;
select is(public.record_card_bill_adjustment(alternate_request,alternate_preview->'data',1,gen_random_uuid(),'Confirmar origem concorrente com prévia anterior')->>'code',
  'VERSION_CONFLICT','Gravação revalida a origem sob o lock mesmo com a versão do destino preservada') from carry_case;
update carry_case set request=pg_temp.carry(last_bill,next_bill,carried_item,'10000','2054-04-20');
update carry_case set preview=public.preview_card_bill_adjustment(request);
select is(preview#>>'{data,effect,originItemId}',first_full_item::text,'Sucessor mantém a origem da cadeia válida') from carry_case;
select is(public.record_card_bill_adjustment(request,preview->'data',1,gen_random_uuid(),'Transportar saldo da mesma cadeia')->>'ok','true',
  'A mesma origem permanece elegível na cadeia posterior') from carry_case;
select lives_ok('set constraints all immediate','Relações financeiras verificam os vínculos de origem');
select * from finish();
rollback;
