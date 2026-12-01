# Design — Integração Completa Android + Backend Supabase em Monorepo (Sem MFA, Docker Local)

**Data:** 01/12/2026  
**Escopo:** Unificar o aplicativo Android nativo (`:app`, Kotlin + Jetpack Compose) e o backend Supabase completo (`supabase/`: 53 migrações originais + migração `0054` + 3 Edge Functions Deno + seed + testes `pgTAP`) em um único repositório (`smart-finance`), remover a exigência de MFA TOTP (`aal2`) em favor da segurança nativa do Android (biometria/PIN + Keystore AES-256-GCM + `FLAG_SECURE`), e validar toda a integração ponta a ponta contra o Supabase oficial rodando em Docker.

---

## 1. Intenção e Motivação

O aplicativo **Finanças do Casal** é de uso privado exclusivo de um casal (dois celulares, distribuição direta por APK fora da Google Play Store). Anteriormente, o backend `supabase/` havia sido separado na tag `archive/web-v1-final` e mantinha a obrigatoriedade de MFA TOTP (`aal2`) herdada da versão web.

O proprietário decidiu:
1. **Manter app Android e backend Supabase em um único repositório conectado** (`smart-finance`), preservando o repositório livre de qualquer código legado web/Next.js/Vercel.
2. **Remover o MFA TOTP (`aal2`)** tanto do aplicativo Android quanto das travas SQL, apoiando a proteção local na **biometria/PIN padrão do Android (`BiometricPrompt`)**, **Keystore AES-256-GCM**, **`FLAG_SECURE`**, allowlist de e-mails do casal (`private.allowed_identities`) e RLS por `household_id`.
3. **Executar e validar tudo contra uma instância real do Supabase em Docker primeiro**, deixando o sistema pronto para testes em emulador/dispositivo físico e, posteriormente, apontamento para Supabase Cloud.

---

## 2. Objetivos, Não-Objetivos e Anti-Objetivos

### Objetivos
- Restaurar `supabase/` (`config.toml`, `seed.sql`, 53 migrações originais `202611060001..202611190053`, 99 testes `pgTAP`) a partir de `archive/web-v1-final` diretamente na raiz deste repositório.
- Adicionar a migração incremental `supabase/migrations/202612010054_android_aal1_auth.sql` para:
  - Remover a obrigatoriedade de `aal2` / `MFA_REQUIRED` em `private.is_member`, `private.connection_actor`, `private.duplicate_actor` e nas funções RPC das migrações `0002`–`0019` e `0043` que checam `auth.jwt()->>'aal'`, mantendo integralmente `auth.uid()`, `email_confirmed_at`, allowlist `private.allowed_identities`, `household_members.active`, aceite da política compartilhada, RLS, CAS (`version`) e auditoria append-only.
  - Manter `private.before_user_created` bloqueando autocadastro público por e-mail (aceitando JIT apenas `google` na allowlist) e atualizar `private.link_authorized_user` para vincular contas `email` provisionadas administrativamente (Dashboard / `seed.sql`) e contas `google` da allowlist.
- Configurar `supabase/config.toml` para Android + Docker local: `[auth.mfa.totp] enroll_enabled = false, verify_enabled = false`, `[auth.email] enabled = true, enable_signup = false` (contas por e-mail provisionadas apenas pelo administrador — Opção A escolhida pelo proprietário), `[edge_runtime] enabled = true`, `additional_redirect_urls = ["financasdocasal://auth/callback"]`, bucket privado `financial-evidence` (`5MiB`).
- Implementar as **3 Supabase Edge Functions Deno** em `supabase/functions/`:
  - `_shared/auth.ts`: validação de JWT do usuário autenticado (sem exigir `aal2`) via `SUPABASE_ANON_KEY`, verificação de vínculo ativo e criação de cliente `service_role` apenas no servidor.
  - `import-gateway/index.ts`: ações `PREVIEW`, `COMMIT`, `PREVIEW_UNDO`, `UNDO` conectando `preview_file_import_batch`, `commit_file_import_batch`, `preview_undo_file_import` e `undo_file_import` (blocos de 200 linhas, manifest completo compatível com `private.validate_file_manifest`).
  - `evidence-gateway/index.ts`: ações `PREPARE`, `CONFIRM`, `DOWNLOAD_TICKET`, `DELETE` integrando `reserve_financial_evidence`, upload assinado no bucket `financial-evidence`, validação de magic bytes/tamanho/SHA-256 no servidor, `finalize_financial_evidence`, download temporário (`Cache-Control: private, no-store`) e exclusão auditada.
  - `export-gateway/index.ts`: normalização dos filtros (`dataset`, `from`, `to`, `origin`, `status`, `cursor`), execução de `reserve_financial_export` (com JWT do usuário) seguido de `read_reserved_financial_export` (`service_role`), retornando linhas paginadas (50/página), `nextCursor`, `columns` e `sha256`.
