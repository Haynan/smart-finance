create table private.accounts (
  id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id), name text not null check(length(btrim(name)) between 3 and 100),
  type text not null check(type in ('BANK','CASH','CREDIT_CARD')), ownership text not null check(ownership in ('INDIVIDUAL','JOINT')), owner_id uuid,
  currency text not null default 'BRL' check(currency='BRL'), balance_cents bigint check(abs(balance_cents)<=999999999999999), balance_date date,
  version integer not null default 1 check(version>0), created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  check((ownership='JOINT')=(owner_id is null)),check((balance_cents is null)=(balance_date is null)),
  unique(household_id,id),foreign key(household_id,owner_id) references public.household_members(household_id,id)
);
create unique index account_name on private.accounts(household_id,lower(btrim(name)));
create table private.categories (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),name text not null check(length(btrim(name)) between 1 and 100),
  kind text not null check(kind in ('INCOME','CONSUMPTION','FINANCING','UNDECOMPOSED')),archived boolean not null default false,
  version integer not null default 1 check(version>0),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(household_id,id)
);
create unique index category_name on private.categories(household_id,lower(btrim(name)));
create table private.bank_transactions (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),account_id uuid not null,
  source text not null default 'MANUAL' check(source='MANUAL'),source_date_raw text not null,date_semantic text not null default 'CIVIL' check(date_semantic='CIVIL'),
  civil_date date not null check(civil_date between '0001-01-01'::date and '9999-12-31'::date),
  period date generated always as (make_date(extract(year from civil_date)::integer,extract(month from civil_date)::integer,1)) stored,
  original_description text not null check(length(btrim(original_description)) between 3 and 200),cents bigint not null check(cents between 1 and 999999999999999),
  direction text not null check(direction in ('IN','OUT')),currency text not null default 'BRL' check(currency='BRL'),
  economic_type text not null check(economic_type in ('UNCLASSIFIED','INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE')),
  status text not null default 'PENDING' check(status in ('PENDING','POSTED')),category_id uuid,payer_id uuid,operational_member_id uuid,reported_by uuid not null,
  confirmed_by uuid,confirmed_at timestamptz,version integer not null default 1 check(version>0),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  check((status='PENDING' and confirmed_by is null and confirmed_at is null) or (status='POSTED' and confirmed_by is not null and confirmed_at is not null)),
  unique(household_id,id),foreign key(household_id,account_id) references private.accounts(household_id,id),
  foreign key(household_id,category_id) references private.categories(household_id,id),foreign key(household_id,payer_id) references public.household_members(household_id,id),
  foreign key(household_id,operational_member_id) references public.household_members(household_id,id),foreign key(household_id,reported_by) references public.household_members(household_id,id),
  foreign key(household_id,confirmed_by) references public.household_members(household_id,id)
);
create index transactions_period on private.bank_transactions(household_id,period,civil_date,id);
create index transactions_account on private.bank_transactions(household_id,account_id,civil_date);
create table private.transaction_obligation_links (
  household_id uuid not null references public.households(id),transaction_id uuid not null,obligation_id uuid not null,cents bigint not null check(cents between 1 and 999999999999999),
  created_at timestamptz not null default now(),primary key(transaction_id,obligation_id),
  foreign key(household_id,transaction_id) references private.bank_transactions(household_id,id),foreign key(household_id,obligation_id) references private.obligations(household_id,id)
);
create index transaction_link_obligation on private.transaction_obligation_links(household_id,obligation_id);
alter table private.accounts enable row level security;
alter table private.categories enable row level security;
alter table private.bank_transactions enable row level security;
alter table private.transaction_obligation_links enable row level security;
revoke all on private.accounts,private.categories,private.bank_transactions,private.transaction_obligation_links from public,anon,authenticated;
grant select on private.accounts,private.categories,private.bank_transactions,private.transaction_obligation_links to authenticated;
create policy account_read on private.accounts for select to authenticated using(private.financial_member(household_id));
create policy category_read on private.categories for select to authenticated using(private.financial_member(household_id));
create policy transaction_read on private.bank_transactions for select to authenticated using(private.financial_member(household_id));
create policy transaction_link_read on private.transaction_obligation_links for select to authenticated using(private.financial_member(household_id));
create view public.accounts_read with(security_invoker=true) as select id,household_id,name,type,ownership,owner_id,currency,balance_cents::text as balance_cents,balance_date,version,created_at,updated_at from private.accounts;
create view public.categories_read with(security_invoker=true) as select * from private.categories;
create view public.transactions_read with(security_invoker=true) as select id,household_id,account_id,source,source_date_raw,date_semantic,civil_date,period,original_description as description,
  cents::text as cents,direction,currency,economic_type,status,category_id,payer_id,operational_member_id,reported_by,confirmed_by,confirmed_at,version,created_at,updated_at from private.bank_transactions;
