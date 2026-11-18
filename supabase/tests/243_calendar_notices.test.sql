begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_view('public','calendar_occurrences_read','US-07-03: uma base para lista e calendário');
select has_view('public','calendar_notices_read','US-07-03: avisos internos derivados');
select has_function('public','report_occurrence_payment',array['uuid','date','text','integer','uuid','text'],
  'US-07-03: informar pagamento aguardando conciliação');
select has_table('private','recurrence_payment_reports','FIN-24: evidência informada separada da liquidação');
select has_function('public','calendar_month_day_counts',array['date','uuid','text'],
  'US-07-03: os totais por dia cobrem o mês inteiro');

select to_regclass('public.calendar_occurrences_read') is not null
  and to_regclass('public.calendar_notices_read') is not null
  and to_regprocedure('public.report_occurrence_payment(uuid,date,text,integer,uuid,text)') is not null as calendar_ready \gset
\if :calendar_ready
create temp table calendar_case_context as
  select m.household_id,m.id as actor,gen_random_uuid() as category,gen_random_uuid() as bank,
    gen_random_uuid() as cash,gen_random_uuid() as report_key,
    (now() at time zone 'America/Fortaleza')::date as today,
    date_trunc('month',now() at time zone 'America/Fortaleza')::date as period,
    (select count(*) from private.payments) as initial_payments,
    (select count(*) from private.payment_allocations) as initial_allocations,
    (select count(*) from private.settlement_postings) as initial_postings
  from public.household_members m where m.user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Categoria de agenda '||category,'CONSUMPTION' from calendar_case_context;
insert into private.accounts(id,household_id,name,type,ownership)
  select a.id,c.household_id,'Conta de agenda '||a.id,a.type,'JOINT' from calendar_case_context c
  cross join lateral (values(c.cash,'CASH'),(c.bank,'BANK')) a(id,type);
insert into public.period_closures(household_id,period,snapshot)
  select household_id,'2002-02-01','{"teste":"pagamento fechado"}'::jsonb from calendar_case_context;

create temp table calendar_case as
  select c.household_id,s.label,
    jsonb_build_object('description','Agenda sintética '||s.label,'kind','FIXED','categoryId',c.category,
      'operationalPayerId',c.actor,'firstPeriod',c.period,'firstDueDate',s.due_on,'intervalMonths',1,'occurrenceCount',1,
      'regularCents','10000','responsibility',jsonb_build_object('mode','HALF'))||s.contract as payload,
    null::uuid as recurrence_id,null::uuid as occurrence_id,null::jsonb as report_result from calendar_case_context c
  cross join lateral (values
    ('report',c.today-3,'{}'::jsonb),('partial',c.today-3,'{}'::jsonb),('provisional',c.today-3,'{}'::jsonb),
    ('closed_earlier_report',c.today-3,'{}'::jsonb),
    ('due',c.today+3,'{"reminderDays":5}'::jsonb),('far',c.today+10,'{"reminderDays":5}'::jsonb),
    ('no_reminder',c.today+1,'{}'::jsonb),
    ('review_exact',c.today+10,jsonb_build_object('kind','ADJUSTABLE','reviewDate',c.today+2,'reminderDays',5)),
    ('review_month',c.today+10,jsonb_build_object('kind','ADJUSTABLE','reviewMonth',extract(month from c.today)::integer)),
    ('review_completed',c.today+10,jsonb_build_object('kind','ADJUSTABLE','reviewDate',c.today-5)),
    ('review_next',c.today+10,jsonb_build_object('kind','ADJUSTABLE','reviewDate',(c.period-interval '1 month')::date,
      'adjustmentIntervalMonths',2,'reminderDays',30,'occurrenceCount',null)),
    ('closed_competence',date '2003-01-31','{"firstPeriod":"2003-01-01"}'::jsonb)
  ) s(label,due_on,contract);
create temp table calendar_connection as
  select c.household_id,c.actor,t.label,t.status,t.expiry,gen_random_uuid() as id
    from calendar_case_context c cross join lateral (values
      ('expired','ACTIVE',now()-interval '1 day'),('soon','ACTIVE',now()+interval '2 days'),
      ('far','ACTIVE',now()+interval '40 days'),('archived','ARCHIVED',now()-interval '1 day')
    ) t(label,status,expiry);
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,connector_name,is_sandbox,
    provider_status,status,consent_expires_at,last_success_at)
  select id,household_id,actor,'A','mock',id::text,0,'Conexão sintética de agenda '||label,true,'UPDATED',status,expiry,now()-interval '2 days'
    from calendar_connection;
