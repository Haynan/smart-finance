-- Identidades fictícias para testes; nenhuma conta pessoal.
select private.initialize_household('11111111-1111-4111-8111-111111111111','Família de demonstração','a@example.test','b@example.test');
select private.initialize_household('22222222-2222-4222-8222-222222222222','Família externa de teste','externo@example.test','externob@example.test');
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new
)
select
  '00000000-0000-0000-0000-000000000000'::uuid, id::uuid,
  'authenticated', 'authenticated', email,
  extensions.crypt('synthetic-local-only', extensions.gen_salt('bf')),
  '2026-11-06 12:00:00+00'::timestamptz,
  '{"provider":"email","providers":["email"]}'::jsonb,
  jsonb_build_object('name', name),
  '2026-11-06 12:00:00+00'::timestamptz, '2026-11-06 12:00:00+00'::timestamptz,
  '', '', '', ''
from (values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@example.test', 'Integrante A'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@example.test', 'Integrante B'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'externo@example.test', 'Integrante externo')
) as fixture(id, email, name)
on conflict (id) do nothing;

-- Fixture administrativa local; não é uma jornada pública de cadastro.
insert into public.profiles(auth_user_id,display_name)
select u.id,u.raw_user_meta_data->>'name' from auth.users u join private.allowed_identities a on a.email=u.email
on conflict do nothing;
insert into public.household_members(household_id,user_id,member_order,role)
select a.household_id,u.id,a.member_order,a.role from auth.users u join private.allowed_identities a on a.email=u.email
on conflict(user_id) do nothing;
