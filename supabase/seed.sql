-- Identidades fictícias para testes; sem conexão bancária e sem concessão de acesso financeiro.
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
