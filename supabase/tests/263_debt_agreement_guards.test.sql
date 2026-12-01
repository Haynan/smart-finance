begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create temp table card_guard as select gen_random_uuid() household_id,gen_random_uuid() auth_a,gen_random_uuid() auth_b,
  'guard-a-'||gen_random_uuid()||'@example.test' email_a,'guard-b-'||gen_random_uuid()||'@example.test' email_b,
  null::uuid actor_a,null::uuid actor_b,gen_random_uuid() category,gen_random_uuid() inactive_category,
  gen_random_uuid() financing_category,gen_random_uuid() cash,gen_random_uuid() creditor,gen_random_uuid() request_key,
  null::jsonb payload,null::jsonb preview,null::jsonb receipt,null::uuid acquisition_obligation,null::uuid repayment_obligation;
select private.initialize_household(household_id,'Proteções sintéticas do titular',email_a,email_b) from card_guard;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select auth_a,email_a,now(),'{"provider":"google"}'::jsonb from card_guard
  union all select auth_b,email_b,now(),'{"provider":"google"}'::jsonb from card_guard;
update card_guard c set actor_a=(select id from public.household_members where user_id=c.auth_a),
  actor_b=(select id from public.household_members where user_id=c.auth_b);
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id and (h.id=(select household_id from card_guard)
    or m.user_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select cash,household_id,'Espécie sintética','CASH','INDIVIDUAL',actor_a from card_guard;
insert into private.categories(id,household_id,name,kind,archived)
  select category,household_id,'Consumo sintético','CONSUMPTION',false from card_guard
  union all select inactive_category,household_id,'Consumo arquivado sintético','CONSUMPTION',true from card_guard
  union all select financing_category,household_id,'Financiamento sintético','FINANCING',false from card_guard;
insert into private.third_parties(id,household_id,name)
  select creditor,household_id,'Titular sintético existente' from card_guard;
create temp table adjustments(label text primary key,action text,due date,id uuid,initial jsonb,payload jsonb,preview jsonb,receipt jsonb,k uuid default gen_random_uuid());
insert into adjustments(label,action,due) values('forgive','FORGIVE','2056-05-03'),('cancel','CANCEL','2056-07-03'),
  ('guards','RENEGOTIATE','2056-09-03'),('moved','RENEGOTIATE','2055-04-10');
update adjustments a set initial=jsonb_build_object('description','Empréstimo sintético '||a.label,
  'creditor',jsonb_build_object('kind','EXISTING','id',g.creditor),'contractDate',a.due-30,
  'principalCents',null,'chargesCents',null,'totalToRepayCents',null,'forgiveness',null,
  'responsibility','{"mode":"HALF"}'::jsonb,'firstDueDate',a.due,'installmentCount',1,
  'receipt',jsonb_build_object('kind','OPENING','asOfDate',a.due-20,'balanceCents','6000','remainingPrincipalCents','5000',
    'remainingChargesCents','1000','priorPaidCount',null,'priorPaidCents',null))
from card_guard g;
create function pg_temp.adjust_preview(payload jsonb) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.preview_debt_agreement(jsonb)') is null then return null;end if;
  return public.preview_debt_agreement(payload);
end;$$;
create function pg_temp.adjust_record(payload jsonb,preview jsonb,k uuid,reason text) returns jsonb language plpgsql as $$
begin
  if to_regprocedure('public.record_debt_agreement(jsonb,jsonb,integer,uuid,text)') is null then return null;end if;
  return public.record_debt_agreement(payload,preview,(payload->>'debtVersion')::integer,k,reason);
end;$$;
grant select on card_guard to authenticated;
grant select,update on adjustments to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from card_guard;
set local role authenticated;
update adjustments a set id=(public.create_cash_loan(a.initial,public.preview_cash_loan(a.initial)->'data',0,gen_random_uuid(),
  'Abrir saldo sintético da prova')#>>'{data,id}')::uuid;
update adjustments a set payload=jsonb_build_object('debtId',a.id,'debtVersion',1,'adjustmentDate',a.due-1,'action',a.action)||
  case when a.action='RENEGOTIATE' then jsonb_build_object('firstDueDate',(a.due+interval '1 month')::date,
    'installmentCount',1,'chargesCents','50','discountCents','30') else '{}'::jsonb end;
select is((select count(*) from adjustments where id is not null),4::bigint,'Fixture contém quatro saldos auditáveis');
select is(pg_temp.adjust_preview(a.payload||'{"firstDueDate":"2056-06-01"}')->>'code','VALIDATION_ERROR',
  'Ações terminais não aceitam novo calendário implícito')
from adjustments a where a.label='forgive';
select is(pg_temp.adjust_preview(a.payload||'{"discountCents":"6050"}')->>'code','VALIDATION_ERROR',
  'Saldo zero exige ação terminal explícita, não renegociação')
from adjustments a where a.label='guards';
select is(pg_temp.adjust_preview(a.payload||'{"installmentCount":361}')->>'code','VALIDATION_ERROR',
  'Novo calendário tem no máximo 360 parcelas')
from adjustments a where a.label='guards';
select is(pg_temp.adjust_preview(a.payload||'{"debtVersion":2}')->>'code','VERSION_CONFLICT',
  'Prévia rejeita versão antiga de leitura')
from adjustments a where a.label='guards';
update adjustments a set preview=pg_temp.adjust_preview(a.payload)->'data';
select is(pg_temp.adjust_record(a.payload,a.preview,a.k,'')->>'code','VALIDATION_ERROR','Justificativa explícita é exigida')
from adjustments a where a.label='guards';
reset role;
insert into public.period_closures(household_id,period,snapshot) select household_id,'2056-09-01','{}'::jsonb from card_guard;
insert into public.period_closures(household_id,period,snapshot) select household_id,'2057-01-01','{}'::jsonb from card_guard;
set local role authenticated;
select is(pg_temp.adjust_record(a.payload,a.preview,a.k,'Tentar mover parcela fechada')->>'code','PERIOD_CLOSED',
  'Renegociar saldo de mês fechado falha mesmo após prévia anterior')
from adjustments a where a.label='guards';
select is(pg_temp.adjust_preview(a.payload||'{"adjustmentDate":"2057-01-02"}')->>'code','PERIOD_CLOSED',
  'Novo ajuste não pode contabilizar-se em um mês fechado')
from adjustments a where a.label='forgive';

update adjustments a set receipt=pg_temp.adjust_record(a.payload,a.preview,a.k,'Aplicar decisão sintética do acordo') where label<>'guards';
select is((select count(*) from adjustments where receipt->>'version'='2'),3::bigint,'Ações explícitas registram uma revisão cada');
select to_regprocedure('public.record_debt_agreement(jsonb,jsonb,integer,uuid,text)') is not null as debt_ready \gset
\if :debt_ready
select is(jsonb_build_array(l.agreement_status,l.agreement_version,l.open_cents,i.total_cents,i.adjusted_cents,i.open_cents,i.paid_cents),
  '["FORGIVEN",2,"0","6000","0","0","0"]'::jsonb,'Perdão extingue apenas saldo e preserva valor nominal histórico')
from adjustments a join public.cash_loans_read l on l.id=a.id join public.cash_loan_installments_read i on i.loan_id=l.id where a.label='forgive';
select is(jsonb_build_array(l.agreement_status,l.agreement_version,l.open_cents,l.remaining_installments),
  '["CANCELLED",2,"0",0]'::jsonb,'Cancelamento fica distinto de perdão e liquidação')
from adjustments a join public.cash_loans_read l on l.id=a.id where a.label='cancel';
select is(jsonb_build_array(l.agreement_status,l.agreement_version,l.open_cents),
  '["OPEN",1,"6000"]'::jsonb,'Fechamento preservou saldo e versão')
from adjustments a join public.cash_loans_read l on l.id=a.id where a.label='guards';
\endif
select is((select jsonb_build_array(l.data#>'{cash,knownDueCents}',l.data#>'{categories,rows,0,knownCents}')
  from (select public.read_monthly_plan('2055-04-01')->'data' data) l),'["0","1000"]'::jsonb,
  'Versão antiga preserva encargo em competência sem duplicar saldo no caixa');
select is((select jsonb_build_array(l.data#>'{cash,knownDueCents}',l.data#>'{cash,financingDueCents}',l.data#>'{categories,rows,0,knownCents}')
  from (select public.read_monthly_plan('2055-05-01')->'data' data) l),'["6020","6020","50"]'::jsonb,
  'Novo calendário tem saldo transferido, 50 de encargo novo e desconto de 30');
select is((select count(*) from public.settlement_postings_read s where s.household_id=g.household_id),0::bigint,
  'Acordos sem pagamento não produzem acerto') from card_guard g;
select is((select count(*) from public.audit_events e where e.entity_id=a.id and e.action='debt.forgive'),1::bigint,
  'Perdão tem evento explícito') from adjustments a where a.label='forgive';
select is((select count(*) from public.audit_events e where e.entity_id=a.id and e.action='debt.cancel'),1::bigint,
  'Cancelamento tem evento próprio') from adjustments a where a.label='cancel';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated')::text,true) from card_guard;
-- [MFA removido na 0054] select is(pg_temp.adjust_preview(a.payload)->>'code','MFA_REQUIRED','Prévia exige AAL2') from adjustments a where a.label='guards';
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is(pg_temp.adjust_preview(a.payload)->>'code','FORBIDDEN','Outra família não lê contrato fora do seu escopo') from adjustments a where a.label='guards';
reset role;
select lives_ok('set constraints all immediate','Grafo do saldo transferido e componentes fecha após alteração');
select * from finish();
rollback;
