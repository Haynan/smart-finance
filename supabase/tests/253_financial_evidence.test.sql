begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','reserve_financial_evidence',array['jsonb','uuid'],'US-08-04: reserva vinculada e idempotente');
select has_function('public','finalize_financial_evidence',array['uuid','integer','text','uuid','text','uuid'],'US-08-04: confirmação após validação do arquivo');
select has_function('public','consume_financial_evidence_download',array['uuid','text'],'US-08-04: resgate do download vinculado ao ator');
select has_function('public','claim_financial_evidence_cleanup',array['integer'],'US-08-04: limpeza com CAS');
select has_function('public','list_financial_evidence',array['text','uuid','integer'],'Listagem paginada permite consultar anexos antigos');
select is((select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname='evidence_read'),
  0::bigint,'O prefixo da família não concede acesso direto ao bucket');
select to_regprocedure('public.claim_financial_evidence_cleanup(integer)') is not null as attachment_ready \gset
\if :attachment_ready
select ok(not has_function_privilege('authenticated','public.finalize_financial_evidence(uuid,integer,text,uuid,text,uuid)','EXECUTE')
  and not has_function_privilege('authenticated','public.finish_delete_financial_evidence(uuid,integer)','EXECUTE')
  and not has_function_privilege('authenticated','public.claim_financial_evidence_cleanup(integer)','EXECUTE')
  and has_function_privilege('service_role','public.finalize_financial_evidence(uuid,integer,text,uuid,text,uuid)','EXECUTE')
  and has_function_privilege('service_role','public.finish_delete_financial_evidence(uuid,integer)','EXECUTE')
  and has_function_privilege('service_role','public.claim_financial_evidence_cleanup(integer)','EXECUTE'),
  'Somente serviço confirma bytes validados e termina ou prepara limpeza');
select ok(not has_function_privilege('anon','public.issue_financial_evidence_download(uuid)','EXECUTE')
  and not has_table_privilege('authenticated','private.financial_evidence','SELECT')
  and not has_table_privilege('service_role','private.financial_evidence_download_keys','SELECT'),
  'Tabelas privadas, HMAC e download indisponíveis para acesso direto');

update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h where h.id=m.household_id;
create temp table evidence_context as
  select m.household_id,m.user_id auth_a,m.id actor_a,
    (select n.user_id from public.household_members n where n.household_id=m.household_id and n.id<>m.id) auth_b,
    (select n.id from public.household_members n where n.household_id=m.household_id and n.id<>m.id) actor_b,
    gen_random_uuid() session_a,gen_random_uuid() session_b,gen_random_uuid() other_session_a,
    gen_random_uuid() card,gen_random_uuid() bank,gen_random_uuid() category,gen_random_uuid() connection,gen_random_uuid() ref,gen_random_uuid() movement,
    (now() at time zone 'America/Fortaleza')::date today,date_trunc('month',now() at time zone 'America/Fortaleza')::date period,
    null::uuid recurrence_id,null::uuid obligation_id,null::uuid payment_id,null::uuid justification_id,
    null::uuid explanation_id,null::uuid next_justification_id,null::uuid purchase_id,null::uuid purchase_occurrence_id,
    null::uuid purchase_obligation_id,null::jsonb command
    from public.household_members m where m.user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id)
  select bank,household_id,'Banco sintético comprovante '||bank,'BANK','INDIVIDUAL',actor_a from evidence_context
  union all select card,household_id,'Cartão sintético comprovante '||card,'CREDIT_CARD','INDIVIDUAL',actor_a from evidence_context;
insert into private.categories(id,household_id,name,kind)
  select category,household_id,'Categoria sintética comprovante '||category,'CONSUMPTION' from evidence_context;
insert into private.bank_connections(id,household_id,owner_id,slot,mode,item_id,connector_id,is_sandbox,provider_status)
  select connection,household_id,actor_a,'A','mock',connection::text,17,true,'UPDATED' from evidence_context;
