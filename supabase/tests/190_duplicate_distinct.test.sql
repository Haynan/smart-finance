begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select has_function('public','preview_duplicate_merge',array['jsonb'],'US-05-04: associação explícita exige prévia');
update public.household_members set shared_policy_accepted_at=now(),accepted_policy_version='shared-v1';
create temp table merge_case(a uuid,account_id uuid default gen_random_uuid(),canonical uuid default gen_random_uuid(),shadow uuid default gen_random_uuid(),third uuid default gen_random_uuid(),candidate uuid,other_candidate uuid,merge_id uuid,payload jsonb,preview jsonb,result jsonb,receipt jsonb,key uuid default gen_random_uuid());
insert into merge_case(a) select id from public.household_members where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into private.accounts(id,household_id,name,type,ownership,owner_id) select account_id,'11111111-1111-4111-8111-111111111111','Sobreposição sintética '||account_id,'BANK','INDIVIDUAL',a from merge_case;
insert into private.bank_transactions(id,household_id,account_id,source,source_date_raw,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency)
 select id,'11111111-1111-4111-8111-111111111111',account_id,case when id=canonical then 'MANUAL' else 'PLUGGY' end,'2055-03-15','2055-03-15',case when id=canonical then 'Compra informada' else 'Compra no extrato' end,1000,'OUT','UNCLASSIFIED','PENDING',a,case when id=canonical then null else -1000 end,case when id=canonical then null else 'BRL' end from merge_case cross join lateral unnest(array[canonical,shadow,third]) id;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind) select '11111111-1111-4111-8111-111111111111'::uuid,account_id,least(canonical,shadow),greatest(canonical,shadow),'ATTRIBUTES' from merge_case returning id;
update merge_case c set candidate=(select id from private.duplicate_candidates where first_transaction_id=least(c.canonical,c.shadow) and second_transaction_id=greatest(c.canonical,c.shadow));
update merge_case set payload=jsonb_build_object('candidateId',candidate,'first',jsonb_build_object('id',least(canonical,shadow),'version',1),'second',jsonb_build_object('id',greatest(canonical,shadow),'version',1),'effectiveFirst',jsonb_build_object('id',least(canonical,shadow),'version',1),'effectiveSecond',jsonb_build_object('id',greatest(canonical,shadow),'version',1),'canonicalId',canonical);
grant select,update on merge_case to authenticated;
create function pg_temp.pair(p_id uuid,p_canonical uuid default null) returns jsonb language sql as $$
 select jsonb_build_object('candidateId',d.id,'first',jsonb_build_object('id',a.id,'version',a.version),'second',jsonb_build_object('id',b.id,'version',b.version),
 'effectiveFirst',jsonb_build_object('id',x.id,'version',x.version),'effectiveSecond',jsonb_build_object('id',y.id,'version',y.version))||case when p_canonical is null then '{}'::jsonb else jsonb_build_object('canonicalId',p_canonical) end
 from private.duplicate_candidates d join private.bank_transactions a on a.id=d.first_transaction_id join private.bank_transactions b on b.id=d.second_transaction_id
 join private.bank_transactions x on x.id=private.effective_transaction_id(d.household_id,a.id) join private.bank_transactions y on y.id=private.effective_transaction_id(d.household_id,b.id) where d.id=p_id;$$;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
