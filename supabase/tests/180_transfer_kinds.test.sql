begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
update private.classification_rules set active=false where household_id='11111111-1111-4111-8111-111111111111';
create temp table kinds_case(a uuid,b uuid,bank_a uuid default gen_random_uuid(),bank_b uuid default gen_random_uuid(),card_b uuid default gen_random_uuid(),joint_id uuid default gen_random_uuid(),payload jsonb,preview jsonb,result jsonb,link_id uuid,counts jsonb);
insert into kinds_case(a,b) select
  (select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (select id from public.household_members where user_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank_a,'11111111-1111-4111-8111-111111111111'::uuid,'Banco A tipos '||bank_a,'BANK','INDIVIDUAL',a from kinds_case
  union all select bank_b,'11111111-1111-4111-8111-111111111111','Banco B tipos '||bank_b,'BANK','INDIVIDUAL',b from kinds_case
  union all select card_b,'11111111-1111-4111-8111-111111111111','Cartão B tipos '||card_b,'CREDIT_CARD','INDIVIDUAL',b from kinds_case
  union all select joint_id,'11111111-1111-4111-8111-111111111111','Espécie conjunta tipos '||joint_id,'CASH','JOINT',null from kinds_case;
create temp table kinds_rows(name text,id uuid default gen_random_uuid(),account_id uuid,direction text,cents bigint default 10000);
insert into kinds_rows(name,account_id,direction) select name,case when account='A' then c.bank_a when account='B' then c.bank_b when account='CARD' then c.card_b else c.joint_id end,direction
  from kinds_case c cross join(values('own-out','A','OUT'),('own-in','B','IN'),('card-out','A','OUT'),('card-in','CARD','IN'),('couple-out','A','OUT'),('couple-in','B','IN'),('same-account-in','A','IN'),('wrong-card-out','CARD','OUT'),('joint-out','JOINT','OUT'),('joint-in','B','IN'),('wrong-amount-in','B','IN')) v(name,account,direction);
update kinds_rows set cents=12000 where name='wrong-amount-in';
insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,reported_by,payer_id)
  select r.id,'11111111-1111-4111-8111-111111111111',r.account_id,'2052-03-15','2052-03-15','Propósito sintético '||r.name,r.cents,r.direction,'UNCLASSIFIED',c.a,case when r.direction='OUT' and a.type<>'CREDIT_CARD' then c.a end
    from kinds_rows r cross join kinds_case c join private.accounts a on a.id=r.account_id;
update kinds_case set counts=jsonb_build_object('obligations',(select count(*) from private.obligations),'payments',(select count(*) from private.payments),'postings',(select count(*) from private.settlement_postings),'income',(select count(*) from private.income_periods));
grant select,update on kinds_case to authenticated;
grant select on kinds_rows to authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update kinds_case set payload=jsonb_build_object('id',null,'kind','OWN_TRANSFER','outgoing',jsonb_build_object('id',(select id from kinds_rows where name='own-out'),'version',1),'incoming',jsonb_build_object('id',(select id from kinds_rows where name='own-in'),'version',1),'fromMemberId',null,'toMemberId',null);
update kinds_case set preview=public.preview_transfer_link(payload);
select is(preview->>'ok','true','Transferência patrimonial entre integrantes é propósito explícito') from kinds_case;
select ok(preview->'data'->'warnings' ? 'PATRIMONIAL_FAMILY','Titulares diferentes exigem aviso patrimonial na prévia') from kinds_case;
select is(public.preview_transfer_link(jsonb_set(payload,'{incoming,id}',to_jsonb((select id from kinds_rows where name='same-account-in'))))->>'code','VALIDATION_ERROR','Duas pontas da mesma conta não formam transferência') from kinds_case;
select is(public.preview_transfer_link(jsonb_set(payload,'{incoming,id}',to_jsonb((select id from kinds_rows where name='wrong-amount-in'))))->>'code','VALIDATION_ERROR','Valores distintos não são ajustados ou completados silenciosamente') from kinds_case;
select is(public.preview_transfer_link(payload||jsonb_build_object('fromMemberId',a,'toMemberId',b))->>'code','VALIDATION_ERROR','OWN_TRANSFER não inventa acerto entre integrantes') from kinds_case;
select is(public.preview_transfer_link(jsonb_set(payload,'{kind}','"CARD_PAYMENT"'))->>'code','VALIDATION_ERROR','Propósito cartão exige crédito em CREDIT_CARD') from kinds_case;
update kinds_case set result=public.save_transfer_link(payload,preview->'data',0,gen_random_uuid(),'Assumir propósito patrimonial explicitamente');
select is(result->>'ok','true','Vínculo patrimonial é uma operação, sem acerto') from kinds_case;
update kinds_case set payload=jsonb_build_object('id',null,'kind','CARD_PAYMENT','outgoing',jsonb_build_object('id',(select id from kinds_rows where name='card-out'),'version',1),'incoming',jsonb_build_object('id',(select id from kinds_rows where name='card-in'),'version',1),'fromMemberId',null,'toMemberId',null);
update kinds_case set preview=public.preview_transfer_link(payload);
select is(preview->>'ok','true','CT-26: débito bancário e crédito de cartão têm vínculo bilateral') from kinds_case;
select is(jsonb_array_length(preview->'data'->'cashEffects'),1,'Crédito no cartão não inventa entrada de caixa') from kinds_case;
select ok(preview->'data'->'warnings' ? 'CARD_SETTLEMENT_PENDING','Identificação não afirma distribuição financeira às compras') from kinds_case;
select is(public.preview_transfer_link(jsonb_set(payload,'{outgoing,id}',to_jsonb((select id from kinds_rows where name='wrong-card-out'))))->>'code','VALIDATION_ERROR','Cartão não é conta de saída de caixa') from kinds_case;
select is(jsonb_array_length(public.preview_transfer_link(jsonb_set(payload,'{outgoing}','null'))->'data'->'cashEffects'),0,'Apenas crédito do cartão conserva contraparte pendente sem caixa fictício') from kinds_case;
update kinds_case set result=public.save_transfer_link(payload,preview->'data',0,gen_random_uuid(),'Identificar duas pontas do pagamento de fatura');
select is(result->>'ok','true','CT-26: uma operação identificada sem nova despesa ou pagamento financeiro') from kinds_case;
update kinds_case set payload=jsonb_build_object('id',null,'kind','COUPLE_SETTLEMENT','outgoing',jsonb_build_object('id',(select id from kinds_rows where name='couple-out'),'version',1),'incoming',jsonb_build_object('id',(select id from kinds_rows where name='couple-in'),'version',1),'fromMemberId',b,'toMemberId',a);
update kinds_case set preview=public.preview_transfer_link(payload);
select is(preview->>'ok','true','Atribuição explícita pode divergir da titularidade sem presumir quem financiou') from kinds_case;
select ok(preview->'data'->'warnings' ? 'DECLARED_MEMBERS','Prévia distingue titular e integrantes declarados') from kinds_case;
select ok(preview->'data'->'warnings' ? 'COUPLE_SETTLEMENT_PENDING','CT-46: vínculo não afirma baixa do saldo bilateral') from kinds_case;
select is(preview->'data'->>'fromMemberId',b::text,'Integrante é o declarado, não inferido pelo nome ou titular') from kinds_case;
select is(public.preview_transfer_link(payload||jsonb_build_object('toMemberId',b))->>'code','VALIDATION_ERROR','Acerto exige integrantes distintos ativos') from kinds_case;
select is(public.preview_transfer_link(payload||'{"fromMemberId":null,"toMemberId":null}')->>'code','VALIDATION_ERROR','Acerto nunca usa integrantes silenciosos por default') from kinds_case;
update kinds_case set result=public.save_transfer_link(payload,preview->'data',0,gen_random_uuid(),'Declarar integrantes divergentes dos titulares com justificativa');
select is(result->>'ok','true','CT-46: duas metades representam uma associação explícita') from kinds_case;
update kinds_case set link_id=(result->'data'->>'id')::uuid;
select is((select count(*)::int from public.transfer_links_read where id=c.link_id and kind='COUPLE_SETTLEMENT' and state='LINKED'),1,'CT-46: há somente uma associação de acerto') from kinds_case c;
select is((select from_member_id from public.transfer_links_read where id=c.link_id),b,'Escolha declarada fica preservada no vínculo') from kinds_case c;
select ok((select changes->'after'->'warnings' ? 'DECLARED_MEMBERS' from public.audit_events where entity_id=c.link_id and action='transfer.save'),'Histórico conserva o aviso aceito e as identidades da prévia') from kinds_case c;
update kinds_case set payload=jsonb_build_object('id',null,'kind','OWN_TRANSFER','outgoing',jsonb_build_object('id',(select id from kinds_rows where name='joint-out'),'version',1),'incoming',jsonb_build_object('id',(select id from kinds_rows where name='joint-in'),'version',1),'fromMemberId',null,'toMemberId',null);
select ok(public.preview_transfer_link(payload)->'data'->'warnings' ? 'PATRIMONIAL_FAMILY','Conta conjunta também exige propósito patrimonial explícito') from kinds_case;
select is(public.save_transfer_link(payload,public.preview_transfer_link(payload)->'data',0,gen_random_uuid(),'Compartilhar recursos patrimoniais da família')->>'ok','true','Conta conjunta não inventa rateio ou contribuição') from kinds_case;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated"}',true);
select is((select count(*)::int from public.transfer_links_read where id=c.link_id),0,'Família externa não lê operação bilateral') from kinds_case c;
select is(public.preview_transfer_reversal(link_id,1)->>'code','FORBIDDEN','Família externa não lê prévia de reversão') from kinds_case;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
-- [MFA removido na 0054] select is((select count(*)::int from public.transfer_transactions_read where account_id=c.bank_a),0,'AAL1 não lê candidatos financeiros') from kinds_case c;
-- [MFA removido na 0054] select is(public.preview_transfer_link(payload)->>'code','MFA_REQUIRED','AAL1 não cria prévia bilateral') from kinds_case;
-- [MFA removido na 0054] select is(public.save_transfer_link(payload,preview->'data',0,gen_random_uuid(),'AAL1 não salva vínculo')->>'code','MFA_REQUIRED','AAL1 não grava vínculo financeiro') from kinds_case;
reset role;
select is(jsonb_build_object('obligations',(select count(*) from private.obligations),'payments',(select count(*) from private.payments),'postings',(select count(*) from private.settlement_postings),'income',(select count(*) from private.income_periods)),counts,'Propósitos bilaterais preservam integralmente consumo, renda, pagamentos e postings existentes') from kinds_case;
set local role anon;
select throws_ok($$select public.preview_transfer_link('{}')$$,'42501',null,'Anônimo não chama o comando');
select throws_ok($$select * from public.transfer_links_read$$,'42501',null,'Anônimo não lê operações');
reset role;
select lives_ok($$set constraints all immediate$$,'Matriz dos três propósitos mantém invariantes reais');
select * from finish();
rollback;
