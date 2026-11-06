create table private.commitments (
  id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id),
  kind text not null default 'ONE_OFF' check(kind='ONE_OFF'), description text not null check(length(btrim(description)) between 3 and 200),
  version integer not null default 1 check(version>0), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(household_id,id)
);
create table private.obligations (
  id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id), commitment_id uuid not null,
  sequence integer not null check(sequence>0), period date not null check(extract(day from period)=1 and period between '0001-01-01'::date and '9999-12-01'::date),
  due_date date not null check(due_date between '0001-01-01'::date and '9999-12-31'::date),
  total_cents bigint not null check(total_cents between 1 and 999999999999999), snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
  version integer not null default 1 check(version>0), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(household_id,id), unique(household_id,commitment_id,sequence),
  foreign key(household_id,commitment_id) references private.commitments(household_id,id)
);
create table private.obligation_components (
  id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id), obligation_id uuid not null,
  position smallint not null check(position between 1 and 100), description text not null check(length(btrim(description)) between 1 and 200),
  kind text not null check(kind in ('BASE','FEE','DISCOUNT')), cents bigint not null check(cents<>0 and abs(cents)<=999999999999999),
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'), created_at timestamptz not null default now(),
  check((kind='DISCOUNT' and cents<0) or (kind<>'DISCOUNT' and cents>0)),
  unique(household_id,id), unique(household_id,obligation_id,position),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id)
);
create table private.component_shares (
  household_id uuid not null references public.households(id), component_id uuid not null, member_id uuid not null,
  weight bigint not null check(weight between 0 and 999999999999999), cents bigint not null check(abs(cents)<=999999999999999),
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'), created_at timestamptz not null default now(),
  primary key(component_id,member_id),
  foreign key(household_id,component_id) references private.obligation_components(household_id,id),
  foreign key(household_id,member_id) references public.household_members(household_id,id)
);
create index shares_member on private.component_shares(household_id,member_id);
alter table private.commitments enable row level security;
alter table private.obligations enable row level security;
alter table private.obligation_components enable row level security;
alter table private.component_shares enable row level security;
revoke all on private.commitments,private.obligations,private.obligation_components,private.component_shares from public,anon,authenticated;
grant select on private.commitments,private.obligations,private.obligation_components,private.component_shares to authenticated;
create policy commitment_read on private.commitments for select to authenticated using(private.financial_member(household_id));
create policy obligation_read on private.obligations for select to authenticated using(private.financial_member(household_id));
create policy component_read on private.obligation_components for select to authenticated using(private.financial_member(household_id));
create policy share_read on private.component_shares for select to authenticated using(private.financial_member(household_id));
create view public.obligations_read with(security_invoker=true) as
  select o.id,o.household_id,o.commitment_id,c.description,o.period,o.due_date,o.total_cents::text as total,o.version,o.snapshot,o.created_at
    from private.obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id;
revoke all on public.obligations_read from public,anon,authenticated;
grant select on public.obligations_read to authenticated;

create function private.allocate_pair(p_total bigint,p_a bigint,p_b bigint) returns bigint[]
language plpgsql immutable security invoker set search_path='' as $$
declare denominator numeric:=p_a::numeric+p_b::numeric; a bigint; b bigint;
begin
  if p_total is null or p_a is null or p_b is null or p_total<0 or p_a<0 or p_b<0 or denominator=0 then
    raise exception 'Valor e pesos inválidos' using errcode='22023';
  end if;
  -- numeric mantém o produto exato quando centavos * peso ultrapassa bigint.
  a:=div(p_total::numeric*p_a,denominator)::bigint; b:=div(p_total::numeric*p_b,denominator)::bigint;
  if a+b<p_total then
    if mod(p_total::numeric*p_a,denominator)>=mod(p_total::numeric*p_b,denominator) then a:=a+1; else b:=b+1; end if;
  end if;
  return array[a,b];
end;
$$;
revoke all on function private.allocate_pair(bigint,bigint,bigint) from public,anon,authenticated;

