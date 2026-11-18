begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_function('public','list_reconciliation_targets',array['date','integer'],'US-08-01: fila de obrigações com saldo');
select has_function('public','read_payment_candidates',array['uuid','text','integer','date','date','uuid','text'],'US-08-01: sugestão e busca ampliada');
select has_function('public','preview_payment_match_evidence',array['jsonb'],'US-08-01: prévia da evidência escolhida');
select has_function('public','approve_payment_match_evidence',array['jsonb','jsonb','uuid','text'],'US-08-01: aprovação explícita de evidência');
select to_regprocedure('public.list_reconciliation_targets(date,integer)') is not null
  and to_regprocedure('public.read_payment_candidates(uuid,text,integer,date,date,uuid,text)') is not null
  and to_regprocedure('public.preview_payment_match_evidence(jsonb)') is not null
  and to_regprocedure('public.approve_payment_match_evidence(jsonb,jsonb,uuid,text)') is not null as match_ready \gset
\if :match_ready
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
    ('provisional_shadow',c.bank_a,c.ref_a,0,19000,'Extrato do provisório sintético','POSTED',true,null,null),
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

create temp table match_approvals(label text,kind text,payload jsonb,preview jsonb,receipt jsonb);
grant select,update on match_approvals to authenticated;
insert into match_approvals(label,kind,payload)
  select t.label,p.kind,jsonb_build_object('obligationId',t.obligation_id,'obligationVersion',o.version,
    'transactionId',m.id,'transactionVersion',b.version,'kind',p.kind)
  from (values('main','evidence','REFERENCE'),('main','evidence','BENEFICIARY'),('main','evidence','ALIAS'),
    ('window','window_evidence','REFERENCE'),('main','scheduled','PENDING'),('main','transfer','TRANSFER')) p(target,source,kind)
  join match_targets t on t.label=p.target join match_movements m on m.label=p.source
  join private.obligations o on o.id=t.obligation_id join private.bank_transactions b on b.id=m.id;
update match_approvals set payload=jsonb_set(payload,'{kind}','"ALIAS"'::jsonb) where kind in('PENDING','TRANSFER');
update match_context c set before_ledger=jsonb_build_array(
  (select count(*) from private.payments p where p.household_id=c.household_id),
  (select count(*) from private.payment_allocations p where p.household_id=c.household_id),
  (select count(*) from private.settlement_postings p where p.household_id=c.household_id),
  (select count(*) from private.transaction_obligation_links l where l.household_id=c.household_id));
select ok(not has_function_privilege('anon','public.read_payment_candidates(uuid,text,integer,date,date,uuid,text)','EXECUTE'),
  'Movimentos candidatos exigem sessão financeira');
set local role authenticated;
select is((select array_agg(t.label order by t.label) from jsonb_array_elements(public.list_reconciliation_targets(c.period)->'data'->'rows') q(row)
  join match_targets t on t.obligation_id=(q.row->>'id')::uuid),
  array['bill_partial','held','main','oneoff','partial','reported','window']::text[],
  'Fila contém saldo próprio de recorrência e avulsa, sem quitação, projeção ou aquisição em cartão') from match_context c;
select is(public.read_payment_candidates(t.obligation_id)#>>'{data,obligation,openCents}','6000',
  'Fatura cobre 4000 de 10000 e preserva os 6000 do vencimento próprio') from match_targets t where t.label='bill_partial';
select is(public.read_payment_candidates(t.obligation_id)->>'code','FORBIDDEN',
  'Cobertura integral e composição incerta são indisponíveis para conciliação direta')
  from match_targets t where t.label in('bill_full','bill_uncertain');
select is((select jsonb_build_array(q.row->>'openCents',q.row->>'status',q.row->'reported')
  from jsonb_array_elements(public.list_reconciliation_targets(c.period)->'data'->'rows') q(row)
  join match_targets t on t.obligation_id=(q.row->>'id')::uuid where t.label='partial'),
  '["28000","PARTIAL",null]'::jsonb,'Saldo usa somente as alocações confirmadas vigentes') from match_context c;
select is(public.read_payment_candidates(t.obligation_id)->'data'->'obligation'->'reported',
  jsonb_build_object('paidOn',c.today,'cents','41000','version',1),'Detalhe reaproveita relato pendente da fila')
  from match_targets t cross join match_context c where t.label='reported';
select is(public.read_payment_candidates(t.obligation_id)#>>'{data,obligation,status}',
  'REPORTED','Detalhe preserva o mesmo estado canônico da fila') from match_targets t where t.label='reported';
select is((select q.row->>'score' from jsonb_array_elements(public.read_payment_candidates(t.obligation_id,'EXPANDED')->'data'->'rows') q(row)
  join match_movements m on m.id=(q.row->>'id')::uuid where m.label='strong'),
  '10','Referência, nome e identidade ainda não aprovados não dão pontos') from match_targets t where t.label='main';

