create table private.card_bills (
 id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),account_id uuid not null,imported_bill_id uuid,
 closing_date date check(closing_date between '0001-01-01'::date and '9999-12-31'::date),due_date date check(due_date between '0001-01-01'::date and '9999-12-31'::date),
 total_cents bigint check(total_cents between -999999999999999 and 999999999999999),source_snapshot jsonb,
 version integer not null default 1 check(version>0),confirmed_by uuid not null,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(household_id,id),unique(imported_bill_id),check((imported_bill_id is null)=(source_snapshot is null)),
 foreign key(household_id,account_id) references private.accounts(household_id,id),foreign key(household_id,imported_bill_id) references private.imported_bills(household_id,id),
 foreign key(household_id,confirmed_by) references public.household_members(household_id,id)
);
create index card_bills_account on private.card_bills(household_id,account_id,due_date,id);
create table private.card_bill_items (
 id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),bill_id uuid not null,kind text not null check(kind in('TRANSACTION','ADJUSTMENT')),
 transaction_id uuid,description text not null check(length(btrim(description)) between 1 and 1000),cents bigint check(cents between -999999999999999 and 999999999999999),
 original_cents bigint check(original_cents between -999999999999999 and 999999999999999),original_currency text check(original_currency~'^[A-Z]{3}$'),imported_charge_id text,
 approved_basis jsonb not null check(jsonb_typeof(approved_basis)='object'),created_by uuid not null,created_at timestamptz not null default clock_timestamp(),removed_by uuid,removed_at timestamptz,
 unique(household_id,id),check((kind='TRANSACTION')=(transaction_id is not null)),check((removed_by is null)=(removed_at is null)),
 check(kind<>'TRANSACTION' or imported_charge_id is null),check(imported_charge_id is null or length(imported_charge_id) between 1 and 200),
 foreign key(household_id,bill_id) references private.card_bills(household_id,id),foreign key(household_id,transaction_id) references private.bank_transactions(household_id,id),
 foreign key(household_id,created_by) references public.household_members(household_id,id),foreign key(household_id,removed_by) references public.household_members(household_id,id)
);
create unique index card_bill_active_transaction on private.card_bill_items(household_id,transaction_id) where removed_at is null and transaction_id is not null;
create unique index card_bill_active_charge on private.card_bill_items(household_id,bill_id,imported_charge_id) where removed_at is null and imported_charge_id is not null;
create index card_bill_items_bill on private.card_bill_items(household_id,bill_id,created_at,id);
alter table private.card_bills enable row level security;
alter table private.card_bill_items enable row level security;
revoke all on private.card_bills,private.card_bill_items from public,anon,authenticated,service_role;
grant select on private.card_bills,private.card_bill_items to authenticated;
create policy card_bill_read on private.card_bills for select to authenticated using(private.financial_member(household_id));
create policy card_bill_item_read on private.card_bill_items for select to authenticated using(private.financial_member(household_id));

create function private.card_bill_source(p_data jsonb) returns jsonb language sql immutable security invoker set search_path='' as $$
 select jsonb_build_object('externalId',p_data->>'externalId','closingDate',p_data->>'closingDate','dueDate',p_data->>'dueDate',
 'totalCents',p_data->>'totalCents','originalTotalCents',p_data->>'originalTotalCents','currency',p_data->>'currency',
 'minimumPaymentCents',p_data->>'minimumPaymentCents','allowsInstallments',p_data->'allowsInstallments',
 'financeCharges',case when jsonb_typeof(p_data->'financeCharges')='array' then (select coalesce(jsonb_agg(jsonb_build_object('id',c->>'id','type',c->>'type','cents',c->>'cents','currency',c->>'currency') order by c->>'id'),'[]') from jsonb_array_elements(p_data->'financeCharges')c) end,
 'payments',case when jsonb_typeof(p_data->'payments')='array' then (select coalesce(jsonb_agg(jsonb_build_object('id',c->>'id','type',c->>'type','date',c->>'date','cents',c->>'cents','currency',c->>'currency','mode',c->>'mode') order by c->>'id'),'[]') from jsonb_array_elements(p_data->'payments')c) end);$$;

create view public.card_bill_sources_read with(security_invoker=true) as
 select b.id as imported_bill_id,b.household_id,a.account_id,b.account_ref_id,b.external_id,(b.data->>'closingDate')::date as closing_date,(b.data->>'dueDate')::date as due_date,
 b.data->>'totalCents' as total_cents,b.data->>'originalTotalCents' as original_total_cents,b.data->>'currency' as original_currency,
 b.data->'financeCharges' as finance_charges,b.data->'payments' as reported_payments,private.card_bill_source(b.data) as source_snapshot,c.id as existing_bill_id
 from private.imported_bills b join private.external_account_refs a on a.household_id=b.household_id and a.id=b.account_ref_id
 join private.accounts account on account.household_id=a.household_id and account.id=a.account_id and account.type='CREDIT_CARD'
 left join private.card_bills c on c.household_id=b.household_id and c.imported_bill_id=b.id;

create function private.card_bill_provenance(p_household uuid,p_transaction uuid) returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('refId',r.id,'originTransactionId',r.transaction_id,'accountRefId',r.account_ref_id,
 'billId',r.data->'cardMetadata'->>'billId','cardMetadata',r.data->'cardMetadata') order by r.id),'[]')
 from private.identity_group(p_household,p_transaction) g join private.external_transaction_refs r on r.household_id=p_household and r.transaction_id=g.id;$$;
create function private.card_bill_transaction_basis(p_household uuid,p_transaction uuid) returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('transactionId',r.id,'canonicalId',r.canonical_id,'accountId',r.account_id,'version',r.version,'date',r.civil_date,'description',r.description,
 'cents',r.cents,'originalCents',r.original_cents,'originalCurrency',coalesce(r.original_currency,r.currency),'direction',r.direction,'economicType',r.economic_type,
 'categoryId',r.category_id,'operatorId',r.operational_member_id,'reviewState',r.review_state,'responsibility',r.responsibility,
 'needsReview',r.needs_review or r.review_state<>'CONFIRMED' or r.import_undone_at is not null,'importUndoneAt',r.import_undone_at,
 'obligations',private.physical_obligation_graph(p_household,r.id),'provenance',private.card_bill_provenance(p_household,r.id))
 from public.review_transactions_history_read r where r.household_id=p_household and r.id=p_transaction;$$;