create function private.approve_purchase(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare people uuid[]; period date; due date; comp jsonb; policy jsonb; mode text; kind text; amount bigint; a bigint; b bigint;
  sign integer; shares bigint[]; total bigint:=0; net_a bigint:=0; net_b bigint:=0; income jsonb; components jsonb:='[]';
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or jsonb_typeof(p_payload->'description') is distinct from 'string' or length(btrim(p_payload->>'description')) not between 3 and 200
    or jsonb_typeof(p_payload->'total') is distinct from 'string' or p_payload->>'total' !~ '^[1-9][0-9]{0,14}$'
    or jsonb_typeof(p_payload->'period') is distinct from 'string' or p_payload->>'period' !~ '^[0-9]{4}-[0-9]{2}-01$'
    or jsonb_typeof(p_payload->'dueDate') is distinct from 'string' or p_payload->>'dueDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_payload->'components') is distinct from 'array' then raise exception 'Compra inválida' using errcode='22023'; end if;
  if jsonb_array_length(p_payload->'components') not between 1 and 100 then raise exception 'Quantidade de componentes inválida' using errcode='22023'; end if;
  period:=(p_payload->>'period')::date; due:=(p_payload->>'dueDate')::date;
  if period not between '0001-01-01'::date and '9999-12-01'::date or due not between '0001-01-01'::date and '9999-12-31'::date then raise exception 'Data inválida' using errcode='22023'; end if;
  select array_agg(id order by member_order) into people from public.household_members where household_id=p_household and active;
  if cardinality(people) is distinct from 2 then raise exception 'Integrantes indisponíveis' using errcode='22023'; end if;
  for comp in select value from jsonb_array_elements(p_payload->'components') loop
    if jsonb_typeof(comp) is distinct from 'object' or jsonb_typeof(comp->'description') is distinct from 'string'
      or length(btrim(comp->>'description')) not between 1 and 200 or jsonb_typeof(comp->'cents') is distinct from 'string'
      or comp->>'cents' !~ '^[1-9][0-9]{0,14}$' or coalesce(comp->>'kind','') not in ('BASE','FEE','DISCOUNT')
      or jsonb_typeof(comp->'policy') is distinct from 'object' then raise exception 'Componente inválido' using errcode='22023'; end if;
    amount:=(comp->>'cents')::bigint; kind:=comp->>'kind'; mode:=comp->'policy'->>'mode'; policy:=jsonb_build_object('mode',mode);
    case mode
      when 'PERSONAL_A' then a:=1;b:=0;
      when 'PERSONAL_B' then a:=0;b:=1;
      when 'HALF' then a:=1;b:=1;
      when 'INCOME_RATIO' then
        if income is null then income:=private.income_basis(p_household,period,period>date_trunc('month',now() at time zone 'America/Fortaleza')::date); end if;
        if income->>'status' not in ('confirmed','projection') then raise exception 'Renda não confirmada' using errcode='22023'; end if;
        a:=(income->'weights'->>0)::bigint; b:=(income->'weights'->>1)::bigint;
      when 'CUSTOM_PERCENT' then
        if jsonb_typeof(comp->'policy'->'points') is distinct from 'array' then raise exception 'Percentuais inválidos' using errcode='22023'; end if;
        if jsonb_array_length(comp->'policy'->'points')<>2 or jsonb_typeof(comp->'policy'->'points'->0) is distinct from 'string'
          or jsonb_typeof(comp->'policy'->'points'->1) is distinct from 'string'
          or comp->'policy'->'points'->>0 !~ '^(0|[1-9][0-9]{0,3}|10000)$' or comp->'policy'->'points'->>1 !~ '^(0|[1-9][0-9]{0,3}|10000)$'
          then raise exception 'Percentuais inválidos' using errcode='22023'; end if;
        a:=(comp->'policy'->'points'->>0)::bigint; b:=(comp->'policy'->'points'->>1)::bigint;
        if a+b<>10000 then raise exception 'Percentuais não somam 100' using errcode='22023'; end if;
        policy:=policy||jsonb_build_object('points',comp->'policy'->'points');
      when 'CUSTOM_AMOUNT' then
        if jsonb_typeof(comp->'policy'->'amounts') is distinct from 'array' then raise exception 'Valores inválidos' using errcode='22023'; end if;
        if jsonb_array_length(comp->'policy'->'amounts')<>2 or jsonb_typeof(comp->'policy'->'amounts'->0) is distinct from 'string'
          or jsonb_typeof(comp->'policy'->'amounts'->1) is distinct from 'string'
          or comp->'policy'->'amounts'->>0 !~ '^(0|[1-9][0-9]{0,14})$' or comp->'policy'->'amounts'->>1 !~ '^(0|[1-9][0-9]{0,14})$'
          then raise exception 'Valores inválidos' using errcode='22023'; end if;
        a:=(comp->'policy'->'amounts'->>0)::bigint; b:=(comp->'policy'->'amounts'->>1)::bigint;
        if a+b<>amount then raise exception 'Valores não somam componente' using errcode='22023'; end if;
        policy:=policy||jsonb_build_object('amounts',comp->'policy'->'amounts');
      else raise exception 'Política inválida' using errcode='22023';
    end case;
    sign:=case when kind='DISCOUNT' then -1 else 1 end;
    shares:=private.allocate_pair(amount,a,b); shares[1]:=shares[1]*sign; shares[2]:=shares[2]*sign;
    total:=total+amount*sign;net_a:=net_a+shares[1];net_b:=net_b+shares[2];
    components:=components||jsonb_build_array(jsonb_build_object('description',btrim(comp->>'description'),'kind',kind,'cents',amount::text,
      'policy',policy,'signedCents',(amount*sign)::text,'shares',jsonb_build_array(shares[1]::text,shares[2]::text),
      'snapshot',jsonb_build_object('mode',mode,'weights',jsonb_build_array(a::text,b::text))));
  end loop;
  if total<>(p_payload->>'total')::bigint or net_a<0 or net_b<0 then raise exception 'Total ou responsabilidade líquida inválidos' using errcode='22023'; end if;
  return jsonb_build_object('description',btrim(p_payload->>'description'),'period',period,'dueDate',due,'total',total::text,
    'members',to_jsonb(people),'shares',jsonb_build_array(net_a::text,net_b::text),'incomeBasis',income,'components',components);
end;
$$;
revoke all on function private.approve_purchase(uuid,jsonb) from public,anon,authenticated;

create function private.check_obligation_totals() returns trigger
language plpgsql security invoker set search_path='' as $$
declare ids uuid[]; item uuid; obligation private.obligations; actual jsonb;
begin
  if tg_table_name='obligations' then
    ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  elsif tg_table_name='obligation_components' then
    ids:=array[case when tg_op<>'INSERT' then old.obligation_id end,case when tg_op<>'DELETE' then new.obligation_id end];
  else
    select array_agg(distinct obligation_id) into ids from private.obligation_components where id in
      (case when tg_op<>'INSERT' then old.component_id end,case when tg_op<>'DELETE' then new.component_id end);
  end if;
  for item in select distinct unnest(ids) loop
    select * into obligation from private.obligations where id=item;
    if not found then continue; end if;
    if jsonb_typeof(obligation.snapshot->'members') is distinct from 'array' then raise exception 'Snapshot inválido' using errcode='23514'; end if;
    if jsonb_array_length(obligation.snapshot->'members')<>2 or obligation.snapshot->>'total' is distinct from obligation.total_cents::text
      or obligation.snapshot->>'period' is distinct from obligation.period::text or obligation.snapshot->>'dueDate' is distinct from obligation.due_date::text
      or (select coalesce(sum(cents),0) from private.obligation_components where obligation_id=item)<>obligation.total_cents
      or (select count(*) from private.obligation_components where obligation_id=item) not between 1 and 100
      then raise exception 'Totais da obrigação inválidos' using errcode='23514'; end if;
    select jsonb_agg(snapshot order by position) into actual from private.obligation_components where obligation_id=item;
    if actual is distinct from obligation.snapshot->'components' or exists(
      select 1 from private.obligation_components c left join private.component_shares s on s.household_id=c.household_id and s.component_id=c.id
      where c.obligation_id=item group by c.id,c.cents having count(s.member_id)<>2 or coalesce(sum(s.cents),0)<>c.cents
    ) or exists(
      select 1 from private.obligation_components c where c.obligation_id=item and
        (c.snapshot->>'signedCents' is distinct from c.cents::text or c.snapshot->>'kind' is distinct from c.kind or c.snapshot->>'description' is distinct from c.description)
    ) or exists(
      select 1 from jsonb_array_elements_text(obligation.snapshot->'members') with ordinality m(member,position)
      where (select coalesce(sum(s.cents),0)::text from private.component_shares s join private.obligation_components c on c.household_id=s.household_id and c.id=s.component_id
        where c.obligation_id=item and s.member_id::text=m.member) is distinct from obligation.snapshot->'shares'->>(m.position::integer-1)
    ) or exists(
      select 1 from private.component_shares s join private.obligation_components c on c.household_id=s.household_id and c.id=s.component_id
      where c.obligation_id=item and (not (obligation.snapshot->'members' ? s.member_id::text)
        or (c.cents>0 and s.cents<0) or (c.cents<0 and s.cents>0)
        or s.cents::text is distinct from c.snapshot->'shares'->>(case when obligation.snapshot->'members'->>0=s.member_id::text then 0 else 1 end)
        or s.weight::text is distinct from c.snapshot->'snapshot'->'weights'->>(case when obligation.snapshot->'members'->>0=s.member_id::text then 0 else 1 end)
        or s.snapshot is distinct from c.snapshot->'snapshot')
    ) or exists(
      select 1 from private.component_shares s join private.obligation_components c on c.household_id=s.household_id and c.id=s.component_id
      where c.obligation_id=item group by s.member_id having sum(s.cents)<0
    ) then raise exception 'Responsabilidades ou snapshot inconsistentes' using errcode='23514'; end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.check_obligation_totals() from public,anon,authenticated;
create constraint trigger obligation_totals after insert or update or delete on private.obligations deferrable initially deferred for each row execute function private.check_obligation_totals();
create constraint trigger component_totals after insert or update or delete on private.obligation_components deferrable initially deferred for each row execute function private.check_obligation_totals();
create constraint trigger share_totals after insert or update or delete on private.component_shares deferrable initially deferred for each row execute function private.check_obligation_totals();

create function public.preview_commitment(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members; failure text; correlation uuid:=gen_random_uuid(); approved jsonb;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN'; end if;
  if failure is null then
    approved:=private.approve_purchase(actor.household_id,p_payload);
    if exists(select 1 from public.period_closures where household_id=actor.household_id and period=(approved->>'period')::date and reopened_at is null) then failure:='PERIOD_CLOSED';
    else return jsonb_build_object('ok',true,'data',approved,'version',1,'correlationId',correlation); end if;
  end if;
  return jsonb_build_object('ok',false,'code',failure,'message',case when failure='PERIOD_CLOSED' then 'Competência fechada. Registre em período aberto ou use o fluxo de reabertura.' else 'Revise os dados e a segurança da sessão.' end,'correlationId',correlation);
exception when data_exception then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, os totais e as rendas da competência.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_commitment(jsonb) from public,anon;
grant execute on function public.preview_commitment(jsonb) to authenticated;

create function public.create_commitment(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members; saved private.operation_keys; failure text; correlation uuid:=gen_random_uuid(); fingerprint text;
  approved jsonb; result jsonb; commitment_id uuid:=gen_random_uuid(); obligation_id uuid:=gen_random_uuid(); component_id uuid; comp jsonb; position integer:=0; i integer;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';
  elsif p_version is distinct from 0 then failure:='VERSION_CONFLICT'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  -- Compartilha o lock de renda/fechamento; a prévia é recalculada antes de gravar.
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='create_commitment' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  else
    approved:=private.approve_purchase(actor.household_id,p_payload);
    if exists(select 1 from public.period_closures where household_id=actor.household_id and period=(approved->>'period')::date and reopened_at is null) then failure:='PERIOD_CLOSED';
    elsif approved is distinct from p_preview then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message',case when failure='PERIOD_CLOSED' then 'Competência fechada. Registre em período aberto ou use o fluxo de reabertura.' else 'Os dados mudaram. Atualize a prévia antes de confirmar.' end,'correlationId',correlation); end if;
  insert into private.commitments(id,household_id,description) values(commitment_id,actor.household_id,approved->>'description');
  insert into private.obligations(id,household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
    values(obligation_id,actor.household_id,commitment_id,1,(approved->>'period')::date,(approved->>'dueDate')::date,(approved->>'total')::bigint,approved);
  for comp in select value from jsonb_array_elements(approved->'components') loop
    component_id:=gen_random_uuid();position:=position+1;
    insert into private.obligation_components(id,household_id,obligation_id,position,description,kind,cents,snapshot)
      values(component_id,actor.household_id,obligation_id,position,comp->>'description',comp->>'kind',(comp->>'signedCents')::bigint,comp);
    for i in 0..1 loop
      insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
        values(actor.household_id,component_id,(approved->'members'->>i)::uuid,(comp->'snapshot'->'weights'->>i)::bigint,(comp->'shares'->>i)::bigint,comp->'snapshot');
    end loop;
  end loop;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'commitment.create',obligation_id,jsonb_build_object('before',null,'after',approved),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',obligation_id),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'create_commitment',p_key,fingerprint,result);
  return result;
exception when data_exception then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, os totais e as rendas da competência.','correlationId',correlation);
end;
$$;
revoke all on function public.create_commitment(jsonb,jsonb,integer,uuid,text) from public,anon;
grant execute on function public.create_commitment(jsonb,jsonb,integer,uuid,text) to authenticated;
