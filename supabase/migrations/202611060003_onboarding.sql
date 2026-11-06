create table public.onboarding_progress (
  member_id uuid primary key,
  household_id uuid not null,
  step text not null check(step in ('profile','income','cutoff','integrations','ready')),
  income_cents bigint check(income_cents between 0 and 999999999999999),
  income_period date check(extract(day from income_period)=1),
  cutoff date,
  version integer not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check((income_cents is null)=(income_period is null)),
  foreign key(household_id,member_id) references public.household_members(household_id,id)
);
alter table public.onboarding_progress enable row level security;
revoke all on public.onboarding_progress from public,anon,authenticated;
grant select on public.onboarding_progress to authenticated;
create policy onboarding_own on public.onboarding_progress for select to authenticated using(
  private.is_member(household_id) and member_id in(select id from public.household_members where user_id=(select auth.uid()) and active)
);
create view public.my_onboarding with(security_invoker=true) as
  select member_id,household_id,step,income_cents::text as income_cents,income_period,cutoff,version,updated_at from public.onboarding_progress;
revoke all on public.my_onboarding from public,anon,authenticated;
grant select on public.my_onboarding to authenticated;

create function public.save_onboarding(p_name text,p_income text default null,p_period date default null,p_cutoff date default null,p_step text default null,p_version integer default null,p_key uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member public.household_members;
  draft public.onboarding_progress;
  saved private.operation_keys;
  correlation uuid:=gen_random_uuid();
  fingerprint text;
  previous_name text;
  failure text;
  result jsonb;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active for update;
  if not found or not private.is_member(member.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif member.shared_policy_accepted_at is null or member.accepted_policy_version is distinct from (select shared_policy_version from public.households where id=member.household_id) then failure:='FORBIDDEN';
  elsif p_name is null or length(btrim(p_name)) not between 1 and 100 or p_key is null or p_version is null or p_version<0
    or p_step is null or p_step not in('profile','income','cutoff','integrations','ready')
    or (p_income is null)<>(p_period is null)
    or (p_income is not null and (p_income !~ '^[0-9]{1,15}$'))
    or (p_period is not null and (extract(day from p_period)<>1 or p_period<'0001-01-01'::date or p_period>'9999-12-01'::date))
    or (p_cutoff is not null and (p_cutoff<'0001-01-01'::date or p_cutoff>'9999-12-31'::date)) then failure:='VALIDATION_ERROR';
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation); end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_name,p_income,p_period,p_cutoff,p_step,p_version)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=member.household_id and actor_id=member.id and operation='save_onboarding' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    failure:='IDEMPOTENCY_CONFLICT';
  else
    select * into draft from public.onboarding_progress where member_id=member.id;
    if coalesce(draft.version,0)<>p_version then failure:='VERSION_CONFLICT'; end if;
  end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Recarregue para retomar a preparação atual.','correlationId',correlation); end if;
  select display_name into previous_name from public.profiles where auth_user_id=member.user_id;
  update public.profiles set display_name=btrim(p_name),version=version+1,updated_at=now() where auth_user_id=member.user_id;
  insert into public.onboarding_progress(member_id,household_id,step,income_cents,income_period,cutoff,version)
    values(member.id,member.household_id,p_step,p_income::bigint,p_period,p_cutoff,coalesce(draft.version,0)+1)
    on conflict(member_id) do update set step=excluded.step,income_cents=excluded.income_cents,income_period=excluded.income_period,cutoff=excluded.cutoff,version=excluded.version,updated_at=now();
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(member.household_id,member.id,'onboarding.save',member.id,jsonb_build_object(
      'before',jsonb_build_object('name',previous_name,'step',draft.step,'income_cents',draft.income_cents::text,'income_period',draft.income_period,'cutoff',draft.cutoff),
      'after',jsonb_build_object('name',btrim(p_name),'step',p_step,'income_cents',p_income,'income_period',p_period,'cutoff',p_cutoff,'draft',true)
    ),'Salvar preparação pessoal; sem efeito financeiro',correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('name',btrim(p_name)),'version',coalesce(draft.version,0)+1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(member.household_id,member.id,'save_onboarding',p_key,fingerprint,result);
  return result;
end;
$$;
revoke all on function public.save_onboarding(text,text,date,date,text,integer,uuid) from public,anon;
grant execute on function public.save_onboarding(text,text,date,date,text,integer,uuid) to authenticated;