create temp table calendar_payment(label text,result jsonb);
grant select on calendar_case_context,calendar_connection to authenticated;
grant select,update on calendar_case to authenticated;
grant select,insert on calendar_payment to authenticated;

select ok(not has_function_privilege('anon','public.report_occurrence_payment(uuid,date,text,integer,uuid,text)','EXECUTE'),
  'Anônimo não informa pagamento');
select ok(not has_function_privilege('service_role','public.report_occurrence_payment(uuid,date,text,integer,uuid,text)','EXECUTE'),
  'Serviço não informa pagamento como integrante');
select ok(not has_table_privilege('authenticated','private.recurrence_payment_reports','INSERT'),
  'Relato usa somente comando protegido');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update calendar_case set recurrence_id=(public.create_recurrence(payload,gen_random_uuid())#>>'{data,id}')::uuid;
update calendar_case c set occurrence_id=(select o.id from public.calendar_occurrences_read o
  where o.recurrence_id=c.recurrence_id and o.sequence=1);
select is((select count(*) from calendar_case where occurrence_id is null),0::bigint,'Os casos partem do cadastro público');
select is((select to_jsonb(c)-array['reported_paid_on','reported_cents','reported_version','calendar_payment_status','reported_payment_id','reported_payment_version']
    from public.calendar_occurrences_read c where c.id=o.id),to_jsonb(o),
  'A agenda preserva exatamente os valores, vencimentos e estados da base de recorrências')
  from public.recurrence_occurrences_read o join calendar_case c on c.occurrence_id=o.id and c.label='due';
select is((select count(*) from public.calendar_notices_read n where n.kind='DUE' and n.entity_id=c.occurrence_id),
  1::bigint,'Vencimento dentro da antecedência tem aviso único') from calendar_case c where c.label='due';
select is((select count(*) from public.calendar_notices_read n where n.kind='DUE' and n.entity_id=c.occurrence_id),
  0::bigint,'Lembrete não aparece fora da janela nem sem escolha de antecedência') from calendar_case c where c.label in('far','no_reminder');
select is((select n.id from public.calendar_notices_read n where n.kind='DUE' and n.entity_id=c.occurrence_id),
  'DUE:'||c.occurrence_id::text,'Identidade estável deduplica avisos de vencimento') from calendar_case c where c.label='due';
select is((select n.event_on from public.calendar_notices_read n where n.kind='REVIEW' and n.entity_id=c.recurrence_id),
  g.today+2,'Aviso de reajuste respeita data contratual') from calendar_case c cross join calendar_case_context g where c.label='review_exact';
select is((select n.event_on from public.calendar_notices_read n where n.kind='REVIEW' and n.entity_id=c.recurrence_id),
  g.period,'Revisão por mês usa competência de ordenação') from calendar_case c cross join calendar_case_context g where c.label='review_month';
select is((select n.event_on from public.calendar_notices_read n where n.kind='REVIEW' and n.entity_id=c.recurrence_id),
  g.today-5,'Sem conclusão, a data de revisão anterior continua visível') from calendar_case c cross join calendar_case_context g where c.label='review_completed';
select is((select n.event_on from public.calendar_notices_read n where n.kind='REVIEW' and n.entity_id=c.recurrence_id),
  (g.period-interval '1 month')::date,'Ciclo pendente anterior tem prioridade sobre o próximo')
  from calendar_case c cross join calendar_case_context g where c.label='review_next';
select is(public.save_recurrence_revision(v.payload,public.preview_recurrence_revision(v.payload)->'data',1,gen_random_uuid(),
    'Concluir revisão contratual sintética')->>'ok','true','Revisão explícita grava novo valor regular')
  from calendar_case c cross join calendar_case_context g cross join lateral (select
    jsonb_build_object('id',c.recurrence_id,'kind','AMOUNT','period',g.period,'cents','12000','customAmounts',null) as payload
  ) v where c.label in('review_completed','review_next','review_month');
select is((select count(*) from public.calendar_notices_read n where n.kind='REVIEW' and n.entity_id=c.recurrence_id),
  0::bigint,'Ciclo de revisão concluído não reaparece') from calendar_case c where c.label in('review_completed','review_month');
select is((select n.event_on from public.calendar_notices_read n where n.kind='REVIEW' and n.entity_id=c.recurrence_id),
  case when (g.period+interval '1 month')::date<=g.today+30 then (g.period+interval '1 month')::date end,
  'Depois da revisão, o próximo ciclo volta à âncora civil no intervalo configurado')
  from calendar_case c cross join calendar_case_context g where c.label='review_next';
select is((select count(*) from (select n.id from public.calendar_notices_read n
    where n.entity_id in(select occurrence_id from calendar_case union all select recurrence_id from calendar_case union all select c.id from calendar_connection c)
    group by n.id having count(*)>1) duplicates),0::bigint,'Consultas de avisos não contêm duplicatas');
select is((select array_agg(c.label order by c.label) from public.calendar_notices_read n join calendar_connection c on c.id=n.entity_id where n.kind='CONSENT'),
  array['expired','soon']::text[],'CT-20: apenas conexões próximas da expiração ou expiradas vigentes geram aviso');
select is((select count(*) from public.calendar_notices_read n where n.kind='MISSING_PAYMENT' and n.entity_id=c.occurrence_id),
  1::bigint,'Vencida sem movimento pede conciliação') from calendar_case c where c.label='report';
select is((select to_jsonb(o)->>'calendar_payment_status' from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  'MISSING_PAYMENT','Agenda usa o estado canônico para vencida sem evidência') from calendar_case c where c.label='report';

select is(public.report_occurrence_payment(c.occurrence_id,g.today+1,'10000',1,gen_random_uuid(),'Data futura informada')->>'code',
  'VALIDATION_ERROR','Pagamento informado tem data civil não futura') from calendar_case c cross join calendar_case_context g where c.label='report';
select is(public.report_occurrence_payment(c.occurrence_id,'2002-02-10','10000',1,gen_random_uuid(),'Competência de caixa fechada')->>'code',
  'PERIOD_CLOSED','Competência da data de pagamento fechada bloqueia relato') from calendar_case c where c.label='report';
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'0',1,gen_random_uuid(),'Valor zero informado')->>'code',
  'VALIDATION_ERROR','Relato exige centavos positivos em texto') from calendar_case c cross join calendar_case_context g where c.label='report';