create view public.transaction_obligation_links_read with(security_invoker=true) as select household_id,transaction_id,obligation_id,cents::text as cents,created_at from private.transaction_obligation_links;
revoke all on public.accounts_read,public.categories_read,public.transactions_read,public.transaction_obligation_links_read from public,anon,authenticated;
grant select on public.accounts_read,public.categories_read,public.transactions_read,public.transaction_obligation_links_read to authenticated;

create function public.create_manual_account(p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb; created uuid:=gen_random_uuid(); owner uuid;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is distinct from 0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='create_manual_account' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'name') is distinct from 'string'
    or length(btrim(p_payload->>'name')) not between 3 and 100 or coalesce(p_payload->>'type','') not in ('BANK','CASH','CREDIT_CARD')
    or coalesce(p_payload->>'ownership','') not in ('INDIVIDUAL','JOINT') or jsonb_typeof(p_payload->'ownerId') is null
    or jsonb_typeof(p_payload->'ownerId') not in ('string','null') then raise exception 'Conta inválida' using errcode='22023'; end if;
  owner:=(p_payload->>'ownerId')::uuid;
  if (p_payload->>'ownership'='JOINT') is distinct from (owner is null) then raise exception 'Titularidade inválida' using errcode='22023'; end if;
  if owner is not null and not exists(select 1 from public.household_members where household_id=actor.household_id and id=owner and active) then
    return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Titular indisponível nesta família.','correlationId',correlation); end if;
  insert into private.accounts(id,household_id,name,type,ownership,owner_id) values(created,actor.household_id,btrim(p_payload->>'name'),p_payload->>'type',p_payload->>'ownership',owner);
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'account.create',created,jsonb_build_object('before',null,'after',jsonb_build_object('name',btrim(p_payload->>'name'),'type',p_payload->>'type','ownership',p_payload->>'ownership','ownerId',owner)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'create_manual_account',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise nome, tipo e titularidade da conta.','correlationId',correlation);
  when unique_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Já existe uma conta com esse nome.','correlationId',correlation);
end;
$$;
revoke all on function public.create_manual_account(jsonb,integer,uuid,text) from public,anon;
grant execute on function public.create_manual_account(jsonb,integer,uuid,text) to authenticated;

create function public.create_category(p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb; created uuid:=gen_random_uuid();
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is distinct from 0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='create_category' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'name') is distinct from 'string'
    or length(btrim(p_payload->>'name')) not between 1 and 100 or coalesce(p_payload->>'kind','') not in ('INCOME','CONSUMPTION','FINANCING','UNDECOMPOSED') then raise exception 'Categoria inválida' using errcode='22023'; end if;
  insert into private.categories(id,household_id,name,kind) values(created,actor.household_id,btrim(p_payload->>'name'),p_payload->>'kind');
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'category.create',created,jsonb_build_object('before',null,'after',jsonb_build_object('name',btrim(p_payload->>'name'),'kind',p_payload->>'kind','archived',false)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'create_category',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise nome e tipo da categoria.','correlationId',correlation);
  when unique_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Já existe uma categoria com esse nome.','correlationId',correlation);
end;
$$;
revoke all on function public.create_category(jsonb,integer,uuid,text) from public,anon;
grant execute on function public.create_category(jsonb,integer,uuid,text) to authenticated;

create function public.set_category_archived(p_id uuid,p_archived boolean,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members; category private.categories; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_id is null or p_key is null or p_archived is null or p_version is null or p_version<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_archived,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='set_category_archived' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  else
    select * into category from private.categories where household_id=actor.household_id and id=p_id;
    if not found then failure:='FORBIDDEN'; elsif category.version<>p_version then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Atualize os dados antes de alterar a categoria.','correlationId',correlation); end if;
  update private.categories set archived=p_archived,version=version+1,updated_at=now() where household_id=actor.household_id and id=p_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'category.archive',p_id,jsonb_build_object('before',jsonb_build_object('name',category.name,'archived',category.archived),'after',jsonb_build_object('name',category.name,'archived',p_archived)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',p_id),'version',category.version+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'set_category_archived',p_key,fingerprint,result);
  return result;
end;
$$;
revoke all on function public.set_category_archived(uuid,boolean,integer,uuid,text) from public,anon;
grant execute on function public.set_category_archived(uuid,boolean,integer,uuid,text) to authenticated;

create function private.approve_manual_entry(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare account private.accounts; category private.categories; obligation private.obligations; payer uuid; operator_id uuid; category_id uuid; obligation_id uuid; date date; field text; incoming boolean; outgoing boolean; card boolean;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'accountId') is distinct from 'string'
    or jsonb_typeof(p_payload->'date') is distinct from 'string' or p_payload->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'description') is distinct from 'string' or length(btrim(p_payload->>'description')) not between 3 and 200
    or jsonb_typeof(p_payload->'cents') is distinct from 'string' or p_payload->>'cents' !~ '^[1-9][0-9]{0,14}$'
    or coalesce(p_payload->>'direction','') not in ('IN','OUT')
    or coalesce(p_payload->>'economicType','') not in ('UNCLASSIFIED','INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE') then raise exception 'Movimento inválido' using errcode='22023'; end if;
  foreach field in array array['payerId','operatorId','categoryId','obligationId'] loop
    if jsonb_typeof(p_payload->field) is null or jsonb_typeof(p_payload->field) not in ('string','null') then raise exception 'Atribuição inválida' using errcode='22023'; end if;
  end loop;
  date:=(p_payload->>'date')::date;
  if date not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023'; end if;
  payer:=(p_payload->>'payerId')::uuid;operator_id:=(p_payload->>'operatorId')::uuid;category_id:=(p_payload->>'categoryId')::uuid;obligation_id:=(p_payload->>'obligationId')::uuid;
  select * into account from private.accounts where household_id=p_household and id=(p_payload->>'accountId')::uuid;
  if not found then raise exception 'Conta indisponível' using errcode='42501'; end if;
  if (payer is not null and not exists(select 1 from public.household_members where household_id=p_household and id=payer and active))
    or (operator_id is not null and not exists(select 1 from public.household_members where household_id=p_household and id=operator_id and active)) then raise exception 'Integrante indisponível' using errcode='42501'; end if;
  if category_id is not null then
    select * into category from private.categories where household_id=p_household and id=category_id;
    if not found then raise exception 'Categoria indisponível' using errcode='42501'; end if;
    if category.archived then raise exception 'Categoria arquivada' using errcode='22023'; end if;
  end if;
  card:=account.type='CREDIT_CARD';
  if card and (payer is not null or p_payload->>'economicType' in ('INCOME','LOAN_RECEIPT','LOAN_REPAYMENT','COUPLE_SETTLEMENT')) then raise exception 'Cartão não representa desembolso' using errcode='22023'; end if;
  incoming:=p_payload->>'economicType' in ('INCOME','LOAN_RECEIPT','REFUND') or (card and p_payload->>'economicType'='CARD_PAYMENT');
  outgoing:=p_payload->>'economicType' in ('EXPENSE','FEE','LOAN_REPAYMENT') or (not card and p_payload->>'economicType'='CARD_PAYMENT');
  if (incoming and p_payload->>'direction'<>'IN') or (outgoing and p_payload->>'direction'<>'OUT') then raise exception 'Direção incompatível' using errcode='22023'; end if;
  if not card and p_payload->>'direction'='OUT' and p_payload->>'economicType' in ('EXPENSE','FEE','CARD_PAYMENT','LOAN_REPAYMENT','COUPLE_SETTLEMENT') and payer is null then raise exception 'Informe pagador' using errcode='22023'; end if;
  if obligation_id is not null then
    if p_payload->>'economicType' not in ('EXPENSE','FEE') then raise exception 'Vínculo incompatível' using errcode='22023'; end if;
    select * into obligation from private.obligations where household_id=p_household and id=obligation_id;
    if not found then raise exception 'Obrigação indisponível' using errcode='42501'; end if;
    if (p_payload->>'cents')::bigint>obligation.total_cents then raise exception 'Valor excede obrigação' using errcode='22023'; end if;
    if exists(select 1 from public.period_closures where household_id=p_household and period=obligation.period and reopened_at is null) then raise exception 'Competência fechada' using errcode='P0002'; end if;
  end if;
  return jsonb_build_object('accountId',account.id,'date',date,'direction',p_payload->>'direction','cents',p_payload->>'cents','description',btrim(p_payload->>'description'),
    'economicType',p_payload->>'economicType','payerId',payer,'operatorId',operator_id,'categoryId',category_id,'obligationId',obligation_id);
end;
$$;
revoke all on function private.approve_manual_entry(uuid,jsonb) from public,anon,authenticated;

create function private.check_transaction_links() returns trigger
language plpgsql security invoker set search_path='' as $$
declare ids uuid[]; item uuid; amount bigint;
begin
  if tg_table_name='bank_transactions' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.transaction_id end,case when tg_op<>'DELETE' then new.transaction_id end]; end if;
  for item in select distinct unnest(ids) loop
    select cents into amount from private.bank_transactions where id=item;
    if found and (select coalesce(sum(cents),0) from private.transaction_obligation_links where transaction_id=item)>amount then raise exception 'Vínculos excedem movimento' using errcode='23514'; end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.check_transaction_links() from public,anon,authenticated;
create constraint trigger transaction_links_total after insert or update or delete on private.transaction_obligation_links deferrable initially deferred for each row execute function private.check_transaction_links();
create constraint trigger transaction_amount_total after insert or update or delete on private.bank_transactions deferrable initially deferred for each row execute function private.check_transaction_links();

create function public.record_manual_entry(p_payload jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text; result jsonb; approved jsonb; created uuid:=gen_random_uuid();
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_version is distinct from 0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='record_manual_entry' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  approved:=private.approve_manual_entry(actor.household_id,p_payload);
  insert into private.bank_transactions(id,household_id,account_id,source_date_raw,civil_date,original_description,cents,direction,economic_type,category_id,payer_id,operational_member_id,reported_by)
    values(created,actor.household_id,(approved->>'accountId')::uuid,approved->>'date',(approved->>'date')::date,approved->>'description',(approved->>'cents')::bigint,
      approved->>'direction',approved->>'economicType',(approved->>'categoryId')::uuid,(approved->>'payerId')::uuid,(approved->>'operatorId')::uuid,actor.id);
  if approved->>'obligationId' is not null then
    insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents) values(actor.household_id,created,(approved->>'obligationId')::uuid,(approved->>'cents')::bigint);
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id) values(actor.household_id,actor.id,'transaction.manual',created,jsonb_build_object('before',null,'after',approved||jsonb_build_object('status','PENDING','source','MANUAL')),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',created),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'record_manual_entry',p_key,fingerprint,result);
  return result;
exception when data_exception or check_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise tipo econômico, direção, pagador e categoria ativa.','correlationId',correlation);
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Uma conta, integrante, categoria ou obrigação está indisponível nesta família.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Competência fechada. Preserve o histórico e registre o ajuste em período aberto.','correlationId',correlation);
end;
$$;
revoke all on function public.record_manual_entry(jsonb,integer,uuid,text) from public,anon;
grant execute on function public.record_manual_entry(jsonb,integer,uuid,text) to authenticated;