set local role authenticated;
update merge_case set receipt=public.mark_duplicate_distinct(payload-'canonicalId',1,key,'Duas compras reais iguais');
select is(receipt->>'ok','true','CT15: confirmar distintos preserva ambas compras') from merge_case;
update merge_case set preview=public.preview_duplicate_merge(payload);
select is(preview->>'ok','true','Decisão DISTINCT incorreta pode ser corrigida por MERGE explícito') from merge_case;
select ok(preview->'data'->'warnings' ? 'PREVIOUS_DISTINCT','Prévia exige conferir a decisão DISTINCT anterior') from merge_case;
update merge_case set result=public.merge_duplicate_transactions(payload,preview->'data',2,gen_random_uuid(),'Corrigir decisão anterior com confirmação explícita');
select is(result->>'ok','true','MERGE corrige DISTINCT sem comando de reabrir') from merge_case;
update merge_case set merge_id=(result->'data'->>'id')::uuid;
select is((select state from public.duplicate_candidates_read where id=c.candidate),'DISTINCT','Decisão física anterior permanece identificável') from merge_case c;
select is((select effective_state from public.duplicate_candidates_read where id=c.candidate),'MERGED','Identidade efetiva igual prevalece sobre DISTINCT anterior') from merge_case c;
update merge_case set preview=public.preview_duplicate_merge_reversal(merge_id,1);
reset role;
update private.bank_transactions set original_description='Descrição posterior conservada',version=version+1 where id=(select shadow from merge_case);
set local role authenticated;
select is(public.reverse_duplicate_merge(merge_id,preview->'data',1,gen_random_uuid(),'Prévia anterior à alteração benigna')->>'code','VERSION_CONFLICT','Reversão exige prévia atual mesmo para metadata benigna') from merge_case;
update merge_case set preview=public.preview_duplicate_merge_reversal(merge_id,1);
select is(public.reverse_duplicate_merge(merge_id,preview->'data',1,gen_random_uuid(),'Preservar metadata benigna na separação')->>'ok','true','Metadata benigna não bloqueia reversão permanentemente') from merge_case;
select is((select description from public.review_transactions_history_read where id=c.shadow),'Descrição posterior conservada','Reversão não restaura descrição antiga') from merge_case c;
select is((select state from public.duplicate_candidates_read where id=c.candidate),'DISTINCT','Undo de MERGE reexpõe DISTINCT físico anterior') from merge_case c;
update merge_case set payload=pg_temp.pair(candidate,canonical);
update merge_case set preview=public.preview_duplicate_merge(payload);
update merge_case set result=public.merge_duplicate_transactions(payload,preview->'data',(preview->'data'->>'version')::int,gen_random_uuid(),'Associar novamente para prova de equivalência');
update merge_case set merge_id=(result->'data'->>'id')::uuid;
reset role;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind)
 select '11111111-1111-4111-8111-111111111111'::uuid,account_id,least(shadow,third),greatest(shadow,third),'ATTRIBUTES' from merge_case
 union all select '11111111-1111-4111-8111-111111111111'::uuid,account_id,least(canonical,third),greatest(canonical,third),'ATTRIBUTES' from merge_case;
update merge_case c set other_candidate=(select id from private.duplicate_candidates where first_transaction_id=least(c.shadow,c.third) and second_transaction_id=greatest(c.shadow,c.third));
set local role authenticated;
update merge_case set payload=pg_temp.pair(other_candidate,canonical);
select is(public.preview_duplicate_merge(payload)->'data'->>'canonicalId',canonical::text,'Terceira origem contra shadow pode escolher canônico efetivo C') from merge_case;
select is(public.preview_duplicate_merge(payload||jsonb_build_object('canonicalId',third))->>'code','VALIDATION_ERROR','Canônico com origens não pode virar shadow de B') from merge_case;
select is(public.mark_duplicate_distinct(payload-'canonicalId',1,gen_random_uuid(),'A e B são compras distintas')->>'ok','true','DISTINCT é gravado somente na evidência física A/B') from merge_case;
select is((select state from public.duplicate_candidates_read d where d.first_transaction_id=least(c.canonical,c.third) and d.second_transaction_id=greatest(c.canonical,c.third)),'OPEN','Decisão não é copiada permanentemente para C/B') from merge_case c;
select is((select effective_state from public.duplicate_candidates_read d where d.first_transaction_id=least(c.canonical,c.third) and d.second_transaction_id=greatest(c.canonical,c.third)),'DISTINCT','C/B é distinto apenas por equivalência atual A→C') from merge_case c;
select is((select needs_review from public.review_transactions_read where id=c.canonical),false,'Pendência considera somente candidato ainda acionável') from merge_case c;
update merge_case set preview=public.preview_duplicate_merge_reversal(merge_id,1);
select is(public.reverse_duplicate_merge(merge_id,preview->'data',1,gen_random_uuid(),'Desfazer equivalência para conferir decisões físicas')->>'ok','true','Separação mantém decisões físicas e recalcula equivalências') from merge_case;
select is((select effective_state from public.duplicate_candidates_read where id=c.other_candidate),'DISTINCT','A/B continua distinto após desfazer A→C') from merge_case c;
select is((select effective_state from public.duplicate_candidates_read d where d.first_transaction_id=least(c.canonical,c.third) and d.second_transaction_id=greatest(c.canonical,c.third)),'OPEN','C/B volta pendente quando não teve decisão própria') from merge_case c;
reset role;
insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind) select '11111111-1111-4111-8111-111111111111'::uuid,account_id,least(shadow,third),greatest(shadow,third),'ATTRIBUTES' from merge_case on conflict(household_id,first_transaction_id,second_transaction_id) do nothing;
select is((select state from private.duplicate_candidates where id=c.other_candidate),'DISTINCT','Replay físico não reabre decisão DISTINCT') from merge_case c;
select * from finish();
rollback;