update calendar_case c set report_result=public.report_occurrence_payment(c.occurrence_id,g.today,'10000',1,g.report_key,'Pagamento sintético informado')
  from calendar_case_context g where c.label='report';
select is(c.report_result->>'version','2','Relato incrementa a versão usada em CAS') from calendar_case c where c.label='report';
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'10000',1,g.report_key,'Pagamento sintético informado'),c.report_result,
  'Replay devolve recibo sem duplicar relato ou auditoria') from calendar_case c cross join calendar_case_context g where c.label='report';
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'9000',1,g.report_key,'Pagamento sintético informado')->>'code',
  'IDEMPOTENCY_CONFLICT','Chave não é reutilizada para outro valor') from calendar_case c cross join calendar_case_context g where c.label='report';
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'9000',1,gen_random_uuid(),'Pagamento sintético informado')->>'code',
  'VERSION_CONFLICT','Versão antiga não sobrescreve evidência da outra pessoa') from calendar_case c cross join calendar_case_context g where c.label='report';
select is((select jsonb_build_array(o.reported_paid_on,o.reported_cents,o.reported_version,o.paid_cents,o.payment_status)
    from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  jsonb_build_array(g.today,'10000'::text,1,'0'::text,'OPEN'::text),
  'CT-35: saldo real permanece aberto com relato pendente') from calendar_case c cross join calendar_case_context g where c.label='report';
select is((select count(*) from public.calendar_notices_read n where n.kind='MISSING_PAYMENT' and n.entity_id=c.occurrence_id),
  0::bigint,'Relato pendente suprime aviso de pagamento não localizado') from calendar_case c where c.label='report';
select is((select e.changes#>>'{after,cents}' from public.audit_events e where e.entity_id=c.occurrence_id and e.action='recurrence.payment_report'),
  '10000','Auditoria registra os centavos do relato uma vez') from calendar_case c where c.label='report';
select is((select to_jsonb(o)->>'calendar_payment_status' from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  'REPORTED','Relato sem pagamento confirmado é pendência na agenda') from calendar_case c where c.label='report';
select is(public.report_occurrence_payment(c.occurrence_id,'2002-01-10','10000',1,gen_random_uuid(),'Relato original em período aberto')->>'ok',
  'true','Relato original pode ter data retroativa em competência aberta') from calendar_case c where c.label='closed_earlier_report';
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'1000',1,gen_random_uuid(),'Relato ainda sem correspondência')->>'ok',
  'true','Relato parcial pode ser informação independente de pagamento futuro') from calendar_case c cross join calendar_case_context g where c.label='partial';
reset role;
select is((select count(*) from private.payments),initial_payments,'Informar não cria pagamento') from calendar_case_context;
select is((select count(*) from private.payment_allocations),initial_allocations,'Informar não cria alocação') from calendar_case_context;
select is((select count(*) from private.settlement_postings),initial_postings,'Informar não cria lançamento no acerto') from calendar_case_context;
insert into public.period_closures(household_id,period,snapshot)
  select c.household_id,p.period,'{"teste":"competencia fechada"}'::jsonb from calendar_case_context c
  cross join (values(date '2002-01-01'),(date '2003-01-01')) p(period);
set local role authenticated;
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'10000',1,gen_random_uuid(),'Competência da parcela fechada')->>'code',
  'PERIOD_CLOSED','Competência da ocorrência fechada bloqueia relato') from calendar_case c cross join calendar_case_context g where c.label='closed_competence';
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'9000',2,gen_random_uuid(),'Mover relato a mês aberto')->>'code',
  'PERIOD_CLOSED','Mês fechado do relato anterior bloqueia edição mesmo com data nova aberta')
  from calendar_case c cross join calendar_case_context g where c.label='closed_earlier_report';
