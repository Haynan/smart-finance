create table private.purchase_funding_reviews (
  household_id uuid not null references public.households(id),
  obligation_id uuid not null,
  version integer not null check(version>0),
  action text not null check(action in('LINK','CLEAR','OWN_FUNDS')),
  created_at timestamptz not null default clock_timestamp(),
  primary key(household_id,obligation_id,version),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id)
);
create table private.funding_links (
  household_id uuid not null,
  obligation_id uuid not null,
  funding_version integer not null,
  component_id uuid not null,
  loan_id uuid,
  cents bigint,
  purchase_share_a bigint,
  purchase_share_b bigint,
  loan_share_a bigint,
  loan_share_b bigint,
  primary key(household_id,obligation_id,funding_version),
  foreign key(household_id,obligation_id,funding_version) references private.purchase_funding_reviews(household_id,obligation_id,version),
  foreign key(household_id,loan_id) references private.commitments(household_id,id),
  check((loan_id is null and num_nonnulls(cents,purchase_share_a,purchase_share_b,loan_share_a,loan_share_b)=0) or
    (loan_id is not null and num_nulls(cents,purchase_share_a,purchase_share_b,loan_share_a,loan_share_b)=0
      and cents between 1 and 999999999999999
      and least(purchase_share_a,purchase_share_b,loan_share_a,loan_share_b)>=0
      and purchase_share_a+purchase_share_b=cents and loan_share_a+loan_share_b=cents))
);
create index funding_links_components on private.funding_links(household_id,obligation_id,component_id,funding_version);
create index funding_links_source on private.funding_links(household_id,loan_id) where loan_id is not null;
alter table private.purchase_funding_reviews enable row level security;
alter table private.funding_links enable row level security;
revoke all on private.purchase_funding_reviews,private.funding_links from public,anon,authenticated,service_role;
create trigger immutable_purchase_funding_review before update or delete on private.purchase_funding_reviews
  for each row execute function private.immutable_audit();
create trigger immutable_funding_link before update or delete on private.funding_links
  for each row execute function private.immutable_audit();

create view private.active_funding_links with(security_invoker=true) as
  select f.* from private.funding_links f where f.loan_id is not null and not exists(
    select from private.funding_links newer where newer.household_id=f.household_id
      and newer.obligation_id=f.obligation_id and newer.component_id=f.component_id and newer.funding_version>f.funding_version);
revoke all on private.active_funding_links from public,anon,authenticated,service_role;

create function private.purchase_funding_totals(p_household uuid,p_obligation uuid)
returns table(cents bigint,share_a bigint,share_b bigint)
language sql stable security invoker rows 1 set search_path='' as $$
  select coalesce(sum(f.cents),0)::bigint,coalesce(sum(f.purchase_share_a),0)::bigint,coalesce(sum(f.purchase_share_b),0)::bigint
  from private.active_funding_links f where f.household_id=p_household and f.obligation_id=p_obligation;
$$;

create function private.purchase_funding_consumed(p_household uuid,p_obligation uuid)
returns table(a bigint,b bigint) language sql stable security invoker rows 1 set search_path='' as $$
  select 0::bigint,0::bigint;
$$;
revoke all on function private.purchase_funding_consumed(uuid,uuid) from public,anon,authenticated,service_role;

create function private.purchase_funding_basis_date(o private.obligations,c private.commitments) returns date
language sql stable security invoker set search_path='' as $$
  select coalesce(case when c.kind='CARD_PURCHASE' then c.contract_date end,
    (select min(t.civil_date)
      from private.active_transaction_obligation_links l join private.bank_transactions t
        on t.household_id=l.household_id and t.id=l.transaction_id
      where l.household_id=o.household_id and l.obligation_id=o.id and t.import_undone_at is null),
    o.due_date);
$$;

