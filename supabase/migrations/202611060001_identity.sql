create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  timezone text not null default 'America/Fortaleza' check (timezone = 'America/Fortaleza'),
  currency text not null default 'BRL' check (currency = 'BRL'),
  shared_policy_version text not null default 'shared-v1',
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.profiles (
  auth_user_id uuid primary key references auth.users(id),
  display_name text not null check (length(btrim(display_name)) between 1 and 100),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table private.allowed_identities (
  email text primary key check (email = lower(btrim(email)) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  household_id uuid not null references public.households(id),
  member_order smallint not null check (member_order in (0,1)),
  role text not null check (role in ('owner','member')),
  enabled boolean not null default true,
  unique (household_id, member_order)
);

create table public.household_members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  user_id uuid not null unique references public.profiles(auth_user_id),
  member_order smallint not null check (member_order in (0,1)),
  role text not null check (role in ('owner','member')),
  active boolean not null default true,
  shared_policy_accepted_at timestamptz,
  accepted_policy_version text,
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id,id),
  check ((shared_policy_accepted_at is null) = (accepted_policy_version is null))
);
create unique index members_active_order on public.household_members(household_id,member_order) where active;
create unique index members_one_owner on public.household_members(household_id) where active and role='owner';

create function private.initialize_household(p_id uuid, p_name text, p_email_a text, p_email_b text)
returns void language plpgsql security invoker set search_path = '' as $$
declare a text := lower(btrim(p_email_a)); b text := lower(btrim(p_email_b));
begin
  if a is null or b is null or a=b then raise exception 'Duas identidades distintas são obrigatórias' using errcode='22023'; end if;
  insert into public.households(id,name) values(p_id,p_name) on conflict(id) do nothing;
  perform 1 from public.households where id=p_id for update;
  if exists(select 1 from private.allowed_identities where household_id=p_id and
      not ((member_order=0 and email=a) or (member_order=1 and email=b))) then
    raise exception 'Inicialização não altera identidades previamente autorizadas' using errcode='22023';
  end if;
  if exists(select 1 from private.allowed_identities where email in(a,b) and household_id<>p_id) then
    raise exception 'Identidade já vinculada a outra família' using errcode='22023';
  end if;
  insert into private.allowed_identities(email,household_id,member_order,role)
    values(a,p_id,0,'owner'),(b,p_id,1,'member') on conflict(email) do nothing;
end;
$$;
revoke all on function private.initialize_household(uuid,text,text,text) from public,anon,authenticated;

create function private.before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when event->'user'->'app_metadata'->>'provider'='google'
    and exists(select 1 from private.allowed_identities where email=lower(btrim(event->'user'->>'email')) and enabled)
  then '{}'::jsonb else '{"error":{"http_code":403,"message":"Acesso não autorizado."}}'::jsonb end;
$$;
revoke all on function private.before_user_created(jsonb) from public,anon,authenticated;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.before_user_created(jsonb) to supabase_auth_admin;

create function private.link_authorized_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare identity private.allowed_identities;
begin
  if new.email_confirmed_at is null or new.raw_app_meta_data->>'provider' is distinct from 'google' then return new; end if;
  select * into identity from private.allowed_identities where email=lower(new.email) and enabled;
  if not found then return new; end if;
  perform 1 from public.households where id=identity.household_id for update;
  insert into public.profiles(auth_user_id,display_name)
    values(new.id,left(coalesce(nullif(new.raw_user_meta_data->>'name',''),'Integrante'),100)) on conflict do nothing;
  insert into public.household_members(household_id,user_id,member_order,role)
    values(identity.household_id,new.id,identity.member_order,identity.role) on conflict(user_id) do nothing;
  return new;
end;
$$;
revoke all on function private.link_authorized_user() from public,anon,authenticated;
create trigger link_authorized_user after insert or update of email_confirmed_at on auth.users
  for each row execute function private.link_authorized_user();

create function private.is_member(p_household uuid, p_require_aal2 boolean default true)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    join auth.users u on u.id=m.user_id
    join private.allowed_identities a on a.household_id=m.household_id and a.email=lower(u.email) and a.enabled
    where m.household_id=p_household and m.user_id=(select auth.uid()) and m.active
      and u.email_confirmed_at is not null
      and (not p_require_aal2 or (select auth.jwt()->>'aal')='aal2')
  );
$$;
revoke all on function private.is_member(uuid,boolean) from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.is_member(uuid,boolean) to authenticated;

alter table public.households enable row level security;
alter table public.profiles enable row level security;
alter table public.household_members enable row level security;
revoke all on public.households, public.profiles, public.household_members from anon,authenticated;
grant select on public.households, public.profiles, public.household_members to authenticated;
create policy household_onboarding on public.households for select to authenticated using (private.is_member(id,false));
create policy member_onboarding on public.household_members for select to authenticated
  using (user_id=(select auth.uid()) or private.is_member(household_id,true));
create policy profile_access on public.profiles for select to authenticated using (
  auth_user_id=(select auth.uid()) or exists(select 1 from public.household_members m where m.user_id=auth_user_id and private.is_member(m.household_id,true))
);
create view public.my_membership with (security_invoker=true) as
  select m.household_id, m.id as member_id, m.user_id, m.role, m.member_order, m.active,
    m.shared_policy_accepted_at, m.accepted_policy_version, m.version, p.display_name, h.shared_policy_version
  from public.household_members m join public.profiles p on p.auth_user_id=m.user_id
  join public.households h on h.id=m.household_id where m.user_id=(select auth.uid()) and m.active;
grant select on public.my_membership to authenticated;
revoke all on public.my_membership from anon;

create function public.accept_shared_policy(p_version integer)
returns void language plpgsql security definer set search_path = '' as $$
declare member public.household_members;
begin
  select * into member from public.household_members where user_id=(select auth.uid()) and active for update;
  if not found or not private.is_member(member.household_id,false) then raise exception 'Acesso não autorizado' using errcode='42501'; end if;
  if member.version<>p_version then raise exception 'Registro alterado; recarregue' using errcode='40001'; end if;
  update public.household_members set shared_policy_accepted_at=now(),
    accepted_policy_version=(select shared_policy_version from public.households where id=member.household_id),
    version=version+1,updated_at=now() where id=member.id;
end;
$$;
revoke all on function public.accept_shared_policy(integer) from public,anon;
grant execute on function public.accept_shared_policy(integer) to authenticated;
