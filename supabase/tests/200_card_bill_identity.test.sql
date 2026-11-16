begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table identity_case as select gen_random_uuid() as account,gen_random_uuid() as shadow,null::uuid as bill,null::uuid as candidate,null::uuid as merge,
 null::jsonb as payload,null::jsonb as preview,null::jsonb as merge_payload,null::text as preserved,
 (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') as actor;
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account,'11111111-1111-4111-8111-111111111111','Identidades sintéticas '||account,'CREDIT_CARD','INDIVIDUAL',actor from identity_case;
create temp table purchases(id uuid default gen_random_uuid(),amount text,policy jsonb,expected text,payload jsonb);
insert into purchases(amount,policy,expected) values('2000','{"mode":"CUSTOM_PERCENT","points":["10000","0"]}','PERSONAL_A'),('2000','{"mode":"CUSTOM_PERCENT","points":["0","10000"]}','PERSONAL_B'),('4000','{"mode":"HALF"}','SHARED');
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,reported_by)
 select p.id,'11111111-1111-4111-8111-111111111111',c.account,'2058-03-15','2058-03-15','Compra sintética '||p.expected,p.amount::bigint,'OUT','UNCLASSIFIED',c.actor from purchases p cross join identity_case c;
update purchases set payload=jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',id,'version',1,'obligationId',null,'obligationVersion',null,'purchase',
 jsonb_build_object('description','Compra sintética '||expected,'period','2058-03-01','dueDate','2058-03-15','total',amount,'components',jsonb_build_array(jsonb_build_object('description','Compra','kind','BASE','cents',amount,'policy',policy))))),'economicType','EXPENSE','categoryId',null,'operatorId',null);
grant select,update on purchases,identity_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.classify_transactions(payload,public.preview_transaction_classification(payload)->'data',0,gen_random_uuid(),'Classificar compra sintética da fatura')->>'ok','true','Classificação real '||expected) from purchases;
reset role;
update identity_case set preserved=(select md5(jsonb_agg(to_jsonb(s) order by s.component_id,s.member_id)::text) from private.component_shares s);
update identity_case set payload=jsonb_build_object('id',null,'accountId',account,'importedBillId',null,'closingDate',null,'dueDate','2058-04-10','totalCents','10000','removeItemIds','[]'::jsonb,
 'addItems',(select jsonb_agg(jsonb_build_object('kind','TRANSACTION','transactionId',p.id,'transactionVersion',t.version) order by p.id) from purchases p join private.bank_transactions t on t.id=p.id));
set local role authenticated;
update identity_case set preview=public.preview_card_bill(payload);
select is(preview->'data'->'summaryAfter'->>'knownItemsCents','8000','CT-25: soma das compras preservada') from identity_case;
select is(preview->'data'->'summaryAfter'->>'pendingReviewCount','0','Compras classificadas não recebem pendência fictícia') from identity_case;
update identity_case set bill=(public.save_card_bill(payload,preview->'data',0,gen_random_uuid(),'Conferir fatura mista sintética')->'data'->>'id')::uuid;
select is((select responsibility from public.card_bill_items_read where transaction_id=p.id and removed_at is null),p.expected,'CT-25: rateio continua por compra '||p.expected) from purchases p;
select is((select coverage_state from public.card_bills_read where id=c.bill),'INCOMPLETE','Parte não explicada permanece visível') from identity_case c;
select is(public.preview_card_bill(payload)->>'code','VERSION_CONFLICT','Mesma compra não pode compor outra fatura') from identity_case;
reset role;
select is((select md5(jsonb_agg(to_jsonb(s) order by s.component_id,s.member_id)::text) from private.component_shares s),preserved,'CT-25: shares não foram reescritos') from identity_case;
select is((select count(*)::int from private.payments where transaction_id in(select id from purchases)),0,'CT-28: cartão aberto não cria pagamento');
select is((select count(*)::int from private.payment_allocations a join private.transaction_obligation_links l on l.obligation_id=a.obligation_id where l.transaction_id in(select id from purchases)),0,'CT-28: nenhuma alocação');
select is((select count(*)::int from private.settlement_postings p join private.payments q on q.id=p.payment_id where q.transaction_id in(select id from purchases)),0,'CT-28: nenhum adiantamento confirmado');
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,reported_by)
 select shadow,'11111111-1111-4111-8111-111111111111',account,'2058-03-15','2058-03-15','Compra sintética duplicada',2000,'OUT','UNCLASSIFIED',actor from identity_case;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
 select '11111111-1111-4111-8111-111111111111',c.account,least(c.shadow,p.id),greatest(c.shadow,p.id),'ATTRIBUTES' from identity_case c cross join purchases p where expected='PERSONAL_A';