create function private.purchase_funding_source_receipts(p_household uuid,p_not_after date)
returns table(id uuid,version integer,description text,received_on date,principal bigint,members jsonb,weights bigint[],proof_current boolean)
language sql stable security invoker set search_path='' as $$
  select c.id,c.version,c.description,t.civil_date,d.principal_cents,c.approval->'members',
    array[(c.approval#>>'{components,0,snapshot,weights,0}')::bigint,(c.approval#>>'{components,0,snapshot,weights,1}')::bigint],
    t.import_undone_at is null and t.direction='IN' and t.currency='BRL' and t.status='POSTED'
      and t.economic_type='LOAN_RECEIPT' and t.cents=d.principal_cents
      and not private.classification_origin_pending(t)
      and (t.source='MANUAL' or private.payment_statement_row(t))
  from private.debt_terms d join private.commitments c on c.household_id=d.household_id and c.id=d.loan_id and c.kind='CASH_LOAN'
  join private.bank_transactions t on t.household_id=d.household_id and t.id=d.receipt_transaction_id
  where d.household_id=p_household and d.principal_cents>0 and t.civil_date<=p_not_after;
$$;

create function private.purchase_funding_unassigned_since(
  p_household uuid,p_released_loan uuid default null,p_released_cents bigint default 0
) returns date language sql stable security invoker set search_path='' as $$
  select min(s.received_on)
  from private.purchase_funding_source_receipts(p_household,date '9999-12-31') s
  where s.principal+case when s.id=p_released_loan then p_released_cents else 0 end >
    (select coalesce(sum(f.cents),0) from private.active_funding_links f where f.household_id=p_household and f.loan_id=s.id);
$$;
revoke all on function private.purchase_funding_unassigned_since(uuid,uuid,bigint) from public,anon,authenticated,service_role;

create function private.purchase_funding_has_unassigned(
  p_household uuid,p_until date,p_released_loan uuid default null,p_released_cents bigint default 0
) returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce(private.purchase_funding_unassigned_since(p_household,p_released_loan,p_released_cents)<=p_until,false);
$$;

create function private.purchase_funding_component_capacity(p_household uuid,p_obligation uuid,p_component uuid)
returns table(cents bigint,a bigint,b bigint) language sql stable security invoker rows 1 set search_path='' as $$
  select i.cents+adjusted.a+adjusted.b,
    (i.snapshot#>>'{shares,0}')::bigint+adjusted.a,(i.snapshot#>>'{shares,1}')::bigint+adjusted.b
  from private.obligation_components i cross join lateral (
    select coalesce(sum((part.value#>>'{shares,0}')::bigint),0)::bigint a,
      coalesce(sum((part.value#>>'{shares,1}')::bigint),0)::bigint b
    from private.card_bill_refund_parts r cross join lateral jsonb_array_elements(r.components) part(value)
    where r.household_id=p_household and r.obligation_id=p_obligation and part.value->>'componentId'=p_component::text
  ) adjusted where i.household_id=p_household and i.obligation_id=p_obligation and i.id=p_component;
$$;
revoke all on function private.purchase_funding_has_unassigned(uuid,date,uuid,bigint),
  private.purchase_funding_component_capacity(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function private.purchase_funding_blocked(o private.obligations) returns text
language sql stable security invoker set search_path='' as $$
  select case
    when not exists(select from private.active_obligations a where a.household_id=o.household_id and a.id=o.id)
      then 'PURCHASE_REVISION'
    when not private.bank_reconciliation_month_open(o.household_id,o.period)
      or not private.bank_reconciliation_month_open(o.household_id,o.due_date)
      then 'PERIOD_CLOSED'
    when o.snapshot#>>'{incomeBasis,status}'='projection' then 'PROJECTED_RESPONSIBILITY'
    when exists(select from private.payment_allocations a join private.payments p
      on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version and p.status<>'REVERSED'
      where a.household_id=o.household_id and a.obligation_id=o.id)
      then 'PAYMENT_HISTORY'
  end;
$$;

create function private.purchase_funding_state(p_household uuid,p_obligation uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  o private.obligations; c private.commitments; reviewed record; funded record;
  status text; eligible_until date; components jsonb; links jsonb; loans jsonb;
begin
  select * into o from private.obligations x where x.household_id=p_household and x.id=p_obligation;
  select * into c from private.commitments x where x.household_id=p_household and x.id=o.commitment_id;
  if o.id is null or c.kind not in('ONE_OFF','RECURRENCE','CARD_PURCHASE') then
    raise exception 'Compra indisponível nesta família.' using errcode='42501';end if;
  eligible_until:=private.purchase_funding_basis_date(o,c);
  select r.version,r.action into reviewed from private.purchase_funding_reviews r where r.household_id=p_household and r.obligation_id=o.id
    order by r.version desc limit 1;
  select * into funded from private.purchase_funding_totals(p_household,o.id);
  select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'description',i.description,'cents',i.cents::text,'shares',i.snapshot->'shares')
    order by i.position),'[]') into components
    from private.obligation_components i where i.household_id=p_household and i.obligation_id=o.id and i.cents>0;
  select coalesce(jsonb_agg(jsonb_build_object('componentId',f.component_id,'loanId',f.loan_id,'loanDescription',l.description,
    'cents',f.cents::text,'purchaseShares',jsonb_build_array(f.purchase_share_a::text,f.purchase_share_b::text),
    'loanShares',jsonb_build_array(f.loan_share_a::text,f.loan_share_b::text)) order by f.component_id),'[]')
    into links from private.active_funding_links f join private.commitments l on l.household_id=f.household_id and l.id=f.loan_id
    where f.household_id=p_household and f.obligation_id=o.id;
  select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'version',s.version,'description',s.description,
    'receivedOn',s.received_on,'principalCents',s.principal::text,'availableCents',(s.principal-r.used)::text)
    order by s.received_on desc,s.id),'[]')
    into loans from private.purchase_funding_source_receipts(p_household,eligible_until) s
    cross join lateral (select coalesce(sum(f.cents),0)::bigint as used from private.active_funding_links f
      where f.household_id=p_household and f.loan_id=s.id) r
    where s.proof_current and s.members=o.snapshot->'members' and (r.used<s.principal or exists(
      select from private.active_funding_links f where f.household_id=p_household and f.obligation_id=o.id and f.loan_id=s.id));
  status:=case when funded.cents>0 then 'LINKED' when reviewed.action='OWN_FUNDS' then 'OWN_FUNDS'
    when private.purchase_funding_has_unassigned(p_household,eligible_until) then 'PENDING'
    else 'NOT_REQUIRED' end;
  return jsonb_build_object('id',o.id,'obligationVersion',o.version,'fundingVersion',coalesce(reviewed.version,0),
    'description',c.description,'period',o.period,'totalCents',o.total_cents::text,'members',o.snapshot->'members',
    'blockedReason',private.purchase_funding_blocked(o),'originStatus',status,'fundedCents',funded.cents::text,
    'ownCents',(o.total_cents-funded.cents)::text,'components',components,'links',links,'loans',loans);
end;$$;

create function private.plan_purchase_funding(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
<<planner>>
declare
  obligation_id uuid; component_id uuid; old_component jsonb; old_link jsonb; new_link jsonb;
  o private.obligations; c private.commitments; receipt record; eligible_until date;
  review_action text:=p_payload->>'action'; before_state jsonb; after_state jsonb; next_loans jsonb; next_links jsonb;
  amount bigint; borrowed bigint; booked_a bigint; booked_b bigint;
  principal_shares bigint[]; purchase_shares bigint[]; loan_shares bigint[]; mismatch boolean:=false;
  funded_a bigint; funded_b bigint; funded_total bigint; next_status text; component_capacity record; net_due record;
  base_keys text[]:=array['obligationId','obligationVersion','fundingVersion','action'];
  linked_keys text[]:=array['componentId','loanId','loanVersion','cents','confirmShareDifference'];
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or not (p_payload?&base_keys)
    or p_payload->>'action' is null or review_action not in('LINK','CLEAR','OWN_FUNDS')
    or jsonb_typeof(p_payload->'obligationId') is distinct from 'string'
    or jsonb_typeof(p_payload->'obligationVersion') is distinct from 'number' or p_payload->>'obligationVersion'!~'^[1-9][0-9]{0,9}$'
    or jsonb_typeof(p_payload->'fundingVersion') is distinct from 'number' or p_payload->>'fundingVersion'!~'^(0|[1-9][0-9]{0,9})$'
    or (review_action='OWN_FUNDS' and p_payload-base_keys<>'{}'::jsonb)
    or (review_action='CLEAR' and p_payload-(base_keys||array['componentId'])<>'{}'::jsonb)
    or (review_action in('LINK','CLEAR') and jsonb_typeof(p_payload->'componentId') is distinct from 'string')
    or (review_action='LINK' and (
      not (p_payload?&linked_keys) or p_payload-(base_keys||linked_keys)<>'{}'::jsonb
      or jsonb_typeof(p_payload->'loanId') is distinct from 'string'
      or jsonb_typeof(p_payload->'loanVersion') is distinct from 'number' or p_payload->>'loanVersion'!~'^[1-9][0-9]{0,9}$'
      or jsonb_typeof(p_payload->'confirmShareDifference') is distinct from 'boolean'))
  then raise exception 'Revise a compra, a origem e a ação escolhida.' using errcode='22023';end if;
  obligation_id:=(p_payload->>'obligationId')::uuid;
  component_id:=(p_payload->>'componentId')::uuid;
  before_state:=private.purchase_funding_state(p_household,obligation_id);
  if (before_state->>'obligationVersion')::integer<>(p_payload->>'obligationVersion')::integer
    or (before_state->>'fundingVersion')::integer<>(p_payload->>'fundingVersion')::integer then
    raise exception 'A compra ou sua origem mudou. Confira novamente.' using errcode='40001';end if;
  case before_state->>'blockedReason'
    when 'PERIOD_CLOSED' then raise exception 'A competência da compra está fechada.' using errcode='P0901';
    when 'PURCHASE_REVISION' then raise exception 'Esta compra foi substituída. Revise a obrigação ativa.' using errcode='22023';
    when 'PAYMENT_HISTORY' then if review_action<>'OWN_FUNDS' then
      raise exception 'Reverta o pagamento ativo antes de alterar a origem.' using errcode='22023';end if;
    when 'PROJECTED_RESPONSIBILITY' then if review_action<>'OWN_FUNDS' then
      raise exception 'Confirme a responsabilidade antes de escolher a origem.' using errcode='22023';end if;
    else null;
  end case;

  select * into strict o from private.obligations v where v.household_id=p_household and v.id=obligation_id;
  select * into strict c from private.commitments v where v.household_id=p_household and v.id=o.commitment_id;
  eligible_until:=private.purchase_funding_basis_date(o,c);
  select l.value into old_link from jsonb_array_elements(before_state->'links') l(value) where l.value->>'componentId'=component_id::text;
  if review_action='OWN_FUNDS' and (jsonb_array_length(before_state->'links')>0 or before_state->>'originStatus'='OWN_FUNDS') then
    raise exception 'Retire os vínculos ativos antes de confirmar recursos próprios.' using errcode='22023';end if;
  if review_action='CLEAR' and old_link is null then
    raise exception 'Selecione uma origem vinculada para remover.' using errcode='22023';end if;

  if review_action='LINK' then
    select l.value into old_component from jsonb_array_elements(before_state->'components') l(value) where l.value->>'id'=component_id::text;
    if old_component is null then raise exception 'Componente indisponível nesta compra.' using errcode='22023';end if;
    amount:=private.cash_loan_cents(p_payload->'cents',false,true);
    select * into strict component_capacity from private.purchase_funding_component_capacity(p_household,obligation_id,component_id);
    if amount>component_capacity.cents then
      raise exception 'O valor supera a parte líquida financiável do componente.' using errcode='22023';end if;
    select * into receipt from private.purchase_funding_source_receipts(p_household,eligible_until) s
      where s.id=(p_payload->>'loanId')::uuid and s.proof_current;
    if not found then raise exception 'Selecione um recebimento de empréstimo comprovado e anterior à compra.' using errcode='22023';end if;
    if receipt.version<>(p_payload->>'loanVersion')::integer then
      raise exception 'O empréstimo foi atualizado. Confira novamente.' using errcode='40001';end if;
    if receipt.members is distinct from before_state->'members' then
      raise exception 'A origem e a compra devem se referir aos mesmos integrantes.' using errcode='22023';end if;
    select coalesce(sum(f.cents),0)::bigint,coalesce(sum(f.loan_share_a),0)::bigint,coalesce(sum(f.loan_share_b),0)::bigint
      into borrowed,booked_a,booked_b from private.active_funding_links f
      where f.household_id=p_household and f.loan_id=receipt.id and (f.obligation_id,f.component_id)<>(planner.obligation_id,planner.component_id);
    if amount>receipt.principal-borrowed then
      raise exception 'O principal recebido disponível não cobre esta reserva.' using errcode='22023';end if;

    principal_shares:=private.allocate_pair(receipt.principal,receipt.weights[1],receipt.weights[2]);
    loan_shares:=private.funded_responsibility(amount,principal_shares[1],principal_shares[2],booked_a,booked_b);
    purchase_shares:=private.allocate_pair(amount,component_capacity.a,component_capacity.b);
    mismatch:=purchase_shares is distinct from loan_shares;
    new_link:=jsonb_build_object('componentId',component_id,'loanId',receipt.id,'loanDescription',receipt.description,
      'cents',amount::text,'purchaseShares',jsonb_build_array(purchase_shares[1]::text,purchase_shares[2]::text),
      'loanShares',jsonb_build_array(loan_shares[1]::text,loan_shares[2]::text));
  end if;

  with proposed as (
    select e.value from jsonb_array_elements(before_state->'links') e(value) where e.value->>'componentId' is distinct from component_id::text
    union all select new_link where new_link is not null
  )
  select coalesce(jsonb_agg(value order by value->>'componentId'),'[]'),
    coalesce(sum((value#>>'{purchaseShares,0}')::bigint),0)::bigint,
    coalesce(sum((value#>>'{purchaseShares,1}')::bigint),0)::bigint
  into next_links,funded_a,funded_b from proposed;
  if review_action='LINK' then
    select * into strict net_due from private.card_bill_adjustment_balance(p_household,o.id);
    if funded_a>net_due.due_a or funded_b>net_due.due_b then
      raise exception 'A parte financiada supera a responsabilidade líquida após descontos e estornos.' using errcode='22023';end if;
  end if;
  funded_total:=funded_a+funded_b;
  next_status:=case when funded_total>0 then 'LINKED' when review_action='OWN_FUNDS' then 'OWN_FUNDS'
    when private.purchase_funding_has_unassigned(p_household,eligible_until,(old_link->>'loanId')::uuid,
      coalesce((old_link->>'cents')::bigint,0)) then 'PENDING' else 'NOT_REQUIRED' end;
  select coalesce(jsonb_agg(l.value||jsonb_build_object('availableCents',(
    (l.value->>'availableCents')::bigint
    +case when l.value->>'id'=old_link->>'loanId' then (old_link->>'cents')::bigint else 0 end
    -case when l.value->>'id'=new_link->>'loanId' then (new_link->>'cents')::bigint else 0 end)::text)
    order by l.n),'[]'::jsonb)
  into next_loans from jsonb_array_elements(before_state->'loans') with ordinality l(value,n);
  after_state:=before_state||jsonb_build_object('fundingVersion',(p_payload->>'fundingVersion')::integer+1,
    'originStatus',next_status,'fundedCents',funded_total::text,'ownCents',(o.total_cents-funded_total)::text,
    'links',next_links,'loans',next_loans);
  return jsonb_build_object('payload',p_payload,'before',before_state,'after',after_state,'shareDifference',mismatch);
end;$$;

create function public.read_purchase_funding(p_obligation_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; state jsonb;
begin
  actor:=private.duplicate_actor();
  state:=private.purchase_funding_state(actor.household_id,p_obligation_id);
  return jsonb_build_object('ok',true,'version',greatest((state->>'fundingVersion')::int,1),
    'correlationId',gen_random_uuid(),'data',state);
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function public.preview_purchase_funding(p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; preview jsonb;
begin
  actor:=private.duplicate_actor();
  preview:=private.plan_purchase_funding(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'version',greatest((preview#>>'{before,fundingVersion}')::int,1),
    'correlationId',gen_random_uuid(),'data',preview);
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN',sqlerrm);
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a origem e os valores.');
end;$$;

create function private.purchase_funding_confirmation(p_preview jsonb) returns jsonb
language sql immutable security invoker set search_path='' as $$
  -- O catálogo inteiro orienta a edição. Apenas a origem selecionada afeta a decisão confirmada.
  select (p_preview#-'{before,loans}'#-'{after,loans}')||jsonb_build_object(
    'sourceBefore',(select l.value from jsonb_array_elements(p_preview#>'{before,loans}') l(value)
      where l.value->>'id'=p_preview#>>'{payload,loanId}'),
    'sourceAfter',(select l.value from jsonb_array_elements(p_preview#>'{after,loans}') l(value)
      where l.value->>'id'=p_preview#>>'{payload,loanId}'));
$$;
revoke all on function private.purchase_funding_confirmation(jsonb) from public,anon,authenticated,service_role;

create function public.record_purchase_funding(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members; saved private.operation_keys; preview jsonb; selected_link jsonb;
  obligation_id uuid; component_id uuid; new_version integer; review_action text;
  reason text:=private.duplicate_reason(p_reason); fingerprint text; result jsonb; correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_version is null or p_version<0 or p_key is null or reason is null or length(reason) not between 3 and 500
    or private.rule_control_text(reason) then
    raise exception 'Informe a versão e o motivo da revisão da origem.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_purchase_funding' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  preview:=private.plan_purchase_funding(actor.household_id,p_payload);
  if private.purchase_funding_confirmation(preview) is distinct from private.purchase_funding_confirmation(p_preview) or (preview#>>'{before,fundingVersion}')::integer<>p_version then
    raise exception 'A origem ou as cotas mudaram. Confira a nova prévia.' using errcode='40001';end if;
  if preview->'shareDifference'='true'::jsonb and p_payload->'confirmShareDifference' is distinct from 'true'::jsonb then
    raise exception 'Confirme explicitamente a diferença de responsabilidade entre compra e empréstimo.' using errcode='22023';end if;

  obligation_id:=(p_payload->>'obligationId')::uuid;
  component_id:=(p_payload->>'componentId')::uuid;
  review_action:=p_payload->>'action';
  new_version:=p_version+1;
  insert into private.purchase_funding_reviews(household_id,obligation_id,version,action)
    values(actor.household_id,obligation_id,new_version,review_action);
  if review_action in('LINK','CLEAR') then
    select l.value into selected_link from jsonb_array_elements(preview#>'{after,links}') l(value) where l.value->>'componentId'=component_id::text;
    insert into private.funding_links(household_id,obligation_id,funding_version,component_id,loan_id,cents,
      purchase_share_a,purchase_share_b,loan_share_a,loan_share_b)
    values(actor.household_id,obligation_id,new_version,component_id,(selected_link->>'loanId')::uuid,(selected_link->>'cents')::bigint,
      (selected_link#>>'{purchaseShares,0}')::bigint,(selected_link#>>'{purchaseShares,1}')::bigint,
      (selected_link#>>'{loanShares,0}')::bigint,(selected_link#>>'{loanShares,1}')::bigint);
  end if;

  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,case review_action when 'LINK' then 'funding.link' when 'CLEAR' then 'funding.clear' else 'funding.own_funds' end,
      obligation_id,jsonb_build_object('after',preview),reason,correlation);
  result:=jsonb_build_object('ok',true,'version',new_version,'correlationId',correlation,'data',jsonb_build_object('id',obligation_id));
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'record_purchase_funding',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Compra ou origem indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A origem ou as cotas mudaram. Confira a nova prévia.');
  when sqlstate 'P0901' then return private.sync_error('PERIOD_CLOSED',sqlerrm);
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise a origem e os valores.');
end;$$;

create function public.list_purchase_funding_pending(p_period date,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; data jsonb; available_since date;
begin
  actor:=private.duplicate_actor();
  if p_period is null or p_period not between date '0001-01-01' and date '9999-12-01' or extract(day from p_period)<>1
    or p_page is null or p_page not between 1 and 100000 then
    return private.sync_error('VALIDATION_ERROR','Informe a competência e a página de revisão.');end if;
  available_since:=private.purchase_funding_unassigned_since(actor.household_id);
  with pending as materialized (
    select o as obligation,o.id,o.period,c.description,o.total_cents
    from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
    left join lateral(select r.action from private.purchase_funding_reviews r where r.household_id=o.household_id and r.obligation_id=o.id
      order by r.version desc limit 1) review on true
    where o.household_id=actor.household_id and o.period=p_period and c.kind in('ONE_OFF','RECURRENCE','CARD_PURCHASE')
      and exists(select from private.active_obligations a where a.household_id=o.household_id and a.id=o.id)
      and review.action is distinct from 'OWN_FUNDS'
      and not exists(select from private.active_funding_links f where f.household_id=o.household_id and f.obligation_id=o.id)
      and available_since<=private.purchase_funding_basis_date(o,c)
  ), page as (
    select * from pending order by description,id limit 20 offset (p_page-1)*20
  )
  select jsonb_build_object('page',p_page,'pageSize',20,'total',(select count(*) from pending),
    'rows',coalesce(jsonb_agg(jsonb_build_object('id',l.id,'description',l.description,'period',l.period,
      'totalCents',l.total_cents::text,'blockedReason',private.purchase_funding_blocked(l.obligation)) order by l.description,l.id),'[]'))
    into data from page l;
  return jsonb_build_object('ok',true,'version',1,'correlationId',gen_random_uuid(),'data',data);
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Compras indisponíveis nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

create function private.protect_purchase_funding() returns trigger
language plpgsql security invoker set search_path='' as $$
declare target_id uuid; target_component uuid; target_household uuid;
begin
  if tg_table_name='obligations' then
    if tg_op='UPDATE' and new.total_cents=old.total_cents and new.period=old.period and new.due_date=old.due_date
      and new.commitment_id=old.commitment_id and new.household_id=old.household_id
      and new.snapshot->'members'=old.snapshot->'members' and new.snapshot->'shares'=old.snapshot->'shares'
      then return new;end if;
    target_id:=old.id;target_household:=old.household_id;
  elsif tg_table_name='obligation_components' then
    if tg_op='UPDATE' and new.cents=old.cents and new.kind=old.kind and new.obligation_id=old.obligation_id
      and new.household_id=old.household_id and new.snapshot->'shares'=old.snapshot->'shares' then return new;end if;
    target_id:=old.obligation_id;target_component:=old.id;target_household:=old.household_id;
  elsif tg_table_name='card_purchase_retirements' then
    target_id:=new.obligation_id;target_household:=new.household_id;
  elsif tg_table_name='classification_rule_applications' then
    if new.state<>'UNDONE' then return new;end if;
    target_id:=old.generated_obligation_id;target_household:=old.household_id;
  end if;
  if exists(select from private.active_funding_links f where f.household_id=target_household and f.obligation_id=target_id
    and (target_component is null or f.component_id=target_component)) then
    raise exception 'Retire a origem financiada antes de alterar esta compra.' using errcode='22023';end if;
  if tg_op='DELETE' then return old;end if;
  return new;
end;$$;
create trigger protect_funded_obligation before update or delete on private.obligations
  for each row execute function private.protect_purchase_funding();
create trigger protect_funded_component before update or delete on private.obligation_components
  for each row execute function private.protect_purchase_funding();
create trigger protect_funded_retirement before insert on private.card_purchase_retirements
  for each row execute function private.protect_purchase_funding();
create trigger protect_funded_rule_undo before update of state on private.classification_rule_applications
  for each row execute function private.protect_purchase_funding();

revoke all on function private.purchase_funding_totals(uuid,uuid),
  private.purchase_funding_basis_date(private.obligations,private.commitments),private.purchase_funding_source_receipts(uuid,date),
  private.purchase_funding_blocked(private.obligations),private.purchase_funding_state(uuid,uuid),
  private.plan_purchase_funding(uuid,jsonb),private.protect_purchase_funding(),
  public.read_purchase_funding(uuid),public.preview_purchase_funding(jsonb),
  public.record_purchase_funding(jsonb,jsonb,integer,uuid,text),public.list_purchase_funding_pending(date,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.read_purchase_funding(uuid),public.preview_purchase_funding(jsonb),
  public.record_purchase_funding(jsonb,jsonb,integer,uuid,text),public.list_purchase_funding_pending(date,integer) to authenticated;

alter function private.plan_card_bill_refund(uuid,private.card_bills,jsonb) rename to plan_card_bill_refund_before_funding;
create function private.plan_card_bill_refund(p_household uuid,b private.card_bills,x jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare q jsonb; item jsonb; target_id uuid; reserved record; consumed record; open_a bigint; open_b bigint;
begin
  q:=private.plan_card_bill_refund_before_funding(p_household,b,x);
  for item in select value from jsonb_array_elements(q#>'{effect,originals}') loop
    target_id:=(item->>'obligationId')::uuid;
    select * into reserved from private.purchase_funding_totals(p_household,target_id);
    if reserved.cents=0 then continue;end if;
    select * into consumed from private.purchase_funding_consumed(p_household,target_id);
    open_a:=greatest(reserved.share_a-consumed.a,0);
    open_b:=greatest(reserved.share_b-consumed.b,0);
    if open_a+open_b=0 then continue;end if;
    if open_a>(item#>>'{dueAfter,0}')::bigint or open_b>(item#>>'{dueAfter,1}')::bigint or exists(
      select from private.active_funding_links l
      cross join lateral private.purchase_funding_component_capacity(p_household,target_id,l.component_id) capacity
      left join lateral (select c.value from jsonb_array_elements(item->'components') c(value)
        where c.value->>'componentId'=l.component_id::text) correction on true
      where l.household_id=p_household and l.obligation_id=target_id
        and (least(l.purchase_share_a,open_a)>greatest(0,capacity.a+coalesce((correction.value#>>'{shares,0}')::bigint,0))
          or least(l.purchase_share_b,open_b)>greatest(0,capacity.b+coalesce((correction.value#>>'{shares,1}')::bigint,0))))
    then
      raise exception 'Revise o vínculo de empréstimo ainda não usado antes de estornar a compra.' using errcode='22023';
    end if;
  end loop;
  return q;
end;$$;
revoke all on function private.plan_card_bill_refund(uuid,private.card_bills,jsonb),
  private.plan_card_bill_refund_before_funding(uuid,private.card_bills,jsonb) from public,anon,authenticated,service_role;