select is((select jsonb_build_array(o.reported_paid_on,o.reported_cents,o.reported_version,o.version)
    from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  '["2002-01-10","10000",1,2]'::jsonb,'Falha conserva data, valor e versões do relato anterior')
  from calendar_case c where c.label='closed_earlier_report';
select is((select count(*) from public.audit_events e where e.entity_id=c.occurrence_id and e.action='recurrence.payment_report'),
  1::bigint,'Falha não deixa auditoria de edição') from calendar_case c where c.label='closed_earlier_report';

do $$
declare
  ctx calendar_case_context;
  c record;
  movement jsonb;
  payment jsonb;
begin
  select * into strict ctx from calendar_case_context;
  for c in select a.label,o.obligation_id from calendar_case a join public.calendar_occurrences_read o on o.id=a.occurrence_id
    where a.label in('report','partial','provisional')
  loop
    movement:=public.record_manual_entry(jsonb_build_object('accountId',case when c.label='provisional' then ctx.bank else ctx.cash end,
     'date',ctx.today,'direction','OUT','cents',case when c.label='partial' then '4000' else '10000' end,
     'description','Pagamento sintético de agenda '||c.label,'economicType','EXPENSE','payerId',ctx.actor,'operatorId',null,
     'categoryId',null,'obligationId',c.obligation_id),0,gen_random_uuid(),'Registrar movimento da agenda');
    payment:=jsonb_build_object('transactionId',movement#>>'{data,id}','date',ctx.today,'confirmed',c.label<>'provisional',
     'contributions',jsonb_build_array(case when c.label='partial' then '4000' else '10000' end,'0'));
    insert into calendar_payment values(c.label,public.record_payment(payment,public.preview_payment(payment)->'data',0,gen_random_uuid(),
      'Registrar pagamento conhecido da agenda'));
  end loop;
end;
$$;
select is((select count(*) from calendar_payment where result->>'ok'='true'),3::bigint,'Confirmações e provisório usam os comandos reais da base');
select is((select jsonb_build_array(o.reported_paid_on,o.reported_cents,o.paid_cents,o.payment_status,o.reported_payment_id)
    from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  jsonb_build_array(g.today,'10000'::text,'10000'::text,'SETTLED'::text,null),
  'Liquidação sem vínculo conta uma única baixa e preserva o informe') from calendar_case c cross join calendar_case_context g where c.label='report';
select is((select to_jsonb(o)->>'calendar_payment_status' from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  'SETTLED','Estado canônico reconhece quitação confirmada') from calendar_case c where c.label='report';
select is((select jsonb_build_array(to_jsonb(o)->>'calendar_payment_status',o.reported_cents,o.paid_cents)
    from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  '["PARTIAL","1000","4000"]'::jsonb,'Confirmação parcial não concilia relato por mera semelhança de valor')
  from calendar_case c where c.label='partial';
select is((select n.label from public.calendar_notices_read n where n.kind='MISSING_PAYMENT' and n.entity_id=c.occurrence_id),
  'Saldo em aberto · Agenda sintética partial','Saldo parcial vencido gera aviso contextual mesmo com relato distinto')
  from calendar_case c where c.label='partial';
select is((select count(*) from public.calendar_notices_read n where n.kind='MISSING_PAYMENT' and n.entity_id=c.occurrence_id),
  0::bigint,'Pagamento provisório existente suprime aviso sem quitar') from calendar_case c where c.label='provisional';
select is((select jsonb_build_array(to_jsonb(o)->>'calendar_payment_status',o.payment_status,o.reported_cents,o.paid_cents)
    from public.calendar_occurrences_read o where o.id=c.occurrence_id),
  '["REPORTED","OPEN",null,"0"]'::jsonb,'Alocação provisória em versão ativa tem estado canônico sem saldo confirmado')
  from calendar_case c where c.label='provisional';
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'10000',2,gen_random_uuid(),'Já existe liquidação')->>'code',
  'VERSION_CONFLICT','Parcela liquidada não recebe outro relato') from calendar_case c cross join calendar_case_context g where c.label='report';
reset role;
select is((select count(*) from private.recurrence_payment_reports r where r.occurrence_id=c.occurrence_id),
  1::bigint,'Evidência original permanece guardada após a conciliação') from calendar_case c where c.label='report';
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
select is((select count(*) from public.calendar_occurrences_read o join calendar_case c on c.occurrence_id=o.id),0::bigint,
  'Outra família não vê calendário ou pagamentos informados');
select is((select count(*) from public.calendar_notices_read n where n.entity_id in(select occurrence_id from calendar_case
    union all select recurrence_id from calendar_case union all select id from calendar_connection)),0::bigint,
  'Outra família não vê avisos');
select is(public.report_occurrence_payment(c.occurrence_id,g.today,'10000',2,gen_random_uuid(),'Relato de outra família')->>'code',
  'FORBIDDEN','Outra família não informa pagamento') from calendar_case c cross join calendar_case_context g where c.label='report';
reset role;
select to_regprocedure('public.calendar_month_day_counts(date,uuid,text)') is not null as calendar_counts_ready \gset
\if :calendar_counts_ready
create temp table calendar_count_cases(sequence integer,receipt jsonb);
grant insert,select on calendar_count_cases to authenticated;
select ok(not has_function_privilege('anon','public.calendar_month_day_counts(date,uuid,text)','EXECUTE'),
  'Contagens do mês exigem sessão autenticada');
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
insert into calendar_count_cases
  select i,public.create_recurrence(jsonb_build_object('description','Contagem sintética de agenda '||i,
    'kind','FIXED','categoryId',c.category,'operationalPayerId',c.actor,'firstPeriod','2066-05-01',
    'firstDueDate',date '2066-05-01'+(i-1)%21,'intervalMonths',1,'occurrenceCount',1,'regularCents','10000',
    'responsibility',jsonb_build_object('mode','HALF')),gen_random_uuid())
  from calendar_case_context c cross join generate_series(1,22) s(i);
select is((select count(*) from calendar_count_cases where receipt->>'ok'='true'),22::bigint,'Mais de 20 ocorrências no mesmo mês');
select is(public.report_occurrence_payment(o.id,c.today,'10000',o.version,gen_random_uuid(),'Pagamento de agenda informado')->>'ok',
  'true','Filtro canônico tem um pagamento informado') from calendar_case_context c cross join calendar_count_cases t
  join public.calendar_occurrences_read o on o.recurrence_id=(t.receipt#>>'{data,id}')::uuid where t.sequence=21;
select is((select jsonb_build_array(count(*),sum(n.total)) from public.calendar_month_day_counts('2066-05-01',c.household_id) n),
  '[21,22]'::jsonb,'Contagem abrange as 21 datas e 22 ocorrências sem depender da página') from calendar_case_context c;
select is((select n.total from public.calendar_month_day_counts('2066-05-01',c.household_id) n where n.due_date='2066-05-01'),
  2,'Duas ocorrências no mesmo dia somam duas') from calendar_case_context c;
select is((select jsonb_build_array(count(*),sum(n.total)) from public.calendar_month_day_counts('2066-05-01',c.household_id,'PLANNED') n),
  '[20,21]'::jsonb,'Filtro planejado usa a mesma coluna canônica da lista') from calendar_case_context c;
select is((select jsonb_build_array(n.due_date,n.total) from public.calendar_month_day_counts('2066-05-01',c.household_id,'REPORTED') n),
  '["2066-05-21",1]'::jsonb,'Filtro informado inclui a data além dos primeiros 20 registros') from calendar_case_context c;
select is((select count(*) from public.calendar_month_day_counts('2066-05-15',c.household_id) n),0::bigint,
  'Entrada que não é competência não expande a consulta') from calendar_case_context c;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*) from public.calendar_month_day_counts('2066-05-01',c.household_id) n),0::bigint,
  'Contagem não divulga datas nem totais de outra família') from calendar_case_context c;
reset role;
\endif
set constraints all immediate;
\endif

select * from finish();
rollback;