- Remover completamente o fluxo de MFA TOTP do app Android:
  - Remover `MfaScreen`, `TotpEnrollment`, `MFA_ENROLL_REQUIRED`, `MFA_CHALLENGE_REQUIRED`, `enrollTotp`, `verifyTotp`, `requireMfaChallenge` e tratamento de `onMfaRequired` no `SupabaseGateway`.
  - Após login (E-mail/Senha ou Google PKCE), chamar `refreshMembershipGate()` imediatamente (fail-closed: se `shared_policy_accepted_at` for nulo/versão divergente → `ONBOARDING_REQUIRED`; se aceito → `READY`).
  - Manter e reforçar a proteção local nativa do Android: biometria/PIN (`BiometricPrompt` com `BIOMETRIC_STRONG or DEVICE_CREDENTIAL`, bloqueio ao ir para background `ON_STOP` quando ativo, fail-closed quando não há bloqueio de tela), sessão cifrada em `AndroidKeyStore` (AES-256-GCM) e `FLAG_SECURE`.
- Alinhar todos os contratos reais entre o cliente Kotlin (`AuthRepository`, `SupabaseGateway`, os 7 repositórios e DTOs) e as respostas reais do PostgREST/RPCs/Edge Functions no Supabase Docker (ex.: `TransactionsRepository` enviando manifest compatível com `0016`, `SettlementReportsRepository` e `ReconciliationRepository` batendo exatamente nos envelopes das funções reais).
- Executar validação real em **Docker (`supabase start`)**:
  - Aplicar todas as 54 migrações + `seed.sql` em PostgreSQL 17 limpo.
  - Atualizar os testes `pgTAP` que testavam bloqueio de `aal1`/`MFA_REQUIRED` para refletir o contrato sem MFA (mantendo 100% dos testes de isolamento entre famílias, allowlist, RLS e regras financeiras `FIN-01..60` passando).
  - Criar e executar uma **suíte de testes de integração reais Kotlin → Supabase Docker (`SupabaseDockerIntegrationTest`)** acionável quando `SUPABASE_LIVE_TEST_URL` / `http://127.0.0.1:54321` estiver ativo, exercitando ponta a ponta: login e-mail/senha (`a@example.test`), bloqueio de usuário externo (isolamento), `accept_shared_policy` + `save_onboarding`, criação de conta, lançamento manual (`record_manual_entry`), leitura das views `accounts_read` / `review_transactions_read`, importação CSV + undo via `import-gateway`, upload/validação/exclusão de comprovante PDF via `evidence-gateway`, leitura de acerto/relatório e exportação CSV com SHA-256 via `export-gateway`.
- Configurar `local.properties.example` com instruções claras para Docker local (`10.0.2.2:54321` no emulador / `127.0.0.1:54321` via `adb reverse`) e atualizar `AGENTS.md`, `PRD_FINANCAS_DO_CASAL.md`, `README.md`, `docs/SUPABASE_CONTRATO.md`, `docs/DECISOES.md`, `docs/OPERACAO.md`, `docs/PROGRESSO.md`, `docs/VALIDACAO.md` e `.github/workflows/ci.yml`.

### Não-Objetivos
- Deploy ou vinculação em projeto Supabase Cloud nesta rodada (fica pronto a 1 comando `supabase link && supabase db push && supabase functions deploy` para a próxima etapa).
- Testes em emulador Android / aparelho físico nesta rodada (próxima etapa após o backend Docker estar conectado e verde).
- Reintroduzir qualquer código web (Next.js, React, Playwright, Vitest, Vercel) ou worker Pluggy.
- Publicação em Google Play Store ou assinatura de produção com keystore real.