insert into private.external_account_refs(id,household_id,connection_id,account_id,external_account_id)
  select ref,household_id,connection,bank,bank::text from evidence_context;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,
  economic_type,status,reported_by,original_cents,original_currency)
  select movement,household_id,bank,'PLUGGY',today::text,today,'Movimento sintético para anexo',15000,'OUT','UNCLASSIFIED','POSTED',actor_a,-15000,'BRL'
  from evidence_context;
insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,data)
  select household_id,ref,movement::text,movement,'{}' from evidence_context;

create temp table evidence_files(label text primary key,kind text,payload jsonb,key uuid default gen_random_uuid(),id uuid,
  reserve jsonb,confirmed jsonb,removed jsonb,ticket text,expired_ticket text);
insert into evidence_files(label,kind) values('main','OBLIGATION'),('replay','PAYMENT'),('orphan','JUSTIFICATION'),('next_justification','JUSTIFICATION'),('retired_pending','OBLIGATION');
grant select,update on evidence_context,evidence_files to authenticated,service_role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated','session_id',session_a)::text,true) from evidence_context;
set local role authenticated;
update evidence_context c set recurrence_id=(public.create_recurrence(jsonb_build_object(
  'description','Obrigação sintética para comprovante','kind','FIXED','categoryId',c.category,'accountId',c.bank,
  'operationalPayerId',c.actor_a,'firstPeriod',c.period,'firstDueDate',c.today,'intervalMonths',1,'occurrenceCount',1,
  'regularCents','15000','responsibility','{"mode":"HALF"}'::jsonb),gen_random_uuid())#>>'{data,id}')::uuid;
update evidence_context c set obligation_id=(select r.obligation_id from public.recurrence_occurrences_read r
  where r.recurrence_id=c.recurrence_id and r.sequence=1);
update evidence_context c set command=jsonb_build_object('transactionId',movement,'transactionVersion',1,
  'contributions','["15000","0"]'::jsonb,'allocations',jsonb_build_array(jsonb_build_object(
    'obligationId',obligation_id,'obligationVersion',1,'cents','15000','reportVersion',null)));
update evidence_context c set payment_id=(public.record_bank_reconciliation(command,public.preview_bank_reconciliation(command)->'data',
  0,gen_random_uuid(),'Confirmar pagamento comprovável')#>>'{data,id}')::uuid;
update evidence_context c set command=jsonb_build_object('paymentId',payment_id,'paymentVersion',1,'obligationId',obligation_id,
  'obligationVersion',1,'explanationVersion',0,'decision','NEEDS_REVIEW','regularCents',null,'future',null,
  'adjustments','[]'::jsonb,'applyPendingCents','0','settle',false);
update evidence_context c set explanation_id=(public.record_bank_difference(command,public.preview_bank_difference(command)->'data',
  0,gen_random_uuid(),'Anotar uma justificativa sintética')#>>'{data,id}')::uuid;
update evidence_context c set justification_id=(select a.id from public.audit_events a where a.entity_id=c.explanation_id
  and a.action='reconciliation.explain' and a.changes#>>'{after,after,explanationVersion}'='1');
update evidence_context c set command=c.command||'{"explanationVersion":1}';
select is(public.record_bank_difference(command,public.preview_bank_difference(command)->'data',1,gen_random_uuid(),'Atualizar nota sem reanexar')->>'version',
  '2','Justificativa pode receber outra versão sem recriar anexo') from evidence_context;
update evidence_context c set next_justification_id=(select a.id from public.audit_events a where a.entity_id=c.explanation_id
  and a.action='reconciliation.explain' and a.changes#>>'{after,after,explanationVersion}'='2');
update evidence_context c set command=jsonb_build_object('accountId',card,'categoryId',category,
  'description','Compra sintética posteriormente substituída','contractDate',period,'totalCents','15000','installmentCount',1,
  'firstPeriod',period,'firstDueDate',today,'responsibility','{"mode":"HALF"}'::jsonb,'adoptOccurrences','[]'::jsonb);
update evidence_context c set purchase_id=(public.create_card_purchase_plan(command,public.preview_card_purchase_plan(command)->'data',
  0,gen_random_uuid(),'Cadastrar parcela sintética em cartão')#>>'{data,id}')::uuid;
update evidence_context c set (purchase_occurrence_id,purchase_obligation_id)=(select o.id,o.effective_obligation_id
  from public.card_purchase_occurrences_read o where o.commitment_id=c.purchase_id and o.sequence=1);
select ok(obligation_id is not null and payment_id is not null and justification_id is not null
  and next_justification_id is not null and justification_id<>next_justification_id and purchase_obligation_id is not null,
  'Fixture usa vínculos financeiros reais e dois eventos de explicação distintos') from evidence_context;
update evidence_files f set payload=jsonb_build_object('target',jsonb_build_object('kind',f.kind,'id',
  case f.label when 'replay' then c.payment_id when 'orphan' then c.justification_id
    when 'next_justification' then c.next_justification_id else c.purchase_obligation_id end),
  'name','Comprovante sintético.pdf','type','application/pdf','size',128) from evidence_context c;
select is(public.reserve_financial_evidence(jsonb_set(f.payload,'{target,id}',to_jsonb(c.explanation_id)),gen_random_uuid())->>'code','FORBIDDEN',
  'ID compartilhado da explicação não representa um evento exato') from evidence_files f cross join evidence_context c where f.label='orphan';
select is(public.reserve_financial_evidence(payload||'{"name":"img.png"}',gen_random_uuid())->>'code','VALIDATION_ERROR',
  'CT-41: extensão deve corresponder ao MIME declarado') from evidence_files where label='main';
select is(public.reserve_financial_evidence(payload||'{"name":"../falso.pdf"}',gen_random_uuid())->>'code','VALIDATION_ERROR',
  'CT-41: nome não aceita componentes de caminho') from evidence_files where label='main';
select is(public.reserve_financial_evidence(payload||'{"size":5242881}',gen_random_uuid())->>'code','VALIDATION_ERROR',
  'CT-41: limite do bucket validado antes de emitir upload') from evidence_files where label='main';
select is(public.reserve_financial_evidence(payload||'{"name":"falso.svg","type":"image/svg+xml"}',gen_random_uuid())->>'code','VALIDATION_ERROR',
  'CT-41: rejeita tipo que poderia executar conteúdo') from evidence_files where label='main';
update evidence_files f set reserve=public.reserve_financial_evidence(f.payload,f.key);
update evidence_files f set id=(f.reserve#>>'{data,id}')::uuid;
select is((select count(*) from evidence_files where reserve->>'ok'='true'),5::bigint,'Obrigação, pagamento e as duas versões de justificativa aceitam anexos');
select is(reserve#>>'{data,path}',c.household_id||'/'||f.id,'Somente os UUIDs geram o caminho')
  from evidence_files f cross join evidence_context c where f.label='main';
select is(jsonb_build_array(public.reserve_financial_evidence(payload,key)#>'{data,id}',
    public.reserve_financial_evidence(payload,key)#>'{data,version}',public.reserve_financial_evidence(payload,key)#>'{data,uploadAllowed}'),
  jsonb_build_array(id,1,true),'Replay dentro de uma hora reaproveita ID e versão originais') from evidence_files where label='main';
select is(public.reserve_financial_evidence(payload||'{"name":"Outro sintético.pdf"}',key)->>'code','IDEMPOTENCY_CONFLICT',
  'A mesma chave não autoriza metadados diferentes') from evidence_files where label='main';
select is(authorize#>>'{data,state}','PENDING','Apenas o iniciador pode confirmar a reserva')
  from evidence_files f cross join lateral(select public.authorize_financial_evidence(f.id,'CONFIRM') authorize) a where f.label='main';
select is(public.issue_financial_evidence_download(id)->>'code','FORBIDDEN','Reserva ainda sem validação não emite download')
  from evidence_files where label='main';
select is(jsonb_array_length(public.list_financial_evidence(kind,(payload#>>'{target,id}')::uuid)#>'{data,rows}'),0,
  'Reserva pendente nunca entra na lista de comprovantes') from evidence_files where label='main';
reset role;

insert into storage.objects(bucket_id,name,metadata)
  select 'financial-evidence',reserve#>>'{data,path}',jsonb_build_object('mimetype','application/pdf','size',128)
  from evidence_files where label in('main','retired_pending');
select ok((select f.upload_deadline>=clock_timestamp()+interval '2 hours' from private.financial_evidence f join evidence_files t using(id) where t.label='main'),
  'Janela conservadora do upload já existe antes de autorizar token');
select ok((select f.target_version=1 from private.financial_evidence f join evidence_files t using(id) where t.label='orphan'),
  'Versão original da justificativa fica presa ao anexo');
select ok((select f.target_version=2 from private.financial_evidence f join evidence_files t using(id) where t.label='next_justification'),
  'O evento seguinte resolve a sua própria versão');

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_b,'aal','aal2','role','authenticated','session_id',session_b)::text,true) from evidence_context;
set local role authenticated;
select is(public.authorize_financial_evidence(id,'CONFIRM')->>'code','FORBIDDEN','Outro integrante não recebe metadados de confirmação')
  from evidence_files where label='main';
select is((select count(*) from storage.objects where bucket_id='financial-evidence'),0::bigint,'CT-38: integrante não lê bytes por acesso direto');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
-- [MFA removido na 0054] select is(public.finalize_financial_evidence(f.id,1,repeat('1',64),c.auth_a,'aal1',f.key)->>'code','MFA_REQUIRED',
-- [MFA removido na 0054]   'Confirmação pelo servidor revalida AAL2') from evidence_files f cross join evidence_context c where f.label='main';
select is(public.finalize_financial_evidence(f.id,1,repeat('1',64),c.auth_b,'aal2',f.key)->>'code','FORBIDDEN',
  'Confirmação pelo servidor exige o iniciador da reserva') from evidence_files f cross join evidence_context c where f.label='main';
select is(public.finalize_financial_evidence(f.id,1,repeat('1',64),c.auth_a,'aal2',f.key)->>'code','VERSION_CONFLICT',
  'Reserva sem objeto no armazenamento não pode ser ativada') from evidence_files f cross join evidence_context c where f.label='orphan';
select is(public.finalize_financial_evidence(f.id,1,'hash-inválido',c.auth_a,'aal2',f.key)->>'code','VALIDATION_ERROR',
  'Ativação exige o hash dos bytes já validados') from evidence_files f cross join evidence_context c where f.label='main';
update evidence_files f set confirmed=public.finalize_financial_evidence(f.id,1,repeat('1',64),c.auth_a,'aal2',f.key)
  from evidence_context c where f.label='main';
select is(confirmed->>'version','2','Bytes validados ativam exatamente uma versão') from evidence_files where label='main';
select is(public.finalize_financial_evidence(f.id,1,repeat('1',64),c.auth_a,'aal2',f.key),f.confirmed,'Replay da confirmação mantém o recibo')
  from evidence_files f cross join evidence_context c where f.label='main';
reset role;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated','session_id',session_a)::text,true) from evidence_context;
set local role authenticated;
select is(jsonb_build_array(public.reserve_financial_evidence(payload,key)#>'{data,id}',
  public.reserve_financial_evidence(payload,key)#>'{data,version}',public.reserve_financial_evidence(payload,key)#>'{data,uploadAllowed}'),
  jsonb_build_array(id,1,false),'Replay de reserva ativa conserva versão original sem autorizar upload') from evidence_files where label='main';
select ok(public.authorize_financial_evidence(id,'CONFIRM')#>>'{data,sha256}'=repeat('1',64),'Só confirmação do iniciador recebe o hash para replay')
  from evidence_files where label='main';
select is((select array_agg(k order by k) from jsonb_object_keys(
  public.list_financial_evidence(f.kind,(f.payload#>>'{target,id}')::uuid)#>'{data,rows,0}') k),
  array['createdAt','fileName','id','mimeType','sizeBytes','state','version']::text[],'Listagem omite caminho, hash e ticket')
  from evidence_files f where f.label='main';
update evidence_files f set ticket=public.issue_financial_evidence_download(f.id)#>>'{data,token}' where f.label='main';
select is(public.consume_financial_evidence_download(f.id,f.ticket)#>>'{data,state}','ACTIVE','Download válido resolve o arquivo ativo')
  from evidence_files f where f.label='main';
select ok(split_part(f.ticket,'.',1)::bigint-floor(extract(epoch from clock_timestamp())) between 55 and 60,
  'Validade do ticket é de até 60 segundos') from evidence_files f where f.label='main';
select is(public.consume_financial_evidence_download(f.id,left(f.ticket,-1)||case when right(f.ticket,1)='a' then 'b' else 'a' end)->>'code',
  'FORBIDDEN','Alterar assinatura invalida o download') from evidence_files f where f.label='main';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated','session_id',other_session_a)::text,true)
  from evidence_context;
select is(public.consume_financial_evidence_download(id,ticket)->>'code','FORBIDDEN','Teste de sessão separada para o mesmo usuário')
  from evidence_files where label='main';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated')::text,true) from evidence_context;
select is(public.issue_financial_evidence_download(id)->>'code','FORBIDDEN','Emissão exige identificador de sessão no JWT')
  from evidence_files where label='main';
select is(public.consume_financial_evidence_download(id,ticket)->>'code','FORBIDDEN','Consumo exige identificador de sessão no JWT')
  from evidence_files where label='main';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated','session_id',session_a)::text,true)
  from evidence_context;
reset role;
update evidence_files f set expired_ticket='1699999999.'||
  encode(private.financial_evidence_signature(c.household_id,c.actor_a,c.auth_a,c.session_a,f.id,2,1699999999),'hex')
  from evidence_context c where f.label='main';
set local role authenticated;
select is(public.consume_financial_evidence_download(f.id,f.expired_ticket)->>'code','FORBIDDEN','Assinatura íntegra expirada não autoriza download')
  from evidence_files f where f.label='main';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal1','role','authenticated','session_id',session_a)::text,true) from evidence_context;
-- [MFA removido na 0054] select is(public.consume_financial_evidence_download(id,ticket)->>'code','MFA_REQUIRED','Ticket prévio ainda exige sessão AAL2')
-- [MFA removido na 0054]   from evidence_files where label='main';
reset role;
update public.household_members m set shared_policy_accepted_at=null,accepted_policy_version=null
  from evidence_context c where m.id=c.actor_a;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated','session_id',session_a)::text,true) from evidence_context;
set local role authenticated;
select is(public.consume_financial_evidence_download(id,ticket)->>'code','FORBIDDEN','Ticket prévio não autoriza após revogação do aceite')
  from evidence_files where label='main';
reset role;
update public.household_members m set shared_policy_accepted_at=now(),accepted_policy_version=h.shared_policy_version
  from public.households h join evidence_context c on c.household_id=h.id where m.id=c.actor_a;
set local role authenticated;

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_b,'aal','aal2','role','authenticated','session_id',session_b)::text,true) from evidence_context;
select is(public.consume_financial_evidence_download(id,ticket)->>'code','FORBIDDEN','Ticket de um integrante não é transferível ao outro')
  from evidence_files where label='main';
reset role;
insert into private.card_purchase_retirements(household_id,occurrence_id,obligation_id,adopted_obligation_id,approved_preview,created_by,reason)
  select household_id,purchase_occurrence_id,purchase_obligation_id,obligation_id,'{}',actor_a,'Substituir parcela sintética mantendo histórico'
  from evidence_context;
update private.card_purchase_occurrences o set effective_obligation_id=c.obligation_id,version=o.version+1
  from evidence_context c where o.id=c.purchase_occurrence_id;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.finalize_financial_evidence(f.id,1,repeat('2',64),c.auth_a,'aal2',f.key)->>'code','FORBIDDEN',
  'Objeto já enviado não pode ser ativado depois que a compra sai da fila de novas operações')
  from evidence_files f cross join evidence_context c where f.label='retired_pending';
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_b,'aal','aal2','role','authenticated','session_id',session_b)::text,true)
  from evidence_context;
set local role authenticated;
select is(public.reserve_financial_evidence(payload,gen_random_uuid())->>'code','FORBIDDEN','Compra retirada não admite nova reserva') from evidence_files where label='main';
select is(public.list_financial_evidence('OBLIGATION',c.purchase_obligation_id)#>>'{data,rows,0,state}','ACTIVE',
  'Comprovante já ativo de compra substituída continua no detalhe histórico') from evidence_context c;
select is(public.issue_financial_evidence_download(id)->>'ok','true','Outro integrante autorizado pode pedir seu próprio ticket')
  from evidence_files where label='main';
select is(public.authorize_financial_evidence(id,'CONFIRM')->>'code','FORBIDDEN','Repetição de confirmação não entrega hash ao outro integrante')
  from evidence_files where label='main';
reset role;
with prepared as (
  insert into private.financial_evidence(household_id,target_kind,target_id,target_version,actor_id,file_name,mime_type,size_bytes,
    state,version,sha256,created_at,expires_at,upload_deadline,confirmed_at)
  select c.household_id,'PAYMENT',c.payment_id,1,c.actor_a,'Página sintética '||n.n||'.pdf','application/pdf',1,
    'ACTIVE',2,repeat('3',64),statement_timestamp(),statement_timestamp()+interval '24 hours',statement_timestamp()+interval '3 hours',statement_timestamp()
    from evidence_context c cross join generate_series(1,105) n(n)
  returning id
) select count(*)=105 as paging_fixture from prepared \gset
select to_regprocedure('public.list_financial_evidence(text,uuid,integer)') is not null as paging_ready \gset
\if :paging_ready
create temp table evidence_expected_page as
  select jsonb_agg(q.id order by q.id) ids from (
    select e.id from private.financial_evidence e join evidence_context c on c.payment_id=e.target_id
      where e.target_kind='PAYMENT' and e.state='ACTIVE' order by e.created_at desc,e.id limit 20 offset 100
  ) q;
grant select on evidence_expected_page to authenticated;
set local role authenticated;
select is(jsonb_build_array(r.page->'page',r.page->'pageSize',r.page->'total',jsonb_array_length(r.page->'rows')),
  '[6,20,105,5]'::jsonb,'Página 6 inclui os anexos antigos após a centésima linha')
  from evidence_context c cross join lateral(select public.list_financial_evidence('PAYMENT',c.payment_id,6)->'data' as page) r;
select is((select jsonb_agg(a.v->'id' order by a.n)
  from jsonb_array_elements(public.list_financial_evidence('PAYMENT',c.payment_id,6)#>'{data,rows}') with ordinality a(v,n)),
  e.ids,'Ordem de página usa ID como desempate quando datas são iguais') from evidence_context c cross join evidence_expected_page e;
\endif
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal2","role":"authenticated","session_id":"ce6f3244-2834-4e25-babf-67cad3ed5ce9"}',true);
select is(public.reserve_financial_evidence(payload,gen_random_uuid())->>'code','FORBIDDEN','CT-38: outra família não anexa à obrigação')
  from evidence_files where label='main';
select is(public.consume_financial_evidence_download(id,ticket)->>'code','FORBIDDEN','CT-38: outra família não consome um ticket conhecido')
  from evidence_files where label='main';
select is(public.list_financial_evidence(kind,(payload#>>'{target,id}')::uuid)->>'code','FORBIDDEN','CT-38: outra família não lista anexos')
  from evidence_files where label='main';
select is(public.request_delete_financial_evidence(id,2,gen_random_uuid(),'Remoção não autorizada',true)->>'code','FORBIDDEN',
  'CT-38: outra família não suprime comprovante') from evidence_files where label='main';

select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated','session_id',session_a)::text,true) from evidence_context;
select is(public.request_delete_financial_evidence(id,2,key,'Excluir comprovante sintético',false)->>'code','VALIDATION_ERROR',
  'Exclusão exige confirmação explícita') from evidence_files where label='main';
update evidence_files f set removed=public.request_delete_financial_evidence(f.id,2,f.key,'Excluir comprovante sintético',true) where f.label='main';
select is(jsonb_build_array(removed#>'{data,state}',removed#>'{data,removalReady}',removed->'version'),
  '["DELETE_PENDING",false,3]'::jsonb,'Confirmação suspende acesso e aguarda o último token de upload anterior') from evidence_files where label='main';
select is(public.consume_financial_evidence_download(id,ticket)->>'code','FORBIDDEN','Ticket emitido antes da exclusão não autoriza um novo download')
  from evidence_files where label='main';
select is(public.list_financial_evidence(kind,(payload#>>'{target,id}')::uuid)#>>'{data,rows,0,state}','DELETE_PENDING',
  'O comprovante aguarda exclusão física explicitamente') from evidence_files where label='main';
reset role;

update private.financial_evidence e set created_at=clock_timestamp()-interval '25 hours',
  expires_at=clock_timestamp()-interval '1 hour',upload_deadline=clock_timestamp()-interval '22 hours'
  from evidence_files f where e.id=f.id and f.label='orphan';
update private.financial_evidence e set created_at=clock_timestamp()-interval '5 hours',expires_at=clock_timestamp()+interval '19 hours',
  upload_deadline=clock_timestamp()-interval '2 hours'
  from evidence_files f where e.id=f.id and f.label in('main','replay');
select set_config('request.jwt.claims',jsonb_build_object('sub',auth_a,'aal','aal2','role','authenticated','session_id',session_a)::text,true) from evidence_context;
set local role authenticated;
select is(public.reserve_financial_evidence(payload,key)#>>'{data,uploadAllowed}','false','Revisitar reserva antiga não estende a janela de envio')
  from evidence_files where label='replay';
select is(public.authorize_financial_evidence(id,'CONFIRM')#>>'{data,state}','PENDING','Confirmar bytes já enviados continua possível até 24 horas')
  from evidence_files where label='replay';
select is(public.request_delete_financial_evidence(id,2,key,'Excluir comprovante sintético',true)#>>'{data,removalReady}','true',
  'Repetir pedido passa a autorizar tentativa de remoção depois da janela') from evidence_files where label='main';
reset role;

select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
create temp table claimed_files as select public.claim_financial_evidence_cleanup(20) result;
select is((select count(*) from claimed_files c cross join lateral jsonb_array_elements(c.result#>'{data,rows}') r
  join evidence_files f on f.id=(r->>'id')::uuid where f.label in('main','orphan')),
  2::bigint,'Lote traz abandono expirado e exclusão explícita no mesmo retorno');
select is(public.finish_delete_financial_evidence(id,3)->>'code','VERSION_CONFLICT',
  'Finisher não atesta exclusão enquanto o registro de objeto existir') from evidence_files where label='main';
reset role;
-- A fixture modela a ausência consultada pelo SQL; a remoção física usa a API de Storage em Chromium.
update storage.objects set name=name||'.synthetic-removal' where bucket_id='financial-evidence'
  and name=(select reserve#>>'{data,path}' from evidence_files where label='main');
set local role service_role;
select is(public.finish_delete_financial_evidence(id,3)->>'version','4','Ausência do objeto permite finalizar a exclusão')
  from evidence_files where label='main';
select is(public.finish_delete_financial_evidence(id,3)->>'version','4','Repetir finisher não avança a versão outra vez')
  from evidence_files where label='main';
reset role;
select is((select jsonb_build_array(e.state,e.file_name,e.sha256,e.target_kind,e.target_id) from private.financial_evidence e where e.id=f.id),
  jsonb_build_array('DELETED'::text,'Comprovante sintético.pdf'::text,repeat('1',64),f.kind,(f.payload#>>'{target,id}')::uuid),
  'A exclusão física conserva metadados privados, autoria e vínculo') from evidence_files f where f.label='main';
select is((select count(*) from public.audit_events e where e.entity_id=f.id and e.action in('evidence.confirm','evidence.delete')
  and not (e.changes->'after' ?| array['fileName','path','sha256','token','bytes'])),2::bigint,
  'Auditoria registra confirmação e exclusão uma vez, sem carregar dados do arquivo') from evidence_files f where f.label='main';
select lives_ok('set constraints all immediate','Comprovantes preservam o grafo financeiro vinculado');
\endif
select * from finish();
rollback;
