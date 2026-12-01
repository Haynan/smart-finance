begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_function('public','preview_card_purchase_plan',array['jsonb'],'US-06-02: simular parcelamento');
select has_function('public','create_card_purchase_plan',array['jsonb','jsonb','integer','uuid','text'],'US-06-02: confirmar parcelamento');

create temp table plan_case as select
  household_id, id as actor, gen_random_uuid() as account, gen_random_uuid() as category,
  gen_random_uuid() as key, null::jsonb as payload, null::jsonb as preview, null::jsonb as receipt,
  (select count(*) from private.payments) as payments_before,
  (select count(*) from private.settlement_postings) as postings_before
  from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1'
  where household_id=(select household_id from plan_case);
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select account,household_id,'Cartão parcelado '||account,'CREDIT_CARD','INDIVIDUAL',actor from plan_case;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Categoria sintética '||category,'CONSUMPTION' from plan_case;
insert into private.income_periods(household_id,member_id,period,cents,confirmed)
  select m.household_id,m.id,d.period,case m.member_order when 0 then d.a else d.b end,true
    from public.household_members m join plan_case c using(household_id)
    cross join (values(date '2026-11-01',700000,300000),(date '2026-12-01',500000,500000)) d(period,a,b)
  on conflict (household_id,member_id,period) do update set cents=excluded.cents,confirmed=true;
update plan_case set payload=jsonb_build_object('accountId',account,'categoryId',category,
  'description','Aquisição sintética parcelada','contractDate','2026-11-20','totalCents','100000',
  'installmentCount',3,'firstPeriod','2026-12-01','firstDueDate','2026-12-31',
  'responsibility','{"mode":"HALF"}'::jsonb,'adoptOccurrences','[]'::jsonb);
grant select,update on plan_case to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;

update plan_case set preview=public.preview_card_purchase_plan(payload)->'data';
select is(public.preview_card_purchase_plan(payload)->'data',preview,'A prévia contratual é determinística') from plan_case;
select is(preview#>'{approval,shares}','["50000","50000"]'::jsonb,'CT-05: aprovação do total HALF') from plan_case;
select is((select jsonb_agg(jsonb_build_array(e->'sequence',e#>'{approval,total}',e#>'{approval,shares}') order by ord)
    from jsonb_array_elements(preview->'occurrences') with ordinality t(e,ord)),
  '[[1,"33333",["16667","16666"]],[2,"33333",["16666","16667"]],[3,"33334",["16667","16667"]]]'::jsonb,
  'CT-05: residual na última parcela e diferenças cumulativas por integrante') from plan_case;
select is(public.create_card_purchase_plan(payload,preview,1,key,'Confirmar compra parcelada')->>'code',
  'VERSION_CONFLICT','A criação exige a versão zero') from plan_case;
select is(public.create_card_purchase_plan(payload,preview||'{"occurrences":[]}',0,key,'Confirmar compra parcelada')->>'code',
  'VERSION_CONFLICT','A criação recusa uma prévia sem as parcelas aprovadas') from plan_case;
select is(public.preview_card_purchase_plan(payload-'installmentCount')->>'code','VALIDATION_ERROR',
  'Plano finito exige o número de parcelas') from plan_case;
select is(public.preview_card_purchase_plan(payload-'contractDate')->>'code','VALIDATION_ERROR',
  'Renda e confirmação têm data civil de contratação explícita') from plan_case;
select is(public.preview_card_purchase_plan(payload||'{"contractDate":"2027-01-20","responsibility":{"mode":"INCOME_RATIO"}}')->>'code',
  'VALIDATION_ERROR','Renda de dezembro não substitui janeiro sem confirmação') from plan_case;

update plan_case set payload=payload||'{"totalCents":"120000","installmentCount":6,"firstDueDate":"2027-01-31","responsibility":{"mode":"INCOME_RATIO"}}';
update plan_case set preview=public.preview_card_purchase_plan(payload)->'data';
reset role;
update private.income_periods set version=version+1
  where household_id=(select household_id from plan_case) and period='2026-11-01';
set local role authenticated;
select is(public.create_card_purchase_plan(payload,preview,0,key,'Confirmar compra parcelada')->>'code',
  'VERSION_CONFLICT','CT-08: nova versão da renda da contratação exige nova prévia') from plan_case;
update plan_case set preview=public.preview_card_purchase_plan(payload)->'data';
update plan_case set receipt=public.create_card_purchase_plan(payload,preview,0,key,'Confirmar compra parcelada');
select is(receipt->>'ok','true','Compra de 120000/6 confirmada antes de qualquer importação') from plan_case;
select is(public.create_card_purchase_plan(payload,preview,0,key,'Confirmar compra parcelada'),receipt,
  'Replay da criação devolve recibo e preserva as seis obrigações') from plan_case;
select is((select jsonb_agg(jsonb_build_array(o.period,o.due_date,o.total) order by o.period)
    from public.obligations_read o where o.commitment_id=(c.receipt#>>'{data,id}')::uuid),
  '[["2026-12-01","2027-01-31","20000"],["2027-01-01","2027-02-28","20000"],
    ["2027-02-01","2027-03-31","20000"],["2027-03-01","2027-04-30","20000"],
    ["2027-04-01","2027-05-31","20000"],["2027-05-01","2027-06-30","20000"]]'::jsonb,
  'CT-07/FIN-14: 20000 por competência, âncora de vencimento independente e nenhuma sétima despesa') from plan_case c;
reset role;
update private.income_periods set cents=1,version=version+1
  where household_id=(select household_id from plan_case) and period='2026-12-01';
set local role authenticated;
select is((select count(*)::int from public.obligations_read o where o.commitment_id=(c.receipt#>>'{data,id}')::uuid
    and o.snapshot->'shares'='["14000","6000"]'::jsonb
    and o.snapshot->'contract'='{"kind":"CARD_PURCHASE","contractDate":"2026-11-20"}'::jsonb
    and o.snapshot#>>'{incomeBasis,status}'='confirmed' and o.snapshot#>>'{incomeBasis,period}'='2026-11-01'
    and o.snapshot#>>'{incomeBasis,sourcePeriod}'='2026-11-01' and o.snapshot#>'{incomeBasis,weights}'='["700000","300000"]'::jsonb
    and o.snapshot#>>'{components,0,categoryId}'=c.category::text),6,
  'CT-08: cada obrigação conserva renda, política e categoria aprovadas mesmo com alteração da renda futura') from plan_case c;
reset role;
select is((select count(*) from private.payments),payments_before,'Criar plano conserva pagamentos') from plan_case;
select is((select count(*) from private.settlement_postings),postings_before,'Criar plano conserva lançamentos de acerto') from plan_case;
select throws_ok(format('update private.obligations set snapshot=snapshot-''contract'' where commitment_id=%L and sequence=1; set constraints all immediate',
  receipt#>>'{data,id}'),'23514',null,'Obrigação gerada conserva o marcador contratual autêntico') from plan_case;
select throws_ok(format('update private.obligations set snapshot=jsonb_set(snapshot,''{incomeBasis,period}'',''"2026-12-01"'') where commitment_id=%L and sequence=1; set constraints all immediate',
  receipt#>>'{data,id}'),'23514',null,'Base de renda da obrigação deve coincidir com a contratação') from plan_case;
select throws_ok(format('update private.commitments set contract_date=contract_date+1 where id=%L; set constraints all immediate',receipt#>>'{data,id}'),
  '23514',null,'Data da contratação confirmada é imutável') from plan_case;
set constraints all immediate;
select * from finish();
rollback;