### Anti-Objetivos (o que seria falha mesmo se compilasse)
- Expor `SUPABASE_SERVICE_ROLE_KEY` em qualquer arquivo Kotlin, `BuildConfig`, `local.properties`, log ou APK.
- Quebrar isolamento entre famílias (`household_id`), allowlist (`private.allowed_identities`), regras financeiras `FIN-01..60`, CAS (`version`) ou trilha de auditoria append-only ao remover o MFA.
- Deixar testes de integração contra Docker apenas "no papel" sem executá-los de verdade contra o container rodando nesta máquina.
- Quebrar os 44 testes unitários/Robolectric existentes, Android Lint ou os builds `assembleDebug` / `assembleRelease`.

---

## 3. Restrições

- **Stack Android preservada (Nov/2026):** JDK 21 LTS, Gradle 9.9.2, AGP 9.5.3 (Kotlin nativo), Kotlin 2.4.21, Android SDK 37.2 (`minSdk = 26`, `targetSdk = 37`), Jetpack Compose BOM `2026.11.01`, Ktor `3.6.2`, `supabase-kt 3.9.0`.
- **Ponytail `full`:** módulo único `:app`, DI manual (`AppContainer`), sem Room espelhando PostgreSQL, Edge Functions finas sem frameworks externos (apenas `Deno.serve` + `@supabase/supabase-js` via `jsr:`/`npm:`).
- **Dados exclusivamente sintéticos** (`a@example.test`, `b@example.test`, `externo@example.test`, cenários `E01`–`E06`).
- **Segredos:** `local.properties` (gitignored) recebe apenas `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` (públicos). A chave `service_role` existe exclusivamente dentro das variáveis de ambiente do runtime Docker/Supabase das Edge Functions.
- **Git:** trabalhar em branch `codex/supabase-monorepo-integration` (ou conforme aprovação), sem push/merge automático sem autorização.

---

## 4. Abordagens Consideradas

| Abordagem | Descrição | Trade-offs | Decisão |
|---|---|---|---|
| **Abordagem 1 (Escolhida)** | Restaurar `supabase/` (53 migrações + `seed.sql` + `pgTAP`), adicionar migração `0054` removendo MFA/`aal2` e liberando `email`+`google`, implementar 3 Edge Functions Deno (`import-gateway`, `evidence-gateway`, `export-gateway`) e remover MFA do Android mantendo biometria nativa. | 3 arquivos Deno finos para manter/publicar no futuro, porém preserva as 53 migrações originais intactas e reaproveita os contratos dos repositórios Android com mínimo retrabalho. | **Escolhida pelo proprietário** |
| **Abordagem 2 (Descartada)** | Migração `0054` convertendo importação OFX/CSV e exportação CSV em RPCs SQL `authenticated` diretas, mantendo apenas 1 Edge Function (`evidence-gateway`). | Menos 2 funções Deno no deploy futuro, mas obrigaria reescrever `TransactionsRepository`, `SettlementReportsRepository` e seus testes de contrato, além de duplicar validação de admissão SQL. | Descartada |

---

## 5. Arquitetura e Fluxos Conectados

```text
APK Android (:app — Kotlin + Compose + BiometricPrompt + Keystore AES-GCM)
    │
    │  Authorization: Bearer <JWT aal1> + apikey: <publishable/anon key>
    │  (Zero service_role no APK; localhost 10.0.2.2:54321 no emulador / 127.0.0.1:54321 via adb reverse)
    ▼
Supabase (supabase/ neste mesmo repositório — Docker local agora, Cloud depois)
    ├── GoTrue Auth (E-mail/Senha + Google PKCE; MFA TOTP desativado; hook before_user_created allowlist)
    ├── PostgreSQL 17 + PostgREST (53 migrações + 0054_android_aal1_auth.sql; RLS por household_id)
    │     ├── Views public.*_read (security_invoker = true)
    │     └── RPCs transacionais public.* (CAS version + p_key + audit_events)
    ├── Storage privado (bucket financial-evidence, limite 5 MiB)
    └── Edge Runtime Deno (supabase/functions/)
          ├── _shared/auth.ts      (valida JWT + membership ativo; cria client service_role no servidor)
          ├── import-gateway       (OFX/CSV PREVIEW, COMMIT, PREVIEW_UNDO, UNDO → 0016)
          ├── evidence-gateway     (PREPARE, CONFIRM, DOWNLOAD_TICKET, DELETE → 0036 + Storage)
          └── export-gateway       (reserve_financial_export + read_reserved_financial_export → 0048/0052)
```

