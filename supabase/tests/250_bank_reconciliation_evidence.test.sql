begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','preview_bank_reconciliation',array['jsonb'],'US-08-02: prévia com prova do extrato e informe versionado');
select to_regprocedure('public.preview_bank_reconciliation(jsonb)') is not null
  and to_regprocedure('public.record_bank_reconciliation(jsonb,jsonb,integer,uuid,text)') is not null as bank_cases_ready \gset
\if :bank_cases_ready
create temp table match_context as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'match-a-'||gen_random_uuid()||'@example.test' email_a,'match-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() bank_a,gen_random_uuid() bank_b,gen_random_uuid() cash,
  gen_random_uuid() card,gen_random_uuid() category,gen_random_uuid() connection_a,gen_random_uuid() connection_b,
  gen_random_uuid() ref_a,gen_random_uuid() ref_b,gen_random_uuid() approve_key,
  (now() at time zone 'America/Fortaleza')::date today,date '2055-05-01' period,date '2055-05-15' due,
  null::jsonb before_ledger,null::jsonb initial_read,null::jsonb expanded_read;
select private.initialize_household(household_id,'Correspondência sintética isolada',email_a,email_b) from match_context;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from match_context
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from match_context;
update match_context c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from match_context)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select a.id,c.household_id,a.name,a.type,case when a.owner_id is null then 'JOINT' else 'INDIVIDUAL' end,a.owner_id
    from match_context c cross join lateral (values(c.bank_a,'Banco A sintético','BANK',c.actor_a),
      (c.bank_b,'Banco B sintético','BANK',c.actor_b),(c.cash,'Espécie sintética','CASH',null::uuid),
      (c.card,'Cartão sintético','CREDIT_CARD',c.actor_a)) a(id,name,type,owner_id);
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Consumo de conciliação sintética','CONSUMPTION' from match_context;
insert into private.income_periods(household_id,member_id,period,cents,confirmed)
  select c.household_id,m.id,'2055-04-01',500000,true from match_context c
  join public.household_members m on m.household_id=c.household_id;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection_a,household_id,actor_a,'A','mock',connection_a::text,17,true,'UPDATED' from match_context
  union all select connection_b,household_id,actor_b,'B','mock',connection_b::text,17,true,'UPDATED' from match_context;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref_a,household_id,connection_a,bank_a,'sintetico-a' from match_context
  union all select ref_b,household_id,connection_b,bank_b,'sintetico-b' from match_context;

create temp table match_targets(label text primary key,commitment_id uuid,obligation_id uuid);
create temp table match_cash_payment(label text,receipt jsonb);
grant select,insert on match_cash_payment to authenticated;
insert into match_targets(label) values('main'),('window'),('held'),('reported'),('partial'),('settled'),('projected'),('oneoff'),('card_plan'),
  ('bill_partial'),('bill_full'),('bill_uncertain');