update match_approvals set preview=public.preview_payment_match_evidence(payload);
select is((select count(*) from match_approvals where kind in('REFERENCE','BENEFICIARY','ALIAS') and preview->>'ok'='true'),4::bigint,
  'Referência, beneficiário e alias podem ser aprovados explicitamente');
select is((select count(*) from match_approvals where kind in('PENDING','TRANSFER') and preview->>'ok'='true'),0::bigint,
  'Agendamento e transferência própria não servem para aprovar evidência');
select ok(not (preview::text like '%REF-PAGAMENTO-SINTETICO%' or preview::text like '%'||repeat('a',64)||'%'),
  'Prévia não devolve chave bancária nem impressão do beneficiário') from match_approvals where label='main' and kind in('REFERENCE','BENEFICIARY','ALIAS');
select is(public.preview_payment_match_evidence(payload||'{"counterpartyKey":"forjada"}')->>'code',
  'VALIDATION_ERROR','Cliente não forja a chave do beneficiário') from match_approvals where label='main' and kind='BENEFICIARY';
select is(public.preview_payment_match_evidence(payload||'{"transactionVersion":999}')->>'code',
  'VERSION_CONFLICT','Escolha obsoleta da origem exige revisão')
  from match_approvals where label='main' and kind='REFERENCE';
select is(public.approve_payment_match_evidence(a.payload,(a.preview->'data')||'{"evidenceVersion":999}',gen_random_uuid(),
    'Aprovação adulterada')->>'code','VERSION_CONFLICT','Confirmação rejeita prévia alterada')
  from match_approvals a where label='main' and kind='REFERENCE';
reset role;
update private.external_transaction_refs r set provider_code='REF-CORRIGIDA-SINTETICA'
  from match_movements m where m.label='evidence' and r.transaction_id=m.id;
set local role authenticated;
select is(public.approve_payment_match_evidence(payload,preview->'data',gen_random_uuid(),'Prévia anterior à correção sem mudar versão')->>'code',
  'VERSION_CONFLICT','Mudança de prova invalida prévia sem depender da versão do movimento')
  from match_approvals where label='main' and kind='REFERENCE';
reset role;
update private.external_transaction_refs r set provider_code=m.reference
  from match_movements m where m.label='evidence' and r.transaction_id=m.id;
set local role authenticated;
update match_approvals set preview=public.preview_payment_match_evidence(payload) where kind in('REFERENCE','BENEFICIARY','ALIAS');
update match_approvals a set receipt=public.approve_payment_match_evidence(a.payload,a.preview->'data',
  case when a.label='main' and a.kind='REFERENCE' then c.approve_key else gen_random_uuid() end,
  'Aprovar evidência de correspondência') from match_context c where a.kind in('REFERENCE','BENEFICIARY','ALIAS');
select is((select count(*) from match_approvals where receipt->>'version'='1'),4::bigint,'Cada aprovação inicia a versão um da evidência');
select is(public.approve_payment_match_evidence(a.payload,a.preview->'data',c.approve_key,'Aprovar evidência de correspondência'),
  a.receipt,'Replay devolve o mesmo recibo sem outra aprovação')
  from match_approvals a cross join match_context c where a.label='main' and a.kind='REFERENCE';

update match_context set initial_read=(select public.read_payment_candidates(t.obligation_id)->'data' from match_targets t where t.label='main'),
  expanded_read=(select public.read_payment_candidates(t.obligation_id,'EXPANDED',1,null,null,null,null)->'data' from match_targets t where t.label='main');
select is(jsonb_build_array(initial_read->'total',jsonb_array_length(initial_read->'rows')),
  '[5,5]'::jsonb,'A lista inicial limita a cinco resultados inclusive na contagem') from match_context;
select is(expanded_read->>'total','18','Busca ampliada conta somente as demais origens elegíveis e o agendamento explícito')
  from match_context;
select is((select jsonb_agg(m.id order by m.id) from
    (select id from match_movements where label like 'tie_%' order by id limit 5) m),
  (select jsonb_agg(q.row->'id' order by q.i) from jsonb_array_elements(c.initial_read->'rows') with ordinality q(row,i)),
  'IDs estabilizam recorte de candidatos empatados') from match_context c;
select is((select count(*) from jsonb_array_elements(initial_read->'rows') q(row) where q.row->>'tied'='true'),
  5::bigint,'Empate inclui candidatos fora do recorte inicial') from match_context;
select is((select jsonb_build_array(q.row->>'score',q.row->>'amountDistance',q.row->'factors')
  from jsonb_array_elements(c.expanded_read->'rows') q(row) join match_movements m on m.id=(q.row->>'id')::uuid where m.label='strong'),
  '["80","1000",[{"kind":"REFERENCE","points":40},{"kind":"BENEFICIARY","points":30},{"kind":"DATE_NEAR","points":10}]]'::jsonb,
  'Diferença de valor em outra conta conserva a evidência forte e beneficiário exclui alias') from match_context c;