### 5.1 Fluxo de Autenticação Simplificado (Sem MFA)
1. **Abertura do app:** aguarda `preferences.first()`; se existir sessão persistida no Keystore, restaura para `READY` (com `biometricLocked = preferences.biometricEnabled`) e revalida `refreshMembershipGate()`. Se a biometria estiver habilitada, exige `BiometricPrompt` (fail-closed) antes de revelar qualquer tela financeira.
2. **Login (E-mail/Senha ou Google PKCE):**
   - `POST /auth/v1/token?grant_type=password` (ou `grant_type=pkce` no callback `financasdocasal://auth/callback`).
   - Salva sessão cifrada no `KeystoreSessionStorage` e chama `refreshMembershipGate()` imediatamente.
   - Se `shared_policy_accepted_at` for nulo ou `accepted_policy_version != shared_policy_version` → `AuthGateState.ONBOARDING_REQUIRED`.
   - Se aceito → `AuthGateState.READY` (acesso direto ao app).
   - Se `my_membership` retornar vazio ou erro → fail-closed (`UNAUTHENTICATED` com erro claro; nunca entra no app).
3. **Biometria padrão do Android:**
   - `UserPreferences.biometricEnabled` pode iniciar em `false` em testes/Demo e ser ativável nas Configurações (ou ativada por padrão em sessões reais? **Decisão do construtor:** manter padrão `true` quando o dispositivo possuir bloqueio/biometria configurado ou `false` inicial para não travar o primeiro login no emulador sem PIN — manter `biometricEnabled` configurável nas Configurações e ativado automaticamente apenas quando habilitado pelo usuário, mantendo bloqueio `ON_STOP` e fail-closed no gate biométrico; o usuário pode ajustar se quiser ligado por padrão).
4. **Logout / HTTP 401:** limpa Keystore sincronamente (`.commit()`), reseta preferências sensíveis no DataStore, limpa todos os ViewModels e estado transitório da `MainActivity`.

### 5.2 Migração `202612010054_android_aal1_auth.sql`
- Mantém `private.before_user_created(jsonb)` bloqueando `/auth/v1/signup` público por e-mail (aceitando criação JIT apenas para `provider = 'google'` em `private.allowed_identities`), combinado com `[auth.email] enable_signup = false` no `config.toml` (e no Supabase Cloud).
- Atualiza `private.link_authorized_user()` para vincular contas `email` criadas administrativamente (Dashboard / `seed.sql`) e contas `google` da allowlist (`private.allowed_identities` com `enabled = true`). `LoginScreen` permanece enxuto (apenas login, sem tela de autocadastro/redefinição, com rótulo `"Senha"`).
- Atualiza `private.is_member(uuid, boolean)` para não exigir `auth.jwt()->>'aal' = 'aal2'` (continua exigindo `auth.uid()`, `m.active`, `u.email_confirmed_at is not null` e `a.enabled`).
- Atualiza `private.connection_actor(uuid, text, text)` e `private.duplicate_actor()` para aceitarem sessão autenticada (`aal1` ou `aal2`), exigindo vínculo ativo + política aceita + allowlist.
- Recria (`create or replace function`) as funções das migrações `0002`, `0003`, `0004`, `0005`, `0006`, `0008`, `0009`, `0010`, `0017`, `0018`, `0019`, `0020` e `0043` removendo apenas o `elsif (select auth.jwt()->>'aal') is distinct from 'aal2'` (mantendo assinaturas, validações, RLS, CAS e grants idênticos).
- Garante a existência do bucket privado `financial-evidence` em `storage.buckets` (`public = false`, `file_size_limit = 5242880`, MIME `application/pdf`, `image/jpeg`, `image/png`) caso ainda não esteja semeado.

