begin;
create extension if not exists pgtap with schema extensions;
select plan(10);
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1' where household_id='11111111-1111-4111-8111-111111111111';
delete from public.period_closures where household_id='11111111-1111-4111-8111-111111111111' and period='2042-03-01';
create temp table partial_case(a uuid,b uuid,account_id uuid,obligation_id uuid,result jsonb,payload jsonb,initial_a numeric);
insert into partial_case(a,b,payload) select (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),(select id from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  '{"description":"Parciais sintéticas com reversão","period":"2042-03-01","dueDate":"2042-03-15","total":"100","components":[{"description":"Consumo dividido","kind":"BASE","cents":"100","policy":{"mode":"HALF"}}]}'::jsonb;
create temp table partial_payments(n integer,payment_id uuid,transaction_id uuid);
grant select,update on partial_case to authenticated;grant select,insert on partial_payments to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update partial_case c set initial_a=(select confirmed::numeric from public.settlement_balances_read where member_id=c.a);
update partial_case set result=public.create_commitment(payload,public.preview_commitment(payload)->'data',0,gen_random_uuid(),'Compra sintética de um real');
update partial_case set obligation_id=(result->'data'->>'id')::uuid;
update partial_case set result=public.create_manual_account('{"name":"Caixa parciais pgTAP","type":"CASH","ownership":"JOINT","ownerId":null}',0,gen_random_uuid(),'Espécie sintética de parciais');
update partial_case set account_id=(result->'data'->>'id')::uuid;
do $$
declare input partial_case;n integer;movement jsonb;payload jsonb;result jsonb;amount bigint;
begin
  select * into input from partial_case;
  for n in 1..12 loop
    if n=11 then
      for result in select to_jsonb(p) from partial_payments p where mod(p.n,2)=0 loop
        result:=public.reverse_payment((result->>'payment_id')::uuid,'2042-03-16',1,gen_random_uuid(),'Reverter parcelas sintéticas de B');
        if result->>'ok'<>'true' then raise exception 'Reversão não aplicada';end if;
      end loop;
    end if;
    amount:=case when n=12 then 94 else 1 end;
    movement:=public.record_manual_entry(jsonb_build_object('accountId',input.account_id,'date','2042-03-15','direction','OUT','cents',amount::text,'description','Parcial sintética #'||n,
      'economicType','EXPENSE','payerId',input.a,'operatorId',null,'categoryId',null,'obligationId',input.obligation_id),0,gen_random_uuid(),'Relato sintético de parcial');
    if movement->>'ok'<>'true' then raise exception 'Movimento não criado';end if;
    payload:=jsonb_build_object('transactionId',movement->'data'->>'id','date','2042-03-17','confirmed',true,'contributions',case when n=12 then jsonb_build_array('44','50') else jsonb_build_array(amount::text,'0') end);
    result:=public.record_payment(payload,public.preview_payment(payload)->'data',0,gen_random_uuid(),'Confirmar parcial sintética');
    if result->>'ok'<>'true' then raise exception 'Parcial não aplicada: %',result->>'code';end if;
    insert into partial_payments values(n,(result->'data'->>'id')::uuid,(movement->'data'->>'id')::uuid);
  end loop;
end;
$$;
set constraints all immediate;
select is((select financed_a from public.payment_allocations_read where payment_id=p.payment_id),'0','Após reversão, novo centavo não excede A já financiado') from partial_payments p where n=11;
select is((select financed_b from public.payment_allocations_read where payment_id=p.payment_id),'1','Novo centavo recompõe B preservando snapshots') from partial_payments p where n=11;
select is((select count(*)::int from public.payment_allocations_read where payment_id in(select payment_id from partial_payments where mod(n,2)=0 and n<=10)),5,'Alocações revertidas continuam no histórico');
select is((select sum(a.cents::numeric)::text from public.payment_allocations_read a join public.payments_read p on p.id=a.payment_id and p.version=a.payment_version where p.status='CONFIRMED' and a.obligation_id=c.obligation_id),'100','Parciais após reversões completam exatamente o total') from partial_case c;
select is((select sum(a.financed_a::numeric)::text from public.payment_allocations_read a join public.payments_read p on p.id=a.payment_id and p.version=a.payment_version where p.status='CONFIRMED' and a.obligation_id=c.obligation_id),'50','Responsabilidade final de A é a aprovada') from partial_case c;
select is((select sum(a.financed_b::numeric)::text from public.payment_allocations_read a join public.payments_read p on p.id=a.payment_id and p.version=a.payment_version where p.status='CONFIRMED' and a.obligation_id=c.obligation_id),'50','Responsabilidade final de B é a aprovada') from partial_case c;
select is((select cents from public.payment_contributions_read where payment_id=(select payment_id from partial_payments where n=12) and member_id=c.a),'44','A confirma sua contribuição própria na última parcial') from partial_case c;
select is((select cents from public.payment_contributions_read where payment_id=(select payment_id from partial_payments where n=12) and member_id=c.b),'50','B contribui diretamente no mesmo pagamento') from partial_case c;
select is(((select confirmed::numeric from public.settlement_balances_read where member_id=c.a)-c.initial_a)::text,'0','Cada integrante financiou sua parte: nenhum adiantamento fictício') from partial_case c;
select is((select sum(cents::numeric)::text from public.settlement_postings_read where payment_id in(select payment_id from partial_payments)),'0','Todos os eventos e inversos mantêm soma zero');
reset role;
select * from finish();
rollback;