select is((select q.row->>'score' from jsonb_array_elements(c.expanded_read->'rows') q(row)
  join match_movements m on m.id=(q.row->>'id')::uuid where m.label='homonym'),
  '20','Homônimo sem identidade aprovada recebe somente pontos de data e valor') from match_context c;
select is((select q.row->>'score' from jsonb_array_elements(c.expanded_read->'rows') q(row)
  join match_movements m on m.id=(q.row->>'id')::uuid where m.label='alias_only'),
  '35','Alias aprovado reaproveita normalização exata de caixa e espaços') from match_context c;
select ok((select q.row->'evidenceKinds' ?& array['REFERENCE','BENEFICIARY','ALIAS']
  from jsonb_array_elements(c.expanded_read->'rows') q(row) join match_movements m on m.id=(q.row->>'id')::uuid where m.label='strong'),
  'Tipos oferecidos para aprovação são independentes dos fatores atualmente aplicados') from match_context c;
select is((select jsonb_build_array(q.row->>'blockedReason',q.row->'score',q.row->'factors',q.row->'evidenceKinds',q.row->'tied')
  from jsonb_array_elements(c.expanded_read->'rows') q(row) join match_movements m on m.id=(q.row->>'id')::uuid where m.label='scheduled'),
  '["NOT_POSTED",0,[],[],false]'::jsonb,'Agendamento aparece somente na busca manual como bloqueado e sem prova') from match_context c;
select is((select count(*) from jsonb_array_elements(c.expanded_read->'rows') q(row) join match_movements m on m.id=(q.row->>'id')::uuid
  where m.label in('no_proof','pending_revision','open_duplicate_1','open_duplicate_2','transfer','held','foreign_currency','card_consumption')),
  0::bigint,'Busca ampliada conserva travas de origem, vínculo, saldo e moeda') from match_context c;
select is((select array_agg(m.label order by m.label) from
    jsonb_array_elements(public.read_payment_candidates(t.obligation_id)->'data'->'rows') q(row)
    join match_movements m on m.id=(q.row->>'id')::uuid),
  array['window_end','window_start']::text[],'Janela inicial inclui exatamente −7 e +15 dias entre as referências vinculadas')
  from match_targets t where t.label='window';
select is((select count(*) from jsonb_array_elements(public.read_payment_candidates(t.obligation_id)->'data'->'rows') q(row)
    where q.row->>'tied'='true'),
  2::bigint,'Empate de pontuação permanece explícito mesmo com distância diferente')
  from match_targets t where t.label='window';
select is((select array_agg(m.label order by m.label) from
    jsonb_array_elements(public.read_payment_candidates(t.obligation_id,'EXPANDED',1,'2055-05-07','2055-05-31',null,'fora da janela')->'data'->'rows') q(row)
    join match_movements m on m.id=(q.row->>'id')::uuid),
  array['after_window','before_window']::text[],'Expansão manual encontra −8 e +16 dias via filtro sem aplicar score mínimo')
  from match_targets t where t.label='window';
select is((select count(*) from jsonb_array_elements(
    public.read_payment_candidates(t.obligation_id,'EXPANDED',1,null,null,c.bank_b,'PIX pagamento')->'data'->'rows') q(row)),
  1::bigint,'Busca ampliada filtra conta e termo literal') from match_targets t cross join match_context c where t.label='main';

reset role;
select is(jsonb_build_array(
  (select count(*) from private.payments p where p.household_id=c.household_id),
  (select count(*) from private.payment_allocations p where p.household_id=c.household_id),
  (select count(*) from private.settlement_postings p where p.household_id=c.household_id),
  (select count(*) from private.transaction_obligation_links l where l.household_id=c.household_id)),before_ledger,
  'Leitura, prévia e aprovação de evidência não criam pagamento, alocação, acerto nem vínculo') from match_context c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is(public.read_payment_candidates(t.obligation_id)->>'code','FORBIDDEN','Outra família não consulta candidatos do alvo')
  from match_targets t where t.label='main';
select is(public.preview_payment_match_evidence(a.payload)->>'code','FORBIDDEN','Outra família não obtém prévia de evidência')
  from match_approvals a where a.label='main' and a.kind='REFERENCE';
select is(public.approve_payment_match_evidence(a.payload,a.preview->'data',gen_random_uuid(),'Aprovação de outra família')->>'code',
  'FORBIDDEN','Outra família não altera evidência') from match_approvals a where a.label='main' and a.kind='REFERENCE';
reset role;
select lives_ok('set constraints all immediate','O grafo sintético conserva as regras monetárias existentes');
\endif
select * from finish();
rollback;