create function private.card_bill_charge_basis(p_household uuid,p_source uuid,p_charge text) returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('importedBillId',b.id,'charge',c) from private.imported_bills b
 cross join lateral jsonb_array_elements(coalesce(nullif(private.card_bill_source(b.data)->'financeCharges','null'),'[]')) c
 where b.household_id=p_household and b.id=p_source and c->>'id'=p_charge;$$;

create view public.card_bill_transaction_candidates_read with(security_invoker=true) as
 select r.id as transaction_id,r.household_id,r.account_id,r.version,r.civil_date as date,r.description,r.cents,r.original_cents,coalesce(r.original_currency,r.currency) as original_currency,
 r.responsibility,r.needs_review or r.review_state<>'CONFIRMED' as needs_review,private.card_bill_provenance(r.household_id,r.id) as provenance,i.bill_id as active_bill_id
 from public.review_transactions_read r left join private.card_bill_items i on i.household_id=r.household_id and i.transaction_id=r.id and i.removed_at is null
 where r.account_type='CREDIT_CARD' and r.direction='OUT' and r.economic_type in('UNCLASSIFIED','EXPENSE','FEE') and r.import_undone_at is null;

create view public.card_bill_items_read with(security_invoker=true) as
 select i.id,i.household_id,i.bill_id,i.kind,i.transaction_id,case when i.transaction_id is not null then private.effective_transaction_id(i.household_id,i.transaction_id) end as canonical_id,
 i.description,i.cents::text as cents,i.original_cents::text as original_cents,i.original_currency,i.imported_charge_id,i.approved_basis,current.basis as current_basis,
 current.basis is distinct from i.approved_basis or coalesce((current.basis->>'needsReview')::boolean,false) as needs_review,
 coalesce(r.responsibility,'UNASSIGNED') as responsibility,r.obligation_id,r.obligation_version,i.created_at,i.removed_at
 from private.card_bill_items i join private.card_bills b on b.household_id=i.household_id and b.id=i.bill_id
 left join public.review_transactions_history_read r on r.household_id=i.household_id and r.id=i.transaction_id
 cross join lateral(select case when i.kind='TRANSACTION' then private.card_bill_transaction_basis(i.household_id,i.transaction_id)
 when i.imported_charge_id is not null then private.card_bill_charge_basis(i.household_id,b.imported_bill_id,i.imported_charge_id) else i.approved_basis end as basis offset 0) current;

-- Os agregados podem exceder o limite por item; numeric inteiro e texto preservam todos os centavos.
create function private.card_bill_summary(p_total text,p_items jsonb,p_source_changed boolean default false) returns jsonb language sql immutable security invoker set search_path='' as $$
 with totals as(select coalesce(sum((i->>'cents')::numeric),0) as known,count(*) as items,count(*) filter(where i->>'cents' is null) as unknown,
 count(*) filter(where (i->>'needsReview')::boolean)+case when p_source_changed then 1 else 0 end as pending from jsonb_array_elements(p_items)i)
 select jsonb_build_object('totalCents',p_total,'knownItemsCents',known::text,'unexplainedCents',(p_total::numeric-known)::text,'itemCount',items,
 'unknownItemCount',unknown,'pendingReviewCount',pending,'coverageState',case when p_total is null then 'UNKNOWN' when p_total::numeric<>known or unknown>0 or pending>0 then 'INCOMPLETE' else 'COMPLETE' end) from totals;$$;

create view public.card_bills_read with(security_invoker=true) as
 select b.id,b.household_id,b.account_id,a.name as account_name,a.ownership,a.owner_id,b.imported_bill_id,b.closing_date,b.due_date,b.total_cents::text as total_cents,
 b.source_snapshot->>'originalTotalCents' as original_total_cents,b.source_snapshot->>'currency' as original_currency,b.source_snapshot,
 changed.value as source_changed,b.version,b.confirmed_by,b.created_at,b.updated_at,
 summary.value->>'knownItemsCents' as known_items_cents,summary.value->>'unexplainedCents' as unexplained_cents,(summary.value->>'itemCount')::bigint as item_count,
 (summary.value->>'unknownItemCount')::bigint as unknown_item_count,(summary.value->>'pendingReviewCount')::bigint as pending_review_count,summary.value->>'coverageState' as coverage_state
 from private.card_bills b join private.accounts a on a.household_id=b.household_id and a.id=b.account_id
 left join private.imported_bills source on source.household_id=b.household_id and source.id=b.imported_bill_id
 cross join lateral(select b.imported_bill_id is not null and (source.id is null or private.card_bill_source(source.data) is distinct from b.source_snapshot) as value) changed
 cross join lateral(select private.card_bill_summary(b.total_cents::text,coalesce((select jsonb_agg(jsonb_build_object('cents',i.cents,'needsReview',i.needs_review)) from public.card_bill_items_read i where i.household_id=b.household_id and i.bill_id=b.id and i.removed_at is null),'[]'),changed.value) as value) summary;

