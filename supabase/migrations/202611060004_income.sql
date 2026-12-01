create function private.financial_member(p_household uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.is_member(p_household) and exists(
    select 1 from public.household_members m join public.households h on h.id=m.household_id
    where m.household_id=p_household and m.user_id=(select auth.uid()) and m.active
      and m.shared_policy_accepted_at is not null and m.accepted_policy_version=h.shared_policy_version
  );
$$;
revoke all on function private.financial_member(uuid) from public,anon;
grant execute on function private.financial_member(uuid) to authenticated;

alter policy audit_read on public.audit_events using (
  private.is_member(household_id) and
  (action in ('household.rename','sharing.accept') or private.financial_member(household_id))
);

-- Só a view com centavos textuais é exposta no REST; a tabela mantém RLS em schema não exposto.
create table private.income_periods (
  id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id), member_id uuid not null,
  period date not null check(extract(day from period)=1 and period between '0001-01-01'::date and '9999-12-01'::date),
  cents bigint not null check(cents between 0 and 999999999999999), confirmed boolean not null default false,
  version integer not null default 1 check(version>0), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(household_id,member_id,period), unique(household_id,id),
  foreign key(household_id,member_id) references public.household_members(household_id,id)
);
alter table private.income_periods enable row level security;
revoke all on private.income_periods from public,anon,authenticated;
grant select on private.income_periods to authenticated;
create policy income_read on private.income_periods for select to authenticated using(private.financial_member(household_id));
create view public.income_periods_read with(security_invoker=true) as
  select id,household_id,member_id,period,cents::text as cents,confirmed,version,created_at,updated_at from private.income_periods;
revoke all on public.income_periods_read from public,anon,authenticated;
grant select on public.income_periods_read to authenticated;

-- Marcador mínimo para proteger a renda fechada; comando/checklist de fechamento pertence à US-10-03.
create table public.period_closures (
  id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id),
  period date not null check(extract(day from period)=1 and period between '0001-01-01'::date and '9999-12-01'::date),
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'), closed_at timestamptz not null default now(), reopened_at timestamptz,
  version integer not null default 1 check(version>0), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(household_id,period)
);
alter table public.period_closures enable row level security;
revoke all on public.period_closures from public,anon,authenticated;
grant select on public.period_closures to authenticated;
create policy closure_read on public.period_closures for select to authenticated using(private.financial_member(household_id));

create function private.income_basis(p_household uuid,p_period date,p_projection boolean default false) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare amounts text[]; versions integer[]; members uuid[]; previous date; result jsonb;
begin
  select array_agg(case when i.confirmed then i.cents::text end order by m.member_order),
    array_agg(case when i.confirmed then i.version end order by m.member_order),array_agg(m.id order by m.member_order)
    into amounts,versions,members from public.household_members m left join private.income_periods i
      on i.household_id=m.household_id and i.member_id=m.id and i.period=p_period
    where m.household_id=p_household and m.active;
  if cardinality(members)=2 and amounts[1] is not null and amounts[2] is not null then
    if amounts[1]::bigint+amounts[2]::bigint=0 then return jsonb_build_object('status','unavailable','period',p_period,'sourcePeriod',p_period,'reason','ZERO'); end if;
    return jsonb_build_object('status','confirmed','period',p_period,'sourcePeriod',p_period,'weights',to_jsonb(amounts),'versions',to_jsonb(versions),'members',to_jsonb(members));
  end if;
  if cardinality(members)=2 and p_projection then
    select i.period into previous from private.income_periods i join public.household_members m on m.household_id=i.household_id and m.id=i.member_id
      where i.household_id=p_household and m.active and i.confirmed and i.period<p_period
      group by i.period having count(*)=2 order by i.period desc limit 1;
    if previous is not null then
      result:=private.income_basis(p_household,previous,false);
      result:=jsonb_set(result,'{period}',to_jsonb(p_period::text));
      if result->>'status'='confirmed' then result:=jsonb_set(result,'{status}','"projection"'::jsonb); end if;
      return result;
    end if;
  end if;
  return jsonb_build_object('status','unavailable','period',p_period,'sourcePeriod',null,'reason','MISSING');
end;
$$;
revoke all on function private.income_basis(uuid,date,boolean) from public,anon,authenticated;

create function public.read_income_basis(p_period date,p_projection boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare member public.household_members;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.financial_member(member.household_id) then raise exception 'Acesso não autorizado' using errcode='42501'; end if;
  if p_period is null or extract(day from p_period)<>1 or p_period not between '0001-01-01'::date and '9999-12-01'::date then raise exception 'Competência inválida' using errcode='22023'; end if;
  return private.income_basis(member.household_id,p_period,p_projection);
end;
$$;
revoke all on function public.read_income_basis(date,boolean) from public,anon;
grant execute on function public.read_income_basis(date,boolean) to authenticated;

create function public.set_income_period(p_member uuid,p_period date,p_cents text,p_version integer,p_key uuid,p_reason text,p_confirmed boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member public.household_members; target public.household_members; income private.income_periods; saved private.operation_keys;
  correlation uuid:=gen_random_uuid(); fingerprint text; failure text; result jsonb; new_id uuid;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(member.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(member.household_id) then failure:='FORBIDDEN';
  elsif p_confirmed is distinct from true or p_period is null or extract(day from p_period)<>1
    or p_period not between '0001-01-01'::date and '9999-12-01'::date or p_member is null
    or p_cents is null or p_cents !~ '^(0|[1-9][0-9]{0,14})$' or p_version is null or p_version<0 or p_key is null
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then failure:='VALIDATION_ERROR'; end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  select * into target from public.household_members where id=p_member and household_id=member.household_id and active;
  if not found then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Integrante indisponível.','correlationId',correlation); end if;
  -- Renda e fechamento compartilham o lock da família; nenhuma chamada externa na transação.
  perform 1 from public.households where id=member.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_member,p_period,p_cents,p_version,p_reason,p_confirmed)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=member.household_id and actor_id=member.id and operation='set_income_period' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  elsif exists(select 1 from public.period_closures where household_id=member.household_id and period=p_period and reopened_at is null) then failure:='PERIOD_CLOSED';
  else
    select * into income from private.income_periods where household_id=member.household_id and member_id=p_member and period=p_period;
    if coalesce(income.version,0)<>p_version then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message',case when failure='PERIOD_CLOSED' then 'Competência fechada; preserve o histórico e registre o ajuste em período aberto.' else 'Recarregue os dados antes de confirmar novamente.' end,'correlationId',correlation); end if;
  insert into private.income_periods(household_id,member_id,period,cents,confirmed,version)
    values(member.household_id,p_member,p_period,p_cents::bigint,true,coalesce(income.version,0)+1)
    on conflict(household_id,member_id,period) do update set cents=excluded.cents,confirmed=true,version=excluded.version,updated_at=now() returning id into new_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(member.household_id,member.id,'income.confirm',new_id,jsonb_build_object('before',jsonb_build_object('cents',income.cents::text,'confirmed',income.confirmed,'version',income.version),
      'after',jsonb_build_object('memberId',p_member,'period',p_period,'cents',p_cents,'confirmed',true,'version',coalesce(income.version,0)+1)),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('memberId',p_member,'period',p_period,'cents',p_cents,'confirmed',true),'version',coalesce(income.version,0)+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(member.household_id,member.id,'set_income_period',p_key,fingerprint,result);
  return result;
end;
$$;
revoke all on function public.set_income_period(uuid,date,text,integer,uuid,text,boolean) from public,anon;
grant execute on function public.set_income_period(uuid,date,text,integer,uuid,text,boolean) to authenticated;