grant select,update on match_targets,match_context to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from match_context;
set local role authenticated;
update match_targets t set commitment_id=(public.create_recurrence(jsonb_build_object(
  'description','Companhia Singular '||t.label,'kind','FIXED','categoryId',c.category,'beneficiary','Companhia Singular',
  'accountId',case when t.label='main' then c.bank_a when t.label in('partial','settled') then c.cash end,
  'operationalPayerId',c.actor_a,'firstPeriod',c.period,'firstDueDate',c.due,'intervalMonths',1,'occurrenceCount',1,
  'regularCents',case when t.label='window' then '49999' when t.label like 'bill_%' then '10000' else '40000' end,
  'responsibility',jsonb_build_object('mode',case when t.label='projected' then 'INCOME_RATIO' else 'HALF' end)
),gen_random_uuid())#>>'{data,id}')::uuid from match_context c where t.label not in('oneoff','card_plan');
update match_targets t set obligation_id=(select o.id from public.obligations_read o where o.commitment_id=t.commitment_id)
  where t.label not in('oneoff','card_plan');
with proposal as (select jsonb_build_object('description','Conta avulsa sintética','period',c.period,'dueDate',c.due,'total','40000',
  'components',jsonb_build_array(jsonb_build_object('description','Consumo avulso','kind','BASE','cents','40000',
    'policy','{"mode":"HALF"}'::jsonb))) as payload from match_context c)
update match_targets t set obligation_id=(public.create_commitment(p.payload,public.preview_commitment(p.payload)->'data',
  0,gen_random_uuid(),'Registrar obrigação avulsa')#>>'{data,id}')::uuid from proposal p where t.label='oneoff';
with proposal as (select jsonb_build_object('accountId',c.card,'categoryId',c.category,'description','Compra própria sintética',
  'contractDate',c.period,'totalCents','40000','installmentCount',1,'firstPeriod',c.period,'firstDueDate',c.due,
  'responsibility','{"mode":"HALF"}'::jsonb,'adoptOccurrences','[]'::jsonb) as payload from match_context c)
update match_targets t set commitment_id=(public.create_card_purchase_plan(p.payload,public.preview_card_purchase_plan(p.payload)->'data',
  0,gen_random_uuid(),'Registrar compra sintética parcelada')#>>'{data,id}')::uuid from proposal p where t.label='card_plan';
update match_targets t set obligation_id=(select o.id from public.obligations_read o where o.commitment_id=t.commitment_id) where t.label='card_plan';
select is((select count(*) from match_targets where obligation_id is null and label<>'projected'),0::bigint,'Obrigações reais disponíveis na fixture');
select is((select o.responsibility_status from public.recurrence_occurrences_read o join match_targets t on t.commitment_id=o.recurrence_id
    where t.label='projected'),'PROJECTED','Recorrência que usa renda projetada tem ocorrência sem obrigação pagável');
select is(public.report_occurrence_payment(o.id,c.today,'41000',o.version,gen_random_uuid(),'Informar adiantamento em conciliação')->>'ok',
  'true','Há um relato pendente separado na fila') from match_targets t join public.recurrence_occurrences_read o on o.recurrence_id=t.commitment_id
  cross join match_context c where t.label='reported';

do $$
declare c match_context; t match_targets; movement jsonb; payment jsonb; amount text;
begin
  select * into strict c from match_context;
  for t in select * from match_targets where label in('partial','settled') loop
    amount:=case t.label when 'partial' then '12000' else '40000' end;
    movement:=public.record_manual_entry(jsonb_build_object('accountId',c.cash,'date',c.due,'direction','OUT','cents',amount,
      'description','Movimento de conciliação sintética '||t.label,'economicType','EXPENSE','payerId',c.actor_a,
      'operatorId',null,'categoryId',c.category,'obligationId',t.obligation_id),
      0,gen_random_uuid(),'Registrar saída em espécie');
    payment:=jsonb_build_object('transactionId',movement#>>'{data,id}','date',c.due,'confirmed',true,'contributions',jsonb_build_array(amount,'0'));
    insert into match_cash_payment values(t.label,public.record_payment(payment,public.preview_payment(payment)->'data',
      0,gen_random_uuid(),'Confirmar pagamento sintético'));
  end loop;
end;
$$;
select is((select count(*) from match_cash_payment where receipt->>'ok'='true'),2::bigint,'Há uma obrigação parcial e uma quitada');
reset role;

create temp table match_bill_coverage as select t.label,t.obligation_id,c.household_id,c.actor_a,c.card,c.due,
  gen_random_uuid() tx,gen_random_uuid() bill,case when t.label='bill_full' then 10000 else 4000 end as cents
  from match_targets t cross join match_context c where t.label like 'bill_%';
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,
  reported_by,review_state,reviewed_by,reviewed_at)
  select tx,household_id,card,due::text,due,'Item sintético de cobertura '||label,cents,'OUT','EXPENSE',actor_a,
    case when label='bill_uncertain' then 'UNREVIEWED' else 'CONFIRMED' end,
    case when label<>'bill_uncertain' then actor_a end,case when label<>'bill_uncertain' then now() end from match_bill_coverage;
insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents)
  select household_id,tx,obligation_id,cents from match_bill_coverage;
insert into private.card_bills(id,household_id,account_id,due_date,total_cents,confirmed_by)
  select bill,household_id,card,due,cents,actor_a from match_bill_coverage;
insert into private.card_bill_items(household_id,bill_id,kind,transaction_id,description,cents,approved_basis,created_by)
  select household_id,bill,'TRANSACTION',tx,'Item sintético de cobertura '||label,cents,
    private.card_bill_transaction_basis(household_id,tx),actor_a from match_bill_coverage;

create temp table match_movements as
  select gen_random_uuid() id,v.label,v.account_id,v.ref_id,c.household_id,c.actor_a,
    c.due+v.delta civil_date,v.cents,v.description,v.status,v.proof,v.counterparty,v.reference
  from match_context c cross join lateral (values
    ('evidence',c.bank_a,c.ref_a,-41,41000::bigint,'Pgto Companhia Singular','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('window_evidence',c.bank_a,c.ref_a,-42,41000,'Documento janela','POSTED',true,null,'REF-JANELA-SINTETICA'),
    ('strong',c.bank_b,c.ref_b,2,41000,'PGTO Companhia Singular','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('homonym',c.bank_b,c.ref_b,0,40000,'Companhia Singular','POSTED',true,repeat('b',64),null),
    ('alias_only',c.bank_b,c.ref_b,0,40000,'  PGTO   Companhia Singular  ','POSTED',true,repeat('b',64),null),
    ('simple_amount',c.bank_b,c.ref_b,0,40000,'PIX pagamento','POSTED',true,null,null),
    ('before_window',c.bank_a,c.ref_a,-8,39000,'Pagamento fora da janela anterior','POSTED',true,null,'REF-JANELA-SINTETICA'),
    ('window_start',c.bank_a,c.ref_a,-7,39000,'Início da janela','POSTED',true,null,'REF-JANELA-SINTETICA'),
    ('window_end',c.bank_b,c.ref_b,15,39000,'Fim da janela','POSTED',true,null,'REF-JANELA-SINTETICA'),
    ('after_window',c.bank_b,c.ref_b,16,39000,'Pagamento fora da janela posterior','POSTED',true,null,'REF-JANELA-SINTETICA'),
    ('scheduled',c.bank_a,c.ref_a,0,40000,'Agendamento bancário','PENDING',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('provisional_shadow',c.bank_a,c.ref_a,1,19000,'Extrato do provisório sintético','POSTED',true,null,null),
    ('no_proof',c.bank_a,c.ref_a,0,40000,'Lançamento sem referência de origem','POSTED',false,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('pending_revision',c.bank_a,c.ref_a,0,40000,'Origem com correção pendente','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('open_duplicate_1',c.bank_a,c.ref_a,0,40000,'Duplicidade em análise','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('open_duplicate_2',c.bank_a,c.ref_a,0,40000,'Duplicidade em análise','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('transfer',c.bank_a,c.ref_a,0,40000,'Transferência própria','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('held',c.bank_a,c.ref_a,0,40000,'Movimento reservado a outra obrigação','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('foreign_currency',c.bank_a,c.ref_a,0,null,'Movimento em moeda sem conversão','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'),
    ('card_consumption',c.card,c.ref_a,0,40000,'Aquisição no cartão','POSTED',false,repeat('a',64),'REF-PAGAMENTO-SINTETICO')
  ) v(label,account_id,ref_id,delta,cents,description,status,proof,counterparty,reference)
  union all
  select gen_random_uuid(),'tie_'||i,c.bank_a,c.ref_a,c.household_id,c.actor_a,c.due,40000,
    'Pgto Companhia Singular','POSTED',true,repeat('a',64),'REF-PAGAMENTO-SINTETICO'
    from match_context c cross join generate_series(1,6) s(i);
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,
  cents,direction,economic_type,status,reported_by,original_cents,original_currency,counterparty_key)
  select id,household_id,account_id,'PLUGGY',civil_date::text,civil_date,description,cents,'OUT','UNCLASSIFIED',status,actor_a,
    -coalesce(cents,40000),case when label='foreign_currency' then 'USD' else 'BRL' end,counterparty from match_movements;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_code,data,pending_revision)
  select household_id,ref_id,id::text,id,reference,'{}'::jsonb,
    case when label='pending_revision' then '{"source":"correção sintética"}'::jsonb end
    from match_movements where proof;
insert into private.transaction_identity_aliases(household_id,ref_id,kind,value)
  select r.household_id,r.id,'BANK_REFERENCE',m.reference
    from private.external_transaction_refs r join match_movements m on m.id=r.transaction_id where m.reference is not null;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
  select a.household_id,a.account_id,least(a.id,b.id),greatest(a.id,b.id),'ATTRIBUTES'
  from match_movements a join match_movements b on b.household_id=a.household_id
  where a.label='open_duplicate_1' and b.label='open_duplicate_2';
insert into private.transfer_links(household_id,kind,outgoing_transaction_id,cents,state,outgoing_basis,created_by)
  select household_id,'OWN_TRANSFER',id,cents,'PENDING_COUNTERPART',private.transfer_basis(household_id,id),actor_a
    from match_movements where label='transfer';
insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents)
  select m.household_id,m.id,t.obligation_id,m.cents from match_movements m join match_targets t on t.label=m.label where m.label='held';
grant select on match_movements to authenticated;

create temp table match_provisional as select m.id as shadow,null::uuid as canonical,null::uuid as duplicate_id,null::jsonb as payload,
  null::jsonb as payment from match_movements m where m.label='provisional_shadow';
grant select,update on match_provisional to authenticated;
set local role authenticated;
update match_provisional p set canonical=(public.record_manual_entry(jsonb_build_object(
  'accountId',c.bank_a,'date',c.due,'direction','OUT','cents','19000','description','Provisório sintético manual',
  'economicType','EXPENSE','payerId',c.actor_a,'operatorId',null,'categoryId',c.category,'obligationId',t.obligation_id
),0,gen_random_uuid(),'Informar pagamento bancário')#>>'{data,id}')::uuid
from match_context c cross join match_targets t where t.label='main';
update match_provisional p set payload=jsonb_build_object('transactionId',p.canonical,'date',c.due,
  'confirmed',false,'contributions','["19000","0"]'::jsonb) from match_context c;
update match_provisional p set payment=public.record_payment(p.payload,public.preview_payment(p.payload)->'data',0,
  gen_random_uuid(),'Registrar relato bancário sem confirmar');
select is(payment->>'ok','true','Origem bancária manual contém um pagamento provisório real') from match_provisional;
select is((select count(*) from jsonb_array_elements(public.read_payment_candidates(t.obligation_id,'EXPANDED',1,null,null,null,
    'Provisório sintético manual')->'data'->'rows') r(row) where r.row->>'id'=p.canonical::text),
  0::bigint,'Canônico manual sozinho não é evidência de extrato')
  from match_targets t cross join match_provisional p where t.label='main';
reset role;
with pairs as (insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
  select c.household_id,c.bank_a,least(p.canonical,p.shadow),greatest(p.canonical,p.shadow),'ATTRIBUTES'
  from match_provisional p cross join match_context c returning id)
update match_provisional p set duplicate_id=pair.id from pairs pair;
update match_provisional p set payload=jsonb_build_object('candidateId',p.duplicate_id,'canonicalId',p.canonical,
  'first',jsonb_build_object('id',a.id,'version',a.version),'second',jsonb_build_object('id',b.id,'version',b.version),
  'effectiveFirst',jsonb_build_object('id',a.id,'version',a.version),'effectiveSecond',jsonb_build_object('id',b.id,'version',b.version))
from private.bank_transactions a,private.bank_transactions b
where a.id=least(p.canonical,p.shadow) and b.id=greatest(p.canonical,p.shadow);
set local role authenticated;
select is(public.merge_duplicate_transactions(payload,public.preview_duplicate_merge(payload)->'data',1,gen_random_uuid(),
    'Associar evidência POSTED ao relato provisório')->>'ok','true','Canônico manual incorpora a evidência bancária liquidada') from match_provisional;
select is((select jsonb_build_array(r.row->>'id',r.row->>'blockedReason',r.row->>'availableCents')
  from jsonb_array_elements(public.read_payment_candidates(t.obligation_id,'EXPANDED',1,null,null,null,
    'Provisório sintético manual')->'data'->'rows') r(row)),
  jsonb_build_array(p.canonical,null::text,'19000'::text),'Busca retorna apenas o canônico elegível na obrigação do provisório')
  from match_targets t cross join match_provisional p where t.label='main';
select is((select count(*) from jsonb_array_elements(public.read_payment_candidates(t.obligation_id,'EXPANDED',1,null,null,null,
    'provisório sintético')->'data'->'rows') r(row) where r.row->>'id' in(p.canonical::text,p.shadow::text)),
  0::bigint,'Canônico provisório e sombra não liberam saldo a outra obrigação')
  from match_targets t cross join match_provisional p where t.label='oneoff';
select is((select status from public.payments_read r where r.id=(p.payment#>>'{data,id}')::uuid),
  'PROVISIONAL','Prova independente permite selecionar sem promover ou duplicar o pagamento') from match_provisional p;
reset role;

insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select m.household_id,m.ref_id,'prova-adicional-sintetica',m.id,'{}'::jsonb from match_movements m where m.label='provisional_shadow';
create temp table bank_evidence_case(label text primary key,transaction_id uuid,obligation_id uuid,amount text,report_version integer,payload jsonb,
  preview jsonb,receipt jsonb);
grant select,update on bank_evidence_case to authenticated;
insert into bank_evidence_case(label,transaction_id,obligation_id,amount,report_version)
  select 'promotion',p.canonical,t.obligation_id,'19000',null from match_provisional p cross join match_targets t where t.label='main'
  union all select 'reported',m.id,t.obligation_id,'39000',1 from match_movements m,match_targets t where m.label='strong' and t.label='reported'
  union all select 'covered',m.id,t.obligation_id,'6000',null from match_movements m,match_targets t where m.label='alias_only' and t.label='bill_partial';
insert into match_targets(label) values('unlinked');
set local role authenticated;
update match_targets t set commitment_id=(public.create_recurrence(jsonb_build_object(
  'description','Relato sem vínculo sintético','kind','FIXED','categoryId',c.category,'accountId',c.bank_a,
  'operationalPayerId',c.actor_a,'firstPeriod',c.period,'firstDueDate',c.due,'intervalMonths',1,'occurrenceCount',1,
  'regularCents','40000','responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid
  from match_context c where t.label='unlinked';
update match_targets t set obligation_id=(select o.id from public.obligations_read o where o.commitment_id=t.commitment_id) where t.label='unlinked';
select is(public.report_occurrence_payment(o.id,c.today,'10000',o.version,gen_random_uuid(),'Informar pagamento ainda sem vínculo')->>'ok','true',
  'Há um informe independente que não será selecionado')
  from match_targets t join public.recurrence_occurrences_read o on o.recurrence_id=t.commitment_id cross join match_context c where t.label='unlinked';
reset role;
insert into bank_evidence_case(label,transaction_id,obligation_id,amount,report_version)
  select 'unlinked',m.id,t.obligation_id,'40000',null from match_movements m,match_targets t where m.label='simple_amount' and t.label='unlinked';
create temp table bank_file_case as select gen_random_uuid() batch,gen_random_uuid() transaction_id,c.household_id,c.bank_a as bank,c.actor_a,c.auth_a,c.due
  from match_context c;
grant select on bank_file_case to service_role;
insert into private.import_batches(id,household_id,account_id,format,file_hash,mapping_hash,file_bytes,total_rows,next_ordinal,source_account_type,
  currency,options,state,inserted,created_by)
  select batch,household_id,bank,'OFX',repeat('1',64),repeat('2',64),1000,1,2,'BANK','BRL','{}','COMPLETE',1,actor_a from bank_file_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,
  status,reported_by,original_cents,original_currency,import_batch_id,file_fitid)
  select transaction_id,household_id,bank,'OFX',due::text,due,'Origem em arquivo sintético',5000,'OUT','UNCLASSIFIED','POSTED',actor_a,
    -5000,'BRL',batch,'fixture-bank-250' from bank_file_case;
insert into private.import_rows(household_id,batch_id,ordinal,transaction_id,external_id,outcome,data)
  select household_id,batch,1,transaction_id,'fixture-bank-250','INSERTED','{}' from bank_file_case;
insert into bank_evidence_case(label,transaction_id,obligation_id,amount,report_version)
  select 'file',f.transaction_id,t.obligation_id,'5000',null from bank_file_case f,match_targets t where t.label='window';
update bank_evidence_case e set payload=jsonb_build_object('transactionId',m.id,'transactionVersion',m.version,
  'contributions',jsonb_build_array(m.cents::text,'0'),'allocations',jsonb_build_array(jsonb_build_object(
    'obligationId',o.id,'obligationVersion',o.version,'cents',e.amount,'reportVersion',e.report_version)))
  from private.bank_transactions m,private.obligations o where m.id=e.transaction_id and o.id=e.obligation_id;
set local role authenticated;
select is(public.preview_bank_reconciliation(payload||jsonb_build_object('allocations',
  jsonb_build_array((payload#>'{allocations,0}')||'{"reportVersion":999}')))->>'code','VERSION_CONFLICT',
  'Vínculo explícito recusa versão de informe desatualizada') from bank_evidence_case where label='reported';
select is(public.preview_bank_reconciliation(payload||jsonb_build_object('allocations',
  jsonb_build_array((payload#>'{allocations,0}')||'{"cents":"6001"}')))->>'ok','false',
  'Conciliação direta não invade os 4000 já representados na fatura') from bank_evidence_case where label='covered';
update bank_evidence_case set preview=public.preview_bank_reconciliation(payload);
select is((select count(*) from bank_evidence_case where preview->>'ok'='true'),5::bigint,'Prévia aceita origens válidas nos cinco cenários');
select is(preview#>>'{data,allocations,0,openBeforeCents}','6000','Prévia respeita somente o saldo direto fora da fatura')
  from bank_evidence_case where label='covered';
select is(preview#>>'{data,allocations,0,report,cents}','41000','Prévia inclui copia do informe escolhido, mesmo de valor diferente')
  from bank_evidence_case where label='reported';
select is(e.preview#>>'{data,paymentId}',p.payment#>>'{data,id}','Prévia aponta o pagamento provisório canônico')
  from bank_evidence_case e cross join match_provisional p where e.label='promotion';

reset role;
update private.external_transaction_refs r set last_seen_at=clock_timestamp()
  from match_provisional p where r.transaction_id=p.shadow and r.external_id='prova-adicional-sintetica';
set local role authenticated;
select is(public.record_bank_reconciliation(payload,preview->'data',1,gen_random_uuid(),'Confirmar prova antiga')->>'code',
  'VERSION_CONFLICT','Mudança em segunda referência invalida prévia sem alterar versão do canônico')
  from bank_evidence_case where label='promotion';
update bank_evidence_case set preview=public.preview_bank_reconciliation(payload) where label='promotion';
update bank_evidence_case set receipt=public.record_bank_reconciliation(payload,preview->'data',(preview#>>'{data,paymentVersion}')::integer,
  gen_random_uuid(),'Confirmar conciliação sintética com prova');
select is((select count(*) from bank_evidence_case where receipt->>'ok'='true'),5::bigint,'Todas as provas válidas são confirmadas');
select is(e.receipt#>>'{data,id}',p.payment#>>'{data,id}','Promoção conserva o identificador do pagamento provisório')
  from bank_evidence_case e cross join match_provisional p where e.label='promotion';
select is((select jsonb_build_array(q.status,q.transaction_id,q.version) from public.payments_read q where q.id=(p.payment#>>'{data,id}')::uuid),
  jsonb_build_array('CONFIRMED'::text,p.canonical,2),'Promoção conserva origem canônica e aplica a nova versão') from match_provisional p;
select is((select jsonb_build_array(q.paid_on,q.posting_date) from public.payments_read q where q.id=(p.payment#>>'{data,id}')::uuid),
  jsonb_build_array(c.due,c.due+1),'Promoção preserva data original e usa data civil do extrato no caixa')
  from match_provisional p cross join match_context c;
select is((select count(*) from public.payments_read where transaction_id=p.shadow),0::bigint,'Sombra do extrato não cria pagamento separado')
  from match_provisional p;
select is((select jsonb_build_array(q.reported_payment_id,q.reported_payment_version,q.reported_cents)
  from public.calendar_occurrences_read q where q.obligation_id=e.obligation_id),
  jsonb_build_array((e.receipt#>>'{data,id}')::uuid,1,'41000'::text),'Informe escolhido fica ligado à geração efetiva')
  from bank_evidence_case e where e.label='reported';
select is(jsonb_build_array(d#>'{data,obligation,reported}',d#>'{data,obligation,status}'),
  '[null,"PARTIAL"]'::jsonb,'Fila não propõe vincular novamente informe cujo saldo permanece parcial')
  from bank_evidence_case e cross join lateral (select public.read_payment_candidates(e.obligation_id) d) p where e.label='reported';
select is((select jsonb_build_array(q.reported_payment_id,q.reported_payment_version,q.reported_cents,q.payment_status)
  from public.calendar_occurrences_read q where q.obligation_id=e.obligation_id),
  '[null,null,"10000","SETTLED"]'::jsonb,'Outro pagamento quita a parcela e mantém o informe independente')
  from bank_evidence_case e where e.label='unlinked';
select is(public.report_occurrence_payment(o.id,c.today,'900',o.version,gen_random_uuid(),'Registrar novo informe sintético')->>'ok',
  'true','Parcela parcial pode registrar nova versão de informe')
  from bank_evidence_case e join public.calendar_occurrences_read o on o.obligation_id=e.obligation_id
  cross join match_context c where e.label='reported';
select is((select jsonb_build_array(o.reported_version,o.reported_payment_id,o.reported_cents) from public.calendar_occurrences_read o
    where o.obligation_id=e.obligation_id),
  '[2,null,"900"]'::jsonb,'O vínculo anterior não concilia por consequência a nova versão')
  from bank_evidence_case e where e.label='reported';
select is(public.read_payment_candidates(e.obligation_id)#>>'{data,obligation,reported,version}','2',
  'Fila expõe o novo informe ainda sem conciliação') from bank_evidence_case e where e.label='reported';
select is(public.preview_duplicate_merge_reversal(m.id,m.version)#>>'{data,blocked,code}','VALIDATION_ERROR',
  'Não desfaz mesclagem que sustenta uma baixa bancária confirmada')
  from match_provisional p join public.transaction_duplicate_merges_read m on m.canonical_id=p.canonical;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.preview_undo_file_import(f.auth_a,'aal2',f.batch)#>>'{data,blocked,code}','VALIDATION_ERROR',
  'Arquivo que prova uma baixa bancária confirmada não pode ser desfeito') from bank_file_case f;
reset role;
select lives_ok('set constraints all immediate','Conservação e integridade da prova permanecem no commit');
\endif
select * from finish();
rollback;