create function private.plan_card_bill(p_household uuid,p_payload jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare b private.card_bills;account private.accounts;source jsonb;entry jsonb;basis jsonb;field text;item public.card_bill_items_read;pointer uuid;
 additions jsonb:='[]';removals jsonb:='[]';retained jsonb:='[]';before_summary jsonb;after_summary jsonb;changed boolean:=false;warnings jsonb:='[]';closing date;due date;total text;
begin
 if jsonb_typeof(p_payload) is distinct from 'object' or not p_payload ?& array['id','accountId','importedBillId','closingDate','dueDate','totalCents','addItems','removeItemIds']
 or exists(select 1 from jsonb_object_keys(p_payload)k where k<>all(array['id','accountId','importedBillId','closingDate','dueDate','totalCents','addItems','removeItemIds']))
 or jsonb_typeof(p_payload->'addItems') is distinct from 'array' or jsonb_typeof(p_payload->'removeItemIds') is distinct from 'array' then raise exception 'Payload inválido' using errcode='22023';end if;
 if jsonb_array_length(p_payload->'addItems')>50 or jsonb_array_length(p_payload->'removeItemIds')>50 then raise exception 'Até cinquenta itens por alteração' using errcode='22023';end if;
 foreach field in array array['id','accountId','importedBillId','closingDate','dueDate','totalCents'] loop
 if jsonb_typeof(p_payload->field) not in('string','null') then raise exception 'Campo textual inválido' using errcode='22023';end if;end loop;
 total:=p_payload->>'totalCents';
 if total is not null and total!~'^(0|-?[1-9][0-9]{0,14})$' then raise exception 'Valor inválido' using errcode='22023';end if;
 foreach field in array array['closingDate','dueDate'] loop
 if p_payload->>field is not null and (p_payload->>field!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (p_payload->>field)::date not between '0001-01-01'::date and '9999-12-31'::date) then raise exception 'Data inválida' using errcode='22023';end if;end loop;
 closing:=(p_payload->>'closingDate')::date;due:=(p_payload->>'dueDate')::date;
 select * into account from private.accounts where household_id=p_household and id=(p_payload->>'accountId')::uuid;
 if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
 if account.type<>'CREDIT_CARD' then raise exception 'Conta não é cartão' using errcode='22023';end if;
 if p_payload->>'id' is not null then
 select * into b from private.card_bills where household_id=p_household and id=(p_payload->>'id')::uuid;
 if not found then raise exception 'Fatura indisponível' using errcode='42501';end if;
 if (b.account_id,b.imported_bill_id) is distinct from (account.id,(p_payload->>'importedBillId')::uuid) then raise exception 'Origem da fatura é imutável' using errcode='22023';end if;
 end if;
 if p_payload->>'importedBillId' is not null then
 select s.source_snapshot into source from public.card_bill_sources_read s where s.household_id=p_household and s.account_id=account.id and s.imported_bill_id=(p_payload->>'importedBillId')::uuid;
 if not found then raise exception 'Fonte indisponível' using errcode='42501';end if;
 if exists(select 1 from private.card_bills x where x.imported_bill_id=(p_payload->>'importedBillId')::uuid and x.id is distinct from b.id) then raise exception 'Fonte já conferida' using errcode='40001';end if;
 changed:=b.id is not null and source is distinct from b.source_snapshot;
 end if;
 if exists(select 1 from public.period_closures c where c.household_id=p_household and c.reopened_at is null and c.period in(date_trunc('month',b.closing_date)::date,date_trunc('month',b.due_date)::date,date_trunc('month',closing)::date,date_trunc('month',due)::date)) then raise exception 'Competência fechada' using errcode='P0002';end if;
 if exists(select 1 from jsonb_array_elements(p_payload->'removeItemIds')v where jsonb_typeof(v)<>'string') or (select count(*)<>count(distinct value) from jsonb_array_elements(p_payload->'removeItemIds')) then raise exception 'Remoções inválidas' using errcode='22023';end if;
 for item in select * from public.card_bill_items_read i where i.household_id=p_household and i.bill_id=b.id and i.removed_at is null order by i.id loop
 if item.transaction_id is not null and exists(select 1 from public.period_closures c where c.household_id=p_household and c.reopened_at is null and (c.period in(date_trunc('month',(item.current_basis->>'date')::date)::date,date_trunc('month',(item.approved_basis->>'date')::date)::date)
 or exists(select 1 from private.active_transaction_obligation_links l join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id where l.household_id=p_household and l.transaction_id=item.transaction_id and o.period=c.period))) then raise exception 'Competência de item fechada' using errcode='P0002';end if;
 if p_payload->'removeItemIds' ? item.id::text then removals:=removals||jsonb_build_array(jsonb_build_object('id',item.id,'kind',item.kind,'transactionId',item.transaction_id,'cents',item.cents,'approvedBasis',item.approved_basis,'currentBasis',item.current_basis,'needsReview',item.needs_review));
 else retained:=retained||jsonb_build_array(jsonb_build_object('id',item.id,'cents',item.cents,'needsReview',item.needs_review));end if;
 end loop;
 if jsonb_array_length(removals)<>jsonb_array_length(p_payload->'removeItemIds') then raise exception 'Item indisponível' using errcode='42501';end if;
 before_summary:=private.card_bill_summary(b.total_cents::text,retained||removals,changed);
 for entry in select value from jsonb_array_elements(p_payload->'addItems') loop
 if jsonb_typeof(entry) is distinct from 'object' then raise exception 'Item inválido' using errcode='22023';end if;
 if entry->>'kind'='TRANSACTION' then
 if not entry ?& array['kind','transactionId','transactionVersion'] or exists(select 1 from jsonb_object_keys(entry)k where k<>all(array['kind','transactionId','transactionVersion']))
 or jsonb_typeof(entry->'transactionId') is distinct from 'string' or jsonb_typeof(entry->'transactionVersion') is distinct from 'number' or entry->>'transactionVersion'!~'^[1-9][0-9]*$' then raise exception 'Ponteiro inválido' using errcode='22023';end if;
 pointer:=(entry->>'transactionId')::uuid;
 if private.effective_transaction_id(p_household,pointer)<>pointer then raise exception 'Edite a identidade canônica' using errcode='22023';end if;
 basis:=private.card_bill_transaction_basis(p_household,pointer);
 if basis is null or basis->>'accountId'<>account.id::text then raise exception 'Movimento indisponível' using errcode='42501';end if;
 if (basis->>'version')::integer<>(entry->>'transactionVersion')::integer then raise exception 'Movimento alterado' using errcode='40001';end if;
 if basis->>'direction'<>'OUT' or basis->>'economicType' not in('UNCLASSIFIED','EXPENSE','FEE') or basis->>'importUndoneAt' is not null then raise exception 'Movimento não é compra disponível' using errcode='22023';end if;
 if exists(select 1 from public.period_closures c where c.household_id=p_household and c.reopened_at is null and (c.period=date_trunc('month',(basis->>'date')::date)::date or exists(select 1 from private.active_transaction_obligation_links l join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id where l.household_id=p_household and l.transaction_id=pointer and o.period=c.period))) then raise exception 'Competência fechada' using errcode='P0002';end if;
 if exists(select 1 from private.card_bill_items i where i.household_id=p_household and i.transaction_id=pointer and i.removed_at is null and not p_payload->'removeItemIds' ? i.id::text)
 or exists(select 1 from jsonb_array_elements(additions)i where i->>'transactionId'=pointer::text) then raise exception 'Compra já agrupada' using errcode='40001';end if;
 additions:=additions||jsonb_build_array(jsonb_build_object('kind','TRANSACTION','transactionId',pointer,'description',basis->>'description','cents',basis->>'cents','originalCents',basis->>'originalCents','originalCurrency',basis->>'originalCurrency','importedChargeId',null,'approvedBasis',basis,'needsReview',(basis->>'needsReview')::boolean));
 elsif entry->>'kind'='ADJUSTMENT' then
 if not entry ?& array['kind','description','cents','importedChargeId'] or exists(select 1 from jsonb_object_keys(entry)k where k<>all(array['kind','description','cents','importedChargeId']))
 or jsonb_typeof(entry->'description') is distinct from 'string' or length(btrim(entry->>'description')) not between 1 and 200
 or jsonb_typeof(entry->'cents') not in('string','null') or jsonb_typeof(entry->'importedChargeId') not in('string','null') then raise exception 'Ajuste inválido' using errcode='22023';end if;
 if entry->>'importedChargeId' is not null then
 if length(entry->>'importedChargeId') not between 1 and 200 or (select count(*) from jsonb_array_elements(coalesce(nullif(source->'financeCharges','null'),'[]'))c where c->>'id'=entry->>'importedChargeId')<>1 then raise exception 'Encargo indisponível' using errcode='22023';end if;
 basis:=private.card_bill_charge_basis(p_household,(p_payload->>'importedBillId')::uuid,entry->>'importedChargeId');
 if entry->>'cents' is distinct from (case when basis->'charge'->>'currency'='BRL' then basis->'charge'->>'cents' end) then raise exception 'Valor do encargo é derivado da fonte' using errcode='22023';end if;
 if exists(select 1 from private.card_bill_items i where i.household_id=p_household and i.bill_id=b.id and i.imported_charge_id=entry->>'importedChargeId' and i.removed_at is null and not p_payload->'removeItemIds' ? i.id::text)
 or exists(select 1 from jsonb_array_elements(additions)i where i->>'importedChargeId'=entry->>'importedChargeId') then raise exception 'Encargo já agrupado' using errcode='40001';end if;
 else
 if coalesce(entry->>'cents','')!~'^-?[1-9][0-9]{0,14}$' then raise exception 'Ajuste manual exige BRL não zero' using errcode='22023';end if;
 basis:=jsonb_build_object('cents',entry->>'cents','currency','BRL');end if;
 additions:=additions||jsonb_build_array(jsonb_build_object('kind','ADJUSTMENT','transactionId',null,'description',btrim(entry->>'description'),'cents',entry->>'cents',
 'originalCents',case when entry->>'importedChargeId' is null then entry->>'cents' else basis->'charge'->>'cents' end,'originalCurrency',coalesce(basis->'charge'->>'currency','BRL'),
 'importedChargeId',entry->>'importedChargeId','approvedBasis',basis,'needsReview',false));
 else raise exception 'Tipo de item inválido' using errcode='22023';end if;
 end loop;
 after_summary:=private.card_bill_summary(total,retained||additions);
 if source is not null and ((closing::text,due::text,total) is distinct from (source->>'closingDate',source->>'dueDate',source->>'totalCents')) then warnings:=warnings||'"MANUAL_METADATA"'::jsonb;end if;
 if changed then warnings:=warnings||'"SOURCE_CHANGED"'::jsonb;end if;
 if after_summary->>'coverageState'<>'COMPLETE' then warnings:=warnings||'"INCOMPLETE_COVERAGE"'::jsonb;end if;
 return jsonb_build_object('id',b.id,'accountId',account.id,'accountVersion',account.version,'importedBillId',(p_payload->>'importedBillId')::uuid,'closingDate',closing,'dueDate',due,'totalCents',total,
 'sourceSnapshot',source,'additions',additions,'removals',removals,'summaryBefore',before_summary,'summaryAfter',after_summary,'warnings',warnings);
end;$$;

create function public.preview_card_bill(p_payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
 actor:=private.duplicate_actor();
 return jsonb_build_object('ok',true,'data',private.plan_card_bill(actor.household_id,p_payload),'version',1,'correlationId',gen_random_uuid());
exception when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Fatura indisponível para esta sessão.');
 when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
 when serialization_failure then return private.sync_error('VERSION_CONFLICT','A fatura ou sua origem mudou; revise novamente.');
 when no_data_found then return private.sync_error('PERIOD_CLOSED','Reabra as competências afetadas.');
 when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da fatura.');
end;$$;
create function public.save_card_bill(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;fingerprint text;approved jsonb;b private.card_bills;entry jsonb;result jsonb;correlation uuid:=gen_random_uuid();
begin
 actor:=private.duplicate_actor();
 if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then raise exception 'Comando inválido' using errcode='22023';end if;
 perform 1 from public.households where id=actor.household_id for update;
 if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada' using errcode='42501';end if;
 fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
 select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='save_card_bill' and key=p_key;
 if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada' using errcode='P0004';end if;
 approved:=private.plan_card_bill(actor.household_id,p_payload);
 if approved is distinct from p_preview then raise exception 'Prévia alterada' using errcode='40001';end if;
 if approved->>'id' is null then
 if p_version<>0 then raise exception 'Versão inicial inválida' using errcode='40001';end if;
 insert into private.card_bills(household_id,account_id,imported_bill_id,closing_date,due_date,total_cents,source_snapshot,confirmed_by)
 values(actor.household_id,(approved->>'accountId')::uuid,(approved->>'importedBillId')::uuid,(approved->>'closingDate')::date,(approved->>'dueDate')::date,(approved->>'totalCents')::bigint,nullif(approved->'sourceSnapshot','null'),actor.id) returning * into b;
 else
 select * into b from private.card_bills where household_id=actor.household_id and id=(approved->>'id')::uuid;
 if b.version<>p_version then raise exception 'Versão alterada' using errcode='40001';end if;
 update private.card_bills set closing_date=(approved->>'closingDate')::date,due_date=(approved->>'dueDate')::date,total_cents=(approved->>'totalCents')::bigint,
 source_snapshot=nullif(approved->'sourceSnapshot','null'),version=version+1,confirmed_by=actor.id,updated_at=clock_timestamp() where id=b.id returning * into b;
 end if;
 update private.card_bill_items set removed_by=actor.id,removed_at=clock_timestamp() where household_id=actor.household_id and bill_id=b.id and removed_at is null and p_payload->'removeItemIds' ? id::text;
 for entry in select value from jsonb_array_elements(approved->'additions') loop
 insert into private.card_bill_items(household_id,bill_id,kind,transaction_id,description,cents,original_cents,original_currency,imported_charge_id,approved_basis,created_by)
 values(actor.household_id,b.id,entry->>'kind',(entry->>'transactionId')::uuid,entry->>'description',(entry->>'cents')::bigint,(entry->>'originalCents')::bigint,entry->>'originalCurrency',entry->>'importedChargeId',entry->'approvedBasis',actor.id);
 end loop;
 insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
 values(actor.household_id,actor.id,'card_bill.save',b.id,jsonb_build_object('before',approved->'summaryBefore','after',approved),btrim(p_reason),correlation);
 result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',b.id),'version',b.version,'correlationId',correlation);
 insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'save_card_bill',p_key,fingerprint,result);
 return result;
exception when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Fatura indisponível para esta sessão.');
 when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
 when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A fatura ou sua origem mudou; revise novamente.');
 when no_data_found then return private.sync_error('PERIOD_CLOSED','Reabra as competências afetadas.');
 when assert_failure then return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já representa outra confirmação.');
 when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da fatura.');
end;$$;

create function private.guard_card_bill_history() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then raise exception 'Histórico da fatura é preservado' using errcode='23514';end if;
 if tg_table_name='card_bills' then
 if tg_op='UPDATE' and (new.household_id,new.account_id,new.imported_bill_id,new.created_at) is distinct from (old.household_id,old.account_id,old.imported_bill_id,old.created_at) then raise exception 'Origem da fatura imutável' using errcode='23514';end if;
 if not exists(select 1 from private.accounts a where a.household_id=new.household_id and a.id=new.account_id and a.type='CREDIT_CARD') then raise exception 'Fatura exige cartão' using errcode='23514';end if;
 if new.imported_bill_id is not null and not exists(select 1 from private.imported_bills i join private.external_account_refs a on a.household_id=i.household_id and a.id=i.account_ref_id where i.household_id=new.household_id and i.id=new.imported_bill_id and a.account_id=new.account_id) then raise exception 'Fonte pertence a outro cartão' using errcode='23514';end if;
 else
 if tg_op='UPDATE' and ((to_jsonb(new)-array['removed_at','removed_by']) is distinct from (to_jsonb(old)-array['removed_at','removed_by']) or old.removed_at is not null or new.removed_at is null) then raise exception 'Item imutável; remova o vínculo antes de corrigir' using errcode='23514';end if;
 if tg_op='INSERT' and new.transaction_id is not null and not exists(select 1 from private.bank_transactions t join private.card_bills b on b.household_id=t.household_id and b.account_id=t.account_id where b.id=new.bill_id and t.household_id=new.household_id and t.id=new.transaction_id and t.import_undone_at is null and private.effective_transaction_id(t.household_id,t.id)=t.id) then raise exception 'Origem indisponível para agrupamento' using errcode='23514';end if;
 end if;
 return new;
end;$$;
create trigger card_bill_history before insert or update or delete on private.card_bills for each row execute function private.guard_card_bill_history();
create trigger card_bill_item_history before insert or update or delete on private.card_bill_items for each row execute function private.guard_card_bill_history();
create function private.guard_card_bill_origin() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.import_undone_at is not null and exists(select 1 from private.card_bill_items i where i.household_id=new.household_id and i.transaction_id=new.id and i.removed_at is null) then raise exception 'Remova primeiro o vínculo com a fatura' using errcode='23514';end if;
 return new;
end;$$;
create trigger card_bill_origin before update of import_undone_at on private.bank_transactions for each row execute function private.guard_card_bill_origin();

revoke all on public.card_bills_read,public.card_bill_items_read,public.card_bill_sources_read,public.card_bill_transaction_candidates_read from public,anon,authenticated,service_role;
grant select on public.card_bills_read,public.card_bill_items_read,public.card_bill_sources_read,public.card_bill_transaction_candidates_read to authenticated;
revoke all on function private.card_bill_source(jsonb),private.card_bill_provenance(uuid,uuid),private.card_bill_transaction_basis(uuid,uuid),private.card_bill_charge_basis(uuid,uuid,text),private.card_bill_summary(text,jsonb,boolean),private.plan_card_bill(uuid,jsonb),private.guard_card_bill_history(),private.guard_card_bill_origin() from public,anon,authenticated,service_role;
grant execute on function private.card_bill_source(jsonb),private.card_bill_provenance(uuid,uuid),private.card_bill_transaction_basis(uuid,uuid),private.card_bill_charge_basis(uuid,uuid,text),private.card_bill_summary(text,jsonb,boolean) to authenticated;
revoke all on function public.preview_card_bill(jsonb),public.save_card_bill(jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.preview_card_bill(jsonb),public.save_card_bill(jsonb,jsonb,integer,uuid,text) to authenticated;
create or replace function private.duplicate_block(p_household uuid,p_canonical uuid,p_shadow uuid,p_reversal boolean default false) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare a private.bank_transactions;b private.bank_transactions;graph_a jsonb;graph_b jsonb;
begin
 if exists(select 1 from private.card_bill_items i where i.household_id=p_household and i.removed_at is null and i.transaction_id in(
 select id from private.identity_group(p_household,p_canonical) union select id from private.identity_group(p_household,p_shadow))) then
 return jsonb_build_object('code','VALIDATION_ERROR','reason','Remova primeiro o vínculo com a fatura antes de alterar a identidade.');end if;
 select * into a from private.bank_transactions where household_id=p_household and id=p_canonical;
 select * into b from private.bank_transactions where household_id=p_household and id=p_shadow;
 if exists(select 1 from public.period_closures c where c.household_id=p_household and c.reopened_at is null and (c.period in(a.period,b.period)
 or exists(select 1 from private.transaction_obligation_links l join private.obligations o on o.household_id=l.household_id and o.id=l.obligation_id where l.household_id=p_household and l.transaction_id in(a.id,b.id) and o.period=c.period))) then
  return jsonb_build_object('code','PERIOD_CLOSED','reason','Reabra as competências de caixa e consumo afetadas.');end if;
 if not p_reversal and ((a.account_id,a.direction,a.cents,a.currency) is distinct from (b.account_id,b.direction,b.cents,b.currency)
 or a.cents is null or a.cents<=0 or a.import_undone_at is not null or b.import_undone_at is not null or private.identity_source_pending(p_household,a.id) or private.identity_source_pending(p_household,b.id)) then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Conta, direção e valor BRL devem coincidir; resolva as pendências da origem.');end if;
 if not p_reversal and b.source='MANUAL' and (b.review_state='CONFIRMED' or b.economic_type<>'UNCLASSIFIED' or b.category_id is not null or b.operational_member_id is not null)
 and ((b.economic_type,b.category_id,b.operational_member_id) is distinct from (a.economic_type,a.category_id,a.operational_member_id)
 or (b.review_state='CONFIRMED' and a.review_state<>'CONFIRMED')) then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Preserve a classificação manual: escolha o manual como canônico ou confirme antes a mesma classificação, categoria e responsável operacional, inclusive campos vazios.');end if;
 graph_a:=private.physical_obligation_graph(p_household,a.id);graph_b:=private.physical_obligation_graph(p_household,b.id);
 if (graph_b<>'[]' and graph_b is distinct from graph_a)
 or exists(select 1 from private.payments p where p.household_id=p_household and p.transaction_id=b.id and p.status<>'REVERSED')
 or private.active_transfer_id(p_household,b.id) is not null then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Escolha o detentor do único grafo financeiro como canônico; grafos diferentes exigem correção prévia.');end if;
 if p_reversal and exists(select 1 from private.payments p where p.household_id=p_household and p.transaction_id=a.id and p.status='CONFIRMED') then
  return jsonb_build_object('code','VALIDATION_ERROR','reason','Pagamento confirmado impede separar esta identidade.');end if;
 return null;
end;$$;


create or replace function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare b private.import_batches;ids uuid[];versions integer[];blocked jsonb;
begin
  select * into b from private.import_batches where id=p_batch and household_id=p_household;
  if not found then raise exception 'Lote indisponível' using errcode='42501';end if;
  select coalesce(array_agg(t.id order by t.id),'{}'),coalesce(array_agg(t.version order by t.id),'{}') into ids,versions from private.bank_transactions t
    where t.household_id=p_household and t.import_batch_id=b.id and t.import_undone_at is null;
  if exists(select 1 from private.bank_transactions t join public.period_closures c on c.household_id=t.household_id and c.period=t.period and c.reopened_at is null where t.household_id=p_household and t.id=any(ids)) then
    blocked:=jsonb_build_object('code','PERIOD_CLOSED','reason','Reabra a competência antes de desfazer a importação.');
  elsif exists(select 1 from private.card_bill_items i where i.household_id=p_household and i.transaction_id=any(ids) and i.removed_at is null)
    or exists(select 1 from private.transaction_duplicate_merges m where m.household_id=p_household and m.state='ACTIVE' and (m.canonical_id=any(ids) or m.shadow_id=any(ids)))
    or exists(select 1 from private.transfer_links l where l.household_id=p_household and l.state<>'REVERSED' and (l.outgoing_transaction_id=any(ids) or l.incoming_transaction_id=any(ids)))
    or exists(select 1 from private.active_transaction_obligation_links where household_id=p_household and transaction_id=any(ids))
    or exists(select 1 from private.payments where household_id=p_household and transaction_id=any(ids) and status<>'REVERSED')
    or exists(select 1 from private.import_rows r join private.import_batches other on other.household_id=r.household_id and other.id=r.batch_id where r.household_id=p_household and r.transaction_id=any(ids) and other.id<>b.id and other.state<>'UNDONE') then
    blocked:=jsonb_build_object('code','VALIDATION_ERROR','reason','Desfaça primeiro os vínculos, pagamentos e outros lotes que usam esta origem.');end if;
  return jsonb_build_object('approval',jsonb_build_object('batchId',b.id,'version',b.version,'transactionIds',to_jsonb(ids),'transactionVersions',to_jsonb(versions)),'rows',cardinality(ids),'blocked',blocked);
end;
$$;

-- Ausências permanecem pendentes; identidade, autorização e replay do core020 são preservados.
create or replace function private.import_connection_batch_data_core(p_actor public.household_members,p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare actor public.household_members;connection private.bank_connections;alias private.external_account_refs;account private.accounts;
  previous private.external_transaction_refs;movement private.bank_transactions;saved private.operation_keys;
  snapshot jsonb;entry jsonb;result jsonb;fingerprint text;correlation uuid:=gen_random_uuid();created uuid;
  inserted integer:=0;unchanged integer:=0;review integer:=0;bills integer:=0;financial_change boolean;matched uuid[];watermark timestamptz;new_ref uuid;
begin
  actor:=p_actor;
  if p_key is null or p_version is null or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    or jsonb_typeof(p_payload->'isSandbox') is distinct from 'boolean'
    or jsonb_typeof(p_payload->'account') is distinct from 'object'
    or jsonb_typeof(p_payload->'transactions') is distinct from 'array' or jsonb_typeof(p_payload->'bills') is distinct from 'array' then
    raise exception 'Lote inválido' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'transactions')+jsonb_array_length(p_payload->'bills')>500 then raise exception 'Lote excede limite' using errcode='22023';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='import_connection_batch' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);end if;
  select * into connection from private.bank_connections where id=(p_payload->>'connectionId')::uuid and household_id=actor.household_id and owner_id=actor.id and status='ACTIVE';
  if not found then raise exception 'Conexão indisponível' using errcode='42501';end if;
  if connection.version<>p_version then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A configuração mudou. Recarregue antes de buscar.','correlationId',correlation);end if;
  if connection.mode is distinct from p_payload->>'mode' or connection.item_id is distinct from p_payload->>'itemId'
    or connection.connector_id is distinct from (p_payload->>'connectorId')::integer
    or connection.is_sandbox is distinct from (p_payload->>'isSandbox')::boolean then raise exception 'Prova externa divergente' using errcode='22023';end if;
  if connection.mode='personal' and exists(select 1 from private.bank_connections c where c.household_id=actor.household_id and c.owner_id<>actor.id and c.mode='personal')
    and (select pluggy_family_status from public.households where id=actor.household_id)<>'APPROVED' then raise exception 'Uso familiar não confirmado' using errcode='42501';end if;
  if connection.consent_expires_at<=now() then return jsonb_build_object('ok',false,'code','CONSENT_EXPIRED','message','Autorização vencida. Histórico preservado.','correlationId',correlation);end if;
  select * into alias from private.external_account_refs where id=(p_payload->>'aliasId')::uuid and household_id=actor.household_id and connection_id=connection.id and valid_until is null;
  if not found then raise exception 'Correspondência indisponível' using errcode='42501';end if;
  if alias.version is distinct from (p_payload->>'aliasVersion')::integer then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A correspondência mudou. Recarregue antes de buscar.','correlationId',correlation);end if;
  select * into account from private.accounts where household_id=actor.household_id and id=alias.account_id and (ownership='JOINT' or owner_id=actor.id);
  if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
  snapshot:=p_payload->'account';
  if snapshot->>'externalId' is distinct from alias.external_account_id or snapshot->>'itemId' is distinct from connection.item_id
    or snapshot->>'type' is distinct from account.type or snapshot->>'currency' is distinct from account.currency
    or jsonb_typeof(snapshot->'balanceCents') is null or jsonb_typeof(snapshot->'balanceDate') is null
    or (snapshot->>'balanceCents' is null) is distinct from (snapshot->>'balanceDate' is null)
    or (snapshot->>'balanceCents' is not null and (coalesce(snapshot->>'balanceCents','')!~'^(0|-?[1-9][0-9]{0,14})$' or account.type<>'BANK')) then
    raise exception 'Saldo ou conta incompatíveis' using errcode='22023';end if;
  select max(a.provider_updated_at) into watermark from private.external_account_refs a
    join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id
    where a.household_id=actor.household_id and a.account_id=account.id and c.mode=connection.mode;
  if alias.provider_updated_at is null or (snapshot->>'providerUpdatedAt')::timestamptz>=alias.provider_updated_at then
    update private.external_account_refs set provider_snapshot=snapshot,provider_updated_at=(snapshot->>'providerUpdatedAt')::timestamptz,updated_at=now() where id=alias.id;
    if snapshot->>'balanceCents' is not null and (watermark is null or (snapshot->>'providerUpdatedAt')::timestamptz>=watermark) then
      update private.accounts set balance_cents=(snapshot->>'balanceCents')::bigint,balance_date=(snapshot->>'balanceDate')::date,updated_at=now() where id=account.id;end if;
  end if;
  for entry in select value from jsonb_array_elements(p_payload->'transactions') loop
    if jsonb_typeof(entry) is distinct from 'object' or length(coalesce(entry->>'externalId','')) not between 1 and 200
      or entry->>'externalAccountId' is distinct from alias.external_account_id or entry->>'accountType' is distinct from account.type
      or coalesce(entry->>'economicType','')<>'UNCLASSIFIED' or coalesce(entry->>'direction','') not in('IN','OUT') or coalesce(entry->>'status','') not in('PENDING','POSTED')
      or coalesce(entry->>'dateSemantic','') not in('CIVIL','INSTANT') or coalesce(entry->>'civilDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or length(coalesce(entry->>'description','')) not between 1 and 1000 or length(coalesce(entry->>'sourceDateRaw','')) not between 1 and 100
      or jsonb_typeof(entry->'cents') is null or jsonb_typeof(entry->'cents') not in('string','null')
      or (entry->>'cents' is not null and entry->>'cents'!~'^(0|[1-9][0-9]{0,14})$')
      or jsonb_typeof(entry->'originalCents') is distinct from 'string' or coalesce(entry->>'originalCents','')!~'^(0|-?[1-9][0-9]{0,14})$'
      or coalesce(entry->>'originalCurrency','')!~'^[A-Z]{3}$' then raise exception 'Movimento inválido' using errcode='22023';end if;
    if (entry->>'cents' is null and entry->>'originalCurrency'='BRL') or
      (entry->>'dateSemantic'='CIVIL' and (entry->>'sourceDateRaw' is distinct from entry->>'civilDate' or entry->>'instant' is not null)) or
      (entry->>'dateSemantic'='INSTANT' and ((entry->>'instant')::timestamptz is distinct from (entry->>'sourceDateRaw')::timestamptz or
        ((entry->>'instant')::timestamptz at time zone 'America/Fortaleza')::date is distinct from (entry->>'civilDate')::date)) then
      raise exception 'Data ou moeda incoerentes' using errcode='22023';end if;
    select * into previous from private.external_transaction_refs where account_ref_id=alias.id and external_id=entry->>'externalId';
    if previous.id is null and entry->>'providerId' is not null then
      select array_agg(distinct private.effective_transaction_id(r.household_id,r.transaction_id)) into matched from private.transaction_identity_aliases i
        join private.external_transaction_refs r on r.id=i.ref_id and r.household_id=i.household_id
        join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
        join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id
        where r.household_id=actor.household_id and a.account_id=account.id and c.slot=connection.slot and c.mode=connection.mode
          and c.owner_id=actor.id and i.kind='PROVIDER_ID' and i.value=entry->>'providerId';
      if cardinality(matched)=1 then
        insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,provider_code,data,provider_updated_at)
          values(actor.household_id,alias.id,entry->>'externalId',(select r.transaction_id from private.transaction_identity_aliases i join private.external_transaction_refs r on r.household_id=i.household_id and r.id=i.ref_id join private.external_account_refs a on a.household_id=r.household_id and a.id=r.account_ref_id join private.bank_connections c on c.household_id=a.household_id and c.id=a.connection_id join private.bank_transactions t on t.household_id=r.household_id and t.id=r.transaction_id where r.household_id=actor.household_id and a.account_id=account.id and c.slot=connection.slot and c.mode=connection.mode and c.owner_id=actor.id and i.kind='PROVIDER_ID' and i.value=entry->>'providerId' and t.source='PLUGGY' and private.effective_transaction_id(r.household_id,r.transaction_id)=matched[1] order by (r.account_ref_id=alias.id) desc,r.id limit 1),entry->>'providerId',entry->>'providerCode',entry,(entry->>'providerUpdatedAt')::timestamptz)
          returning * into previous;
      end if;
    end if;
    if previous.id is not null then
      select * into movement from private.bank_transactions where id=previous.transaction_id and household_id=actor.household_id;
      created:=movement.id;
      perform private.remember_transaction_identifiers(previous.id,entry->>'providerId',entry->>'providerCode');
      select max(r.provider_updated_at) into watermark from private.external_transaction_refs r where r.household_id=actor.household_id and r.transaction_id=previous.transaction_id;
      if watermark is not null and (entry->>'providerUpdatedAt' is null or (entry->>'providerUpdatedAt')::timestamptz<watermark) then unchanged:=unchanged+1;continue;end if;
      financial_change:=(movement.cents,movement.direction,movement.civil_date,movement.original_cents::text,movement.original_currency) is distinct from
        ((entry->>'cents')::bigint,entry->>'direction',(entry->>'civilDate')::date,entry->>'originalCents',entry->>'originalCurrency') or (movement.status='POSTED' and entry->>'status'='PENDING');
      if financial_change then
        if previous.pending_revision is distinct from entry then update private.bank_transactions set version=version+1,updated_at=now() where id=movement.id;end if;
        update private.external_transaction_refs set pending_revision=entry,data=entry,provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;review:=review+1;
      else
        update private.bank_transactions set original_description=entry->>'description',status=entry->>'status',source_date_raw=entry->>'sourceDateRaw',date_semantic=entry->>'dateSemantic',source_instant=(entry->>'instant')::timestamptz,version=version+1,updated_at=now() where id=movement.id
          and (original_description,status,source_date_raw,date_semantic,source_instant) is distinct from (entry->>'description',entry->>'status',entry->>'sourceDateRaw',entry->>'dateSemantic',(entry->>'instant')::timestamptz);
        update private.external_transaction_refs set data=entry,provider_id=entry->>'providerId',provider_code=entry->>'providerCode',
          provider_updated_at=(entry->>'providerUpdatedAt')::timestamptz,last_seen_at=now() where id=previous.id;unchanged:=unchanged+1;
      end if;
    else
      insert into private.bank_transactions(household_id,account_id,source,source_date_raw,date_semantic,civil_date,original_description,cents,direction,economic_type,status,reported_by,original_cents,original_currency,source_instant)
        values(actor.household_id,account.id,'PLUGGY',entry->>'sourceDateRaw',entry->>'dateSemantic',(entry->>'civilDate')::date,entry->>'description',(entry->>'cents')::bigint,
          entry->>'direction','UNCLASSIFIED',entry->>'status',actor.id,(entry->>'originalCents')::bigint,entry->>'originalCurrency',(entry->>'instant')::timestamptz) returning id into created;
      insert into private.external_transaction_refs(household_id,account_ref_id,external_id,transaction_id,provider_id,provider_code,data,provider_updated_at)
        values(actor.household_id,alias.id,entry->>'externalId',created,entry->>'providerId',entry->>'providerCode',entry,(entry->>'providerUpdatedAt')::timestamptz) returning id into new_ref;
      perform private.remember_transaction_identifiers(new_ref,entry->>'providerId',entry->>'providerCode');inserted:=inserted+1;
    end if;
    insert into private.duplicate_candidates(household_id,account_id,first_transaction_id,second_transaction_id,match_kind,matched_value)
      select actor.household_id,account.id,least(current.id,peer.id),greatest(current.id,peer.id),coalesce(shared.kind,'ATTRIBUTES'),shared.value
      from private.bank_transactions current join private.bank_transactions peer on peer.household_id=current.household_id and peer.account_id=current.account_id and peer.id<>current.id
      left join lateral(
        select a.kind,a.value from private.external_transaction_refs ar join private.transaction_identity_aliases a on a.ref_id=ar.id and a.household_id=ar.household_id
          join private.transaction_identity_aliases b on b.household_id=a.household_id and b.kind=a.kind and b.value=a.value
          join private.external_transaction_refs br on br.id=b.ref_id and br.household_id=b.household_id
          where ar.household_id=current.household_id and ar.transaction_id=current.id and br.transaction_id=peer.id
          order by case a.kind when 'PROVIDER_ID' then 0 else 1 end,a.value limit 1
      ) shared on true
      where current.id=created and current.household_id=actor.household_id
        and (peer.source<>'PLUGGY' or exists(select 1 from private.external_transaction_refs r join private.external_account_refs a on a.id=r.account_ref_id and a.household_id=r.household_id
          join private.bank_connections c on c.id=a.connection_id and c.household_id=a.household_id where r.household_id=actor.household_id and r.transaction_id=peer.id and c.mode=connection.mode))
        and (shared.kind is not null or (current.civil_date=peer.civil_date and current.direction=peer.direction and lower(btrim(current.original_description))=lower(btrim(peer.original_description))
          and ((current.cents is not null and peer.cents=current.cents) or (current.cents is null and peer.cents is null and current.original_currency=peer.original_currency and abs(current.original_cents)=abs(peer.original_cents)))))
      on conflict(household_id,first_transaction_id,second_transaction_id) do nothing;
  end loop;
  for entry in select value from jsonb_array_elements(p_payload->'bills') loop
    if account.type<>'CREDIT_CARD' or jsonb_typeof(entry) is distinct from 'object'
      or jsonb_typeof(entry->'externalId') is distinct from 'string' or length(coalesce(entry->>'externalId','')) not between 1 and 200
      or jsonb_typeof(entry->'currency') is distinct from 'string' or coalesce(entry->>'currency','')!~'^[A-Z]{3}$'
      or exists(select 1 from unnest(array['dueDate','closingDate']) field where entry ? field and (
        jsonb_typeof(entry->field) not in('null','string') or (entry->>field is not null and (entry->>field!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (entry->>field)::date not between '0001-01-01'::date and '9999-12-31'::date))))
      or exists(select 1 from unnest(array['totalCents','originalTotalCents']) field where entry ? field and (
        jsonb_typeof(entry->field) not in('null','string') or (entry->>field is not null and entry->>field!~'^(0|-?[1-9][0-9]{0,14})$')))
      or (entry->>'currency'='BRL' and entry->>'totalCents' is distinct from entry->>'originalTotalCents')
      or (entry->>'currency'<>'BRL' and entry->>'totalCents' is not null) then raise exception 'Fatura inválida' using errcode='22023';end if;
    entry:=entry||jsonb_build_object('dueDate',entry->>'dueDate','closingDate',entry->>'closingDate','totalCents',entry->>'totalCents','originalTotalCents',entry->>'originalTotalCents');
    insert into private.imported_bills(household_id,account_ref_id,external_id,data) values(actor.household_id,alias.id,entry->>'externalId',entry)
      on conflict(account_ref_id,external_id) do update set data=excluded.data,last_seen_at=now();bills:=bills+1;
  end loop;
  update private.bank_connections set last_attempt_at=now(),updated_at=now() where id=connection.id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'connection.import',connection.id,jsonb_build_object('after',jsonb_build_object('inserted',inserted,'unchanged',unchanged,'review',review,'bills',bills)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('inserted',inserted,'unchanged',unchanged,'review',review,'bills',bills),'version',connection.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'import_connection_batch',p_key,fingerprint,result);
  return result;
exception when invalid_authorization_specification then return jsonb_build_object('ok',false,'code','MFA_REQUIRED','message','Confirme a segurança da sessão.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Importação indisponível para este titular.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Lote recusado. Histórico preservado.','correlationId',correlation);
end;
$$;