### 5.3 Contratos Reais das 3 Edge Functions (`supabase/functions/`)
- **`import-gateway`:** recebe o payload do `TransactionsRepository` (`PREVIEW`, `COMMIT`, `PREVIEW_UNDO`, `UNDO`), valida o JWT do chamador via `supabaseAuth.auth.getUser()`, verifica `private.allowed_identities`/`household_members` (delegado a `private.connection_actor` na RPC `0016` passando `p_actor_user_id = user.id` e `p_session_aal = 'aal1'`), monta o `p_payload` exato esperado por `private.validate_file_manifest` (`accountId`, `accountVersion`, `format`, `fileHash`, `fileBytes`, `totalRows`, `startOrdinal`, `mappingHash`, `currency`, `options`, `rows`) e retorna o envelope `CommandResult` exato da RPC SQL.
- **`evidence-gateway`:**
  - `PREPARE`: chama `public.reserve_financial_evidence(p_payload, p_key)` usando o cliente autenticado do usuário, gera signed upload URL no bucket privado `financial-evidence` usando `service_role` e retorna `{ ok: true, data: { id, version, path, storagePath, uploadUrl, mimeType }, version, correlationId }`.
  - `CONFIRM`: baixa os bytes do objeto em `financial-evidence` via `service_role`, valida magic bytes reais (PDF/JPEG/PNG), tamanho (1..5 MiB) e calcula `SHA-256` em WebCrypto no servidor; chama `public.finalize_financial_evidence(...)` e retorna `CommandResult`.
  - `DOWNLOAD_TICKET`: chama `issue_financial_evidence_download` + `consume_financial_evidence_download` com JWT do usuário, lê os bytes privados via `service_role` e devolve resposta binária com `Content-Type` real e `Cache-Control: private, no-store`.
  - `DELETE`: chama `request_delete_financial_evidence` (JWT do usuário), remove o objeto físico do Storage (`service_role`) e tenta concluir `finish_delete_financial_evidence` quando elegível.
- **`export-gateway`:**
  - Recebe `{ filters: { dataset, fromMonth/from, toMonth/to, origin?, status? }, cursor? }`.
  - Normaliza `dataset` para maiúsculas (`TRANSACTIONS`, `OBLIGATIONS`, `SHARES`, `DEBTS`, `RECONCILIATIONS`) e datas para `YYYY-MM-01`.
  - Executa `reserve_financial_export` com JWT do usuário → obtém `reservationId` → executa `read_reserved_financial_export(user.id, 'aal1', reservationId)` com `service_role` → retorna `CommandResult<ExportPageDto>` com `columns`, `rows`, `nextCursor`, `totalRows` e `sha256`.

### 5.4 Estratégia de Testes e CI
1. **Banco de Dados (`supabase test db` / `pgTAP`):** todas as 54 migrações aplicadas no Docker local + suíte SQL `supabase/tests/*.test.sql` passando (ajustando apenas as asserções que esperavam erro `MFA_REQUIRED` em `aal1`, preservando 100% dos testes de isolamento entre famílias, allowlist e finanças).
2. **Testes Unitários + Robolectric Compose (`./gradlew testDebugUnitTest`):** atualizados sem MFA, mantendo 100% de cobertura de domínio, segurança (Keystore, biometria, `LogRedactor`, reflexão `BuildConfig` garantindo zero `service_role`), `MockEngine` e UI `360dp`.
3. **Testes de Integração Ao Vivo contra Docker (`SupabaseDockerIntegrationTest`):**
   - Rodam contra `http://127.0.0.1:54321` usando as chaves locais retornadas por `supabase status` (passadas via variáveis de ambiente de teste `SUPABASE_LIVE_URL` e `SUPABASE_LIVE_ANON_KEY`, **nunca** `service_role` no código Kotlin!).
   - Quando `SUPABASE_LIVE_URL` não está definido, o teste usa `Assume.assumeTrue` para não quebrar builds offline; quando está definido (nesta máquina com Docker e no job de integração do CI), executa obrigatoriamente todos os fluxos reais ponta a ponta.
4. **GitHub Actions (`.github/workflows/ci.yml`):**
   - Mantém o job `verify` (Android JDK 21 + SDK 37.2: `testDebugUnitTest`, `lintDebug`, `assembleDebug`, `assembleRelease`).
   - Adiciona job `supabase-integration` no `ubuntu-24.04` (Docker nativo no runner) instalando Supabase CLI, rodando `supabase start`, `supabase test db` e executando `SupabaseDockerIntegrationTest` contra a instância viva no runner.

---

## 6. O que fica a cargo do construtor

- Organização interna dos arquivos de teste `SupabaseDockerIntegrationTest` e helpers de parsing das respostas reais das RPCs caso alguma view/RPC retorne campos snake_case/camelCase adicionais descobertos na execução real contra o Docker.
- Detalhes de inicialização do Docker Desktop e CLI `supabase` (`npx supabase` ou binário local) no Windows.
- Remoção de imports/classes órfãs relacionadas a MFA no código Android e ajustes pontuais nos textos de `SettingsScreen` / `LoginScreen` / documentação (`AGENTS.md`, `PRD`, `OPERACAO.md`, `SUPABASE_CONTRATO.md`, `VALIDACAO.md`).
