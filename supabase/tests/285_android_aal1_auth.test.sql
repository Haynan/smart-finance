begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

-- 1. Autocadastro público por e-mail permanece bloqueado (Opção A: provisionamento administrativo)
select is(
  private.before_user_created('{"user":{"email":"a@example.test","app_metadata":{"provider":"email"}}}'::jsonb)->'error'->>'http_code',
  '403',
  'Autocadastro público por e-mail continua bloqueado'
);
select is(
  private.before_user_created('{"user":{"email":"a@example.test","app_metadata":{"provider":"google"}}}'::jsonb),
  '{}'::jsonb,
  'Google autorizado na allowlist pode continuar'
);

-- 2. Trigger link_authorized_user vincula usuário email provisionado administrativamente na allowlist
select private.initialize_household(
  '33333333-3333-4333-8333-333333333333',
  'Família Email Admin',
  'admin-a@example.test',
  'admin-b@example.test'
);
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new
) values (
  '00000000-0000-0000-0000-000000000000',
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  'authenticated', 'authenticated', 'admin-a@example.test',
  extensions.crypt('synthetic-local-only', extensions.gen_salt('bf')),
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{"name":"Admin A"}'::jsonb,
  now(), now(), '', '', '', ''
);
select is(
  (select count(*)::int from public.household_members where user_id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' and active),
  1,
  'Usuário email provisionado administrativamente é vinculado automaticamente à família'
);

-- 3. Bucket privado financial-evidence garantido no Storage
select is(
  (select count(*)::int from storage.buckets where id = 'financial-evidence' and public = false and file_size_limit = 5242880),
  1,
  'Bucket privado financial-evidence (5 MiB) configurado no Storage'
);

-- 4. Integrante A em sessão AAL1 (sem MFA) opera todo o fluxo financeiro normalmente
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal1","role":"authenticated"}',true);
set local role authenticated;

select lives_ok(
  $$select public.accept_shared_policy((select version from public.my_membership limit 1))$$,
  'AAL1 aceita política de visibilidade compartilhada'
);
select is(
  public.save_onboarding('Casa Sem MFA', null, null, null, 'ready', 0, '90000000-0000-4000-8000-000000000001')->>'ok',
  'true',
  'AAL1 conclui onboarding sem MFA_REQUIRED'
);
select is(
  public.create_manual_account(
    jsonb_build_object(
      'name','Conta AAL1',
      'type','BANK',
      'ownership','INDIVIDUAL',
      'ownerId',(select member_id from public.my_membership limit 1),
      'currency','BRL',
      'balanceCents','150000'
    ),
    0,
    '90000000-0000-4000-8000-000000000002',
    'Conta de teste em AAL1'
  )->>'ok',
  'true',
  'AAL1 cria conta manual sem MFA_REQUIRED'
);
select is(
  (select count(*)::int from public.accounts_read where name = 'Conta AAL1'),
  1,
  'AAL1 lê accounts_read da própria família'
);
select is(
  public.record_manual_entry(
    jsonb_build_object(
      'accountId',(select id from public.accounts_read where name = 'Conta AAL1' limit 1),
      'date','2026-12-01',
      'description','Mercado AAL1',
      'cents','25000',
      'direction','OUT',
      'economicType','EXPENSE',
      'categoryId',null,
      'payerId',(select member_id from public.my_membership limit 1),
      'operatorId',(select member_id from public.my_membership limit 1),
      'obligationId',null
    ),
    0,
    '90000000-0000-4000-8000-000000000003',
    'Lançamento manual em AAL1'
  )->>'ok',
  'true',
  'AAL1 registra lançamento manual sem MFA_REQUIRED'
);
select is(
  (select count(*)::int from public.review_transactions_read where description = 'Mercado AAL1'),
  1,
  'AAL1 lê review_transactions_read da própria família'
);
select is(
  public.reserve_financial_export(
    jsonb_build_object('dataset','TRANSACTIONS','from','2026-12-01','to','2026-12-01'),
    null
  )->>'ok',
  'true',
  'AAL1 reserva exportação CSV sem MFA_REQUIRED'
);

-- 5. Isolamento entre famílias permanece íntegro em AAL1
select set_config('request.jwt.claims','{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","aal":"aal1","role":"authenticated"}',true);
select is(
  (select count(*)::int from public.accounts_read where name = 'Conta AAL1'),
  0,
  'Família externa em AAL1 não enxerga contas da família A'
);

reset role;
select * from finish();
rollback;