update identity_case c set candidate=d.id from private.duplicate_candidates d where d.account_id=c.account;
update identity_case c set merge_payload=jsonb_build_object('candidateId',candidate,'first',jsonb_build_object('id',least(shadow,p.id),'version',case when shadow<p.id then 1 else t.version end),
 'second',jsonb_build_object('id',greatest(shadow,p.id),'version',case when shadow>p.id then 1 else t.version end),'effectiveFirst',jsonb_build_object('id',least(shadow,p.id),'version',case when shadow<p.id then 1 else t.version end),
 'effectiveSecond',jsonb_build_object('id',greatest(shadow,p.id),'version',case when shadow>p.id then 1 else t.version end),'canonicalId',p.id) from purchases p join private.bank_transactions t on t.id=p.id where p.expected='PERSONAL_A';
set local role authenticated;
select is(public.preview_duplicate_merge(merge_payload)->'data'->'blocked'->>'code','VALIDATION_ERROR','Merge reconhece item ativo da fatura') from identity_case;
reset role;
select throws_ok($$update private.bank_transactions set import_undone_at=now() where id=(select id from purchases limit 1)$$,'23514',null,'Guarda compartilhada impede desfazer origem agrupada');
set local role authenticated;
update identity_case set payload=payload||jsonb_build_object('id',bill,'addItems','[]'::jsonb,'removeItemIds',(select jsonb_agg(i.id) from public.card_bill_items_read i where i.bill_id=bill and i.removed_at is null));
select is(public.save_card_bill(payload,public.preview_card_bill(payload)->'data',1,gen_random_uuid(),'Desvincular compras antes da identidade')->>'ok','true','Remoção explícita libera identidades') from identity_case;
update identity_case set preview=public.preview_duplicate_merge(merge_payload);
update identity_case set merge=(public.merge_duplicate_transactions(merge_payload,preview->'data',1,gen_random_uuid(),'Associar depois de remover agrupamento')->'data'->>'id')::uuid;
select ok(merge is not null,'Merge permitido após remover agrupamento') from identity_case;
update identity_case set payload=payload||jsonb_build_object('removeItemIds','[]'::jsonb,'addItems',jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',shadow,'transactionVersion',2)));
select is(public.preview_card_bill(payload)->>'code','VALIDATION_ERROR','Shadow não é alvo editável') from identity_case;
reset role;
update identity_case set payload=payload||jsonb_build_object('addItems',(select jsonb_agg(jsonb_build_object('kind','TRANSACTION','transactionId',p.id,'transactionVersion',t.version)) from purchases p join private.bank_transactions t on t.id=p.id where p.expected='PERSONAL_A'));
set local role authenticated;
select is(public.save_card_bill(payload,public.preview_card_bill(payload)->'data',2,gen_random_uuid(),'Agrupar apenas a identidade canônica')->>'ok','true','Identidade efetiva pode ser agrupada') from identity_case;
select is(public.preview_duplicate_merge_reversal(merge,1)->'data'->'blocked'->>'code','VALIDATION_ERROR','Reversão também reconhece item ativo') from identity_case;
reset role;
update purchases p set payload=jsonb_build_object('records',jsonb_build_array(jsonb_build_object('id',p.id,'version',r.version,'purchase',null,'obligationId',null,'obligationVersion',null)),
 'economicType','EXPENSE','categoryId',null,'operatorId',(select actor from identity_case))
 from public.review_transactions_read r where r.id=p.id and p.expected='PERSONAL_A';
set local role authenticated;
select is(public.classify_transactions(payload,public.preview_transaction_classification(payload)->'data',0,gen_random_uuid(),'Revisar classificação sem bloquear a fatura')->>'ok','true','Classificação necessária continua acessível após agrupamento') from purchases where expected='PERSONAL_A';
select is((select needs_review from public.card_bill_items_read where bill_id=c.bill and removed_at is null),true,'Mudança de classificação fica pendente sem reescrever snapshot') from identity_case c;
reset role;
insert into public.period_closures(household_id,period,snapshot) values('11111111-1111-4111-8111-111111111111','2058-03-01','{}');
set local role authenticated;
update identity_case set payload=payload||'{"addItems":[],"removeItemIds":[]}';
select is(public.preview_card_bill(payload)->>'code','PERIOD_CLOSED','Competência das compras fecha agrupamento também') from identity_case;
reset role;
select * from finish();
rollback;
