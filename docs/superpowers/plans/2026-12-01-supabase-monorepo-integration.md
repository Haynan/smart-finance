# Integração Completa Android + Backend Supabase em Monorepo (Sem MFA, Docker Local) — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unificar o app Android (`:app`) e o backend Supabase completo (`supabase/`: 53 migrações originais + migração `0054` sem MFA + 3 Edge Functions Deno + `seed.sql` + testes `pgTAP`) neste único repositório `smart-finance`, remover o MFA TOTP do app mantendo biometria/PIN nativos do Android, e validar todos os fluxos ponta a ponta contra o Supabase rodando em Docker (local + CI).

**Architecture:** O diretório `supabase/` é restaurado da tag `archive/web-v1-final` sem nenhum arquivo web/Next.js; uma migração incremental `202612010054_android_aal1_auth.sql` remove as checagens de `aal2`/`MFA_REQUIRED` preservando allowlist (`enable_signup = false` para e-mail), RLS por família, CAS e auditoria; três Edge Functions Deno (`import-gateway`, `evidence-gateway`, `export-gateway`) encapsulam exclusivamente as operações `service_role` sem jamais expor chaves privilegiadas no APK; o app Android remove o fluxo MFA e ganha uma suíte real `SupabaseDockerIntegrationTest` executada contra `http://127.0.0.1:54321`.

**Tech Stack:** Kotlin 2.4.21, Jetpack Compose BOM `2026.11.01`, Ktor 3.6.2, `supabase-kt` 3.9.0, Gradle 9.9.2, AGP 9.5.3, JDK 21 LTS, Android SDK 37.2, PostgreSQL 17, Supabase CLI + Docker Desktop (`supabase start` / `supabase test db`), Deno Edge Runtime (`@supabase/supabase-js`).

**Spec:** `docs/superpowers/specs/2026-12-01-supabase-monorepo-integration-design.md`

## Global Constraints

- Manter repositório 100% livre de código legado web (`package.json`, Next.js, Playwright, Vitest, Vercel).
- **Proibido** `SUPABASE_SERVICE_ROLE_KEY`, `PLUGGY_CLIENT_SECRET` ou senhas reais em código Kotlin, `BuildConfig`, `local.properties`, logs ou APK. `service_role` vive exclusivamente no ambiente servidor das Edge Functions Deno.
- Dinheiro exclusivamente em centavos inteiros (`Long` / `BigInteger`; zero `Float`/`Double` em cálculos monetários); desconhecido é `null`.
- Dados exclusivamente sintéticos (`a@example.test`, `b@example.test`, `externo@example.test`, `E01`–`E06`).
- Contas por e-mail são provisionadas apenas administrativamente (`[auth.email] enable_signup = false`); autocadastro público por e-mail permanece bloqueado por `private.before_user_created`.
- MFA TOTP (`aal2`) removido tanto do banco quanto do app Android; segurança local apoiada em `BiometricPrompt`, `KeystoreSessionStorage` (AES-256-GCM) e `FLAG_SECURE`.
- Preservar os 44+ testes unitários/Robolectric, `lintDebug` sem erros e builds `assembleDebug` / `assembleRelease` com JDK 21 LTS + Android SDK 37.2.
- Trabalhar na branch `codex/supabase-monorepo-integration`; não fazer push nem merge automático.

## Review Focus

1. **Autocadastro público por e-mail sem MFA:** tentativa de `POST /auth/v1/signup` com e-mail da allowlist deve continuar rejeitada (`enable_signup = false` + `before_user_created`), evitando tomada de conta sem MFA — coberto por `285_android_aal1_auth.test.sql` (Task 2).
2. **Isolamento real entre famílias em `aal1`:** integrante externo (`externo@example.test`) autenticado em `aal1` não pode ler nem alterar nenhum dado da família A em views, RPCs ou Edge Functions — coberto por `285_android_aal1_auth.test.sql` (Task 2) e `SupabaseDockerIntegrationTest` (Task 5).
3. **Edge Functions sem JWT ou com JWT inválido:** `import-gateway`, `evidence-gateway` e `export-gateway` devem retornar HTTP `401` (`AUTH_REQUIRED`) e nunca acionar `service_role` antes de validar o usuário — coberto na verificação da Task 3 e em `SupabaseDockerIntegrationTest` (Task 5).
4. **Arquivo malicioso disfarçado de PDF/JPG no `evidence-gateway`:** upload direto de bytes inválidos para URL assinada deve ser rejeitado no passo `CONFIRM` pelo servidor (magic bytes + limite 5 MiB + SHA-256) antes de chamar `finalize_financial_evidence` — coberto em `SupabaseDockerIntegrationTest` (Task 5).
5. **Conflito de schema real vs `MockEngine` (snake_case/camelCase, `manifest` de importação `0016`, filtros `UPPERCASE` de exportação `0052`):** cada endpoint do app Android precisa funcionar contra o PostgreSQL 17 e o Edge Runtime reais no Docker, não apenas mocks — coberto em `SupabaseDockerIntegrationTest` (Task 5).

---

### Task 1: Restaurar `supabase/` no monorepo, configurar `config.toml` e subir Supabase em Docker

**Files:**
- Create: `supabase/` (restaurado de `archive/web-v1-final:supabase/`)
- Modify: `supabase/config.toml`

**Interfaces:**
- Consumes: tag git `archive/web-v1-final` (`supabase/`).
- Produces: instância local ativa do Supabase em Docker (`http://127.0.0.1:54321`, Postgres `54322`, Edge Runtime habilitado, MFA TOTP desligado, `[auth.email] enable_signup = false`).

- [ ] **Step 1: Criar branch isolada `codex/supabase-monorepo-integration` a partir de `main`**
  Run: `git checkout -b codex/supabase-monorepo-integration`
  Expected: `Switched to a new branch 'codex/supabase-monorepo-integration'`

- [ ] **Step 2: Restaurar `supabase/` a partir de `archive/web-v1-final`**
  Run: `git checkout archive/web-v1-final -- supabase`
  Expected: `supabase/config.toml`, `supabase/seed.sql`, 53 arquivos em `supabase/migrations/` e 99 arquivos em `supabase/tests/` presentes no working tree, sem nenhum arquivo web/Next.js restaurado.

- [ ] **Step 3: Atualizar `supabase/config.toml` para Android sem MFA + Edge Runtime + `enable_signup = false` em e-mail**
  Alterar em `supabase/config.toml`:
  - `[auth]`: adicionar `additional_redirect_urls = ["financasdocasal://auth/callback"]`.
  - `[auth.email]`: `enabled = true` e `enable_signup = false`.
  - `[auth.mfa.totp]`: `enroll_enabled = false` e `verify_enabled = false`.
  - `[edge_runtime]`: `enabled = true`.

- [ ] **Step 4: Iniciar Docker Desktop (se parado) e subir Supabase local**
  Run: verificar `docker info`; se parado, iniciar `Docker Desktop.exe` e aguardar daemon pronto; depois rodar `npx supabase start` e `npx supabase status`.
  Expected: `Started supabase local development setup` com `API URL: http://127.0.0.1:54321`, `DB URL: postgresql://postgres:postgres@127.0.0.1:54322/postgres` e chaves locais exibidas.

- [ ] **Step 5: Commit**
  Run: `git add supabase && git commit -m "chore(supabase): restaurar backend supabase no monorepo e configurar auth sem MFA e edge runtime"`
  Expected: commit limpo contendo apenas `supabase/`.

---

### Task 2: Migração `202612010054_android_aal1_auth.sql` (remoção de `aal2`/MFA) e suíte `pgTAP` verde

**Files:**
- Create: `supabase/tests/285_android_aal1_auth.test.sql`
- Create: `supabase/migrations/202612010054_android_aal1_auth.sql`
- Modify: testes existentes em `supabase/tests/*.test.sql` que afirmavam explicitamente erro `MFA_REQUIRED` em sessão `aal1`

**Interfaces:**
- Consumes: 53 migrações restauradas na Task 1 e Postgres Docker ativo.
- Produces: banco migrado até `0054` autorizando sessões `aal1` de integrantes confirmados na allowlist, bloqueando autocadastro público por e-mail, preservando isolamento entre famílias e garantindo bucket privado `financial-evidence`.

- [ ] **Step 1: Escrever teste RED `supabase/tests/285_android_aal1_auth.test.sql`**
  Asserções em `pgTAP`:
  1. `before_user_created` rejeita cadastro público com `provider = 'email'` mesmo para e-mail na allowlist (HTTP 403), e aceita `provider = 'google'` na allowlist.
  2. `link_authorized_user` vincula automaticamente usuário `email` confirmado inserido administrativamente para e-mail da allowlist.
  3. Integrante A autenticado com `aal = 'aal1'` consegue aceitar política (`accept_shared_policy`), salvar onboarding (`save_onboarding`), criar conta (`create_manual_account`), registrar lançamento (`record_manual_entry`), ler `accounts_read` e `review_transactions_read`, e reservar exportação (`reserve_financial_export`) sem `MFA_REQUIRED`.
  4. Integrante externo (`externo@example.test`) em `aal1` lê `0` contas e `0` lançamentos da família A (isolamento preservado).
  5. Bucket `storage.buckets` contém `financial-evidence` com `public = false` e `file_size_limit = 5242880`.

- [ ] **Step 2: Rodar o teste novo para confirmar RED antes da migração `0054`**
  Run: `npx supabase test db supabase/tests/285_android_aal1_auth.test.sql`
  Expected: FAIL com `MFA_REQUIRED` / `private.is_member` bloqueando `aal1`.

- [ ] **Step 3: Implementar `supabase/migrations/202612010054_android_aal1_auth.sql`**
  - Recriar `private.link_authorized_user()` aceitando `provider in ('google', 'email')` para usuários confirmados presentes em `private.allowed_identities` (`enabled = true`). Manter `private.before_user_created` restrito a `provider = 'google'`.
  - Recriar `private.is_member(p_household uuid, p_require_aal2 boolean default true)` removendo a exigência de `auth.jwt()->>'aal' = 'aal2'` (mantendo `auth.uid()`, `m.active`, `u.email_confirmed_at is not null` e `a.enabled`).
  - Recriar `private.connection_actor(p_user uuid, p_aal text, p_slot text default null)` e `private.duplicate_actor()` aceitando sessão autenticada sem exigir `aal2`.
  - Recriar as funções das migrações `0002`, `0003`, `0004`, `0005`, `0006`, `0008`, `0009`, `0010`, `0017`, `0018`, `0019`, `0020` e `0043` que verificavam `(select auth.jwt()->>'aal') is distinct from 'aal2'` inline, mantendo todas as demais regras, validações, CAS e grants intactos.
  - Garantir `insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('financial-evidence', 'financial-evidence', false, 5242880, array['application/pdf','image/jpeg','image/png']) on conflict (id) do update ...`.

- [ ] **Step 4: Aplicar `db reset`, ajustar testes `pgTAP` legados que testavam bloqueio de `aal1` e rodar toda a suíte `pgTAP`**
  Run: `npx supabase db reset && npx supabase test db`
  Expected: todas as 54 migrações + `seed.sql` aplicadas sem erro e 100% dos testes `pgTAP` (`000`..`285`) PASS.

- [ ] **Step 5: Commit**
  Run: `git add supabase/migrations/202612010054_android_aal1_auth.sql supabase/tests && git commit -m "feat(supabase): adicionar migração 0054 removendo exigência de MFA/aal2 e validar pgTAP"`
  Expected: commit limpo com 100% dos testes SQL verdes.

---

### Task 3: Implementar as 3 Supabase Edge Functions Deno (`import-gateway`, `evidence-gateway`, `export-gateway`)

**Files:**
- Create: `supabase/functions/_shared/auth.ts`
- Create: `supabase/functions/import-gateway/index.ts`
- Create: `supabase/functions/evidence-gateway/index.ts`
- Create: `supabase/functions/export-gateway/index.ts`
- Create: `supabase/functions/deno.json` (se necessário para mapeamento mínimo de `@supabase/supabase-js`)

**Interfaces:**
- Consumes: migrações `0016`, `0036`, `0048`, `0052` e `0054`; variáveis de ambiente do Edge Runtime (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).
- Produces: endpoints HTTP `POST /functions/v1/import-gateway`, `POST /functions/v1/evidence-gateway`, `POST /functions/v1/export-gateway` retornando `CommandResult` (ou bytes com `Cache-Control: private, no-store` em `DOWNLOAD_TICKET`).

- [ ] **Step 1: Criar `supabase/functions/_shared/auth.ts`**
  Funções:
  - `requireAuthenticatedUser(req: Request)`: lê header `Authorization: Bearer <token>`, valida via cliente `createClient(url, anonKey)` (`auth.getUser(token)`), retorna `{ user, accessToken, userClient, serviceClient }` ou resposta HTTP `401` com envelope `{ ok: false, code: "AUTH_REQUIRED", message, correlationId }`.
  - `jsonResponse(body, status = 200)` e `errorResponse(code, message, status = 400)`.

- [ ] **Step 2: Implementar `supabase/functions/import-gateway/index.ts`**
  Suporta `action` em `"PREVIEW" | "COMMIT" | "PREVIEW_UNDO" | "UNDO"`:
  - Normaliza o payload de entrada para o formato exato exigido por `private.validate_file_manifest` em `0016` (`accountId`, `accountVersion`, `format`, `fileHash`, `fileBytes`, `totalRows`, `startOrdinal`, `mappingHash`, `currency`, `options`, `rows`).
  - Chama `serviceClient.rpc("preview_file_import_batch" | "commit_file_import_batch" | "preview_undo_file_import" | "undo_file_import", { p_actor_user_id: user.id, p_session_aal: "aal1", ... })`.
  - Retorna o JSON `CommandResult` direto da RPC.

- [ ] **Step 3: Implementar `supabase/functions/evidence-gateway/index.ts`**
  Suporta `action` em `"PREPARE" | "CONFIRM" | "DOWNLOAD_TICKET" | "DELETE"`:
  - `PREPARE`: chama `userClient.rpc("reserve_financial_evidence", { p_payload, p_key })`; com `path` retornado, chama `serviceClient.storage.from("financial-evidence").createSignedUploadUrl(path)` e retorna `{ ok: true, data: { ...data, uploadUrl: signed.signedUrl, storagePath: path }, version, correlationId }`.
  - `CONFIRM`: baixa o arquivo do bucket `financial-evidence` via `serviceClient.storage`, valida tamanho (`1..5242880`), magic bytes (`%PDF`, `FF D8 FF`, `89 50 4E 47 0D 0A 1A 0A`) e calcula `SHA-256` via `crypto.subtle.digest("SHA-256", ...)`; se inválido remove objeto e retorna `VALIDATION_ERROR` (HTTP 400); se válido chama `serviceClient.rpc("finalize_financial_evidence", ...)`.
  - `DOWNLOAD_TICKET`: chama `userClient.rpc("issue_financial_evidence_download", ...)` + `consume_financial_evidence_download(...)`, lê os bytes via `serviceClient.storage.from("financial-evidence").download(path)` e responde com `Content-Type` real e `Cache-Control: private, no-store`.
  - `DELETE`: chama `userClient.rpc("request_delete_financial_evidence", ...)`, remove o objeto do Storage via `serviceClient.storage.from("financial-evidence").remove([path])` e chama `finish_delete_financial_evidence` quando elegível.

- [ ] **Step 4: Implementar `supabase/functions/export-gateway/index.ts`**
  - Recebe `{ filters: { dataset, fromMonth/from, toMonth/to, origin?, status? }, cursor? }`.
  - Normaliza `dataset` para maiúsculas (`TRANSACTIONS`, `OBLIGATIONS`, `SHARES`, `DEBTS`, `RECONCILIATIONS`) e meses `YYYY-MM` para `YYYY-MM-01`.
  - Chama `userClient.rpc("reserve_financial_export", { p_filters, p_cursor })`; em falha, repassa `CommandResult` (ex.: `RATE_LIMITED`).
  - Chama `serviceClient.rpc("read_reserved_financial_export", { p_actor_user_id: user.id, p_session_aal: "aal1", p_reservation_id })` e retorna `CommandResult<ExportPageDto>` com `columns`, `rows`, `nextCursor`, `totalRows` e `sha256`.

- [ ] **Step 5: Subir/servir Edge Functions no Docker local e validar rejeição sem JWT (`401`) + resposta com JWT válido**
  Run: `npx supabase functions serve --no-verify-jwt` (em background ou via runtime embutido do `supabase start`) e testar `POST /functions/v1/{import-gateway,evidence-gateway,export-gateway}` sem header `Authorization` → HTTP `401` `AUTH_REQUIRED`.
  Expected: todas as 3 funções respondem HTTP `401` sem JWT e inicializam sem erros de sintaxe/import Deno.

- [ ] **Step 6: Commit**
  Run: `git add supabase/functions && git commit -m "feat(supabase): implementar Edge Functions import-gateway, evidence-gateway e export-gateway"`
  Expected: commit limpo com as 3 Edge Functions + `_shared/auth.ts`.

---

### Task 4: Remover MFA TOTP do App Android e alinhar contratos com o Supabase real

**Files:**
- Modify: `app/src/main/java/com/financasdocasal/app/data/repository/AuthRepository.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/data/remote/SupabaseGateway.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/di/AppContainer.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/ui/screens/auth/AuthViewModel.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/ui/screens/auth/AuthScreens.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/MainActivity.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/data/repository/TransactionsRepository.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/data/repository/ReconciliationRepository.kt`
- Modify: `app/src/test/java/com/financasdocasal/app/data/remote/SupabaseGatewayAndAuthTest.kt`
- Modify: `app/src/test/java/com/financasdocasal/app/ui/screens/AuthAndHomeTest.kt`
- Modify: `app/src/test/java/com/financasdocasal/app/ReviewFindingsRegressionTest.kt`

**Interfaces:**
- Consumes: contrato sem MFA (`aal1`) e Edge Functions da Task 3.
- Produces: `AuthGateState` simplificado (`UNAUTHENTICATED`, `ONBOARDING_REQUIRED`, `READY`, `DEMO_MODE`), sem `MfaScreen`/TOTP, com `BiometricGateScreen` fail-closed e repositórios alinhados ao schema real do PostgreSQL 17.

- [ ] **Step 1: Atualizar testes unitários/Compose primeiro (RED) para o fluxo sem MFA**
  - Em `SupabaseGatewayAndAuthTest.kt`, `AuthAndHomeTest.kt` e `ReviewFindingsRegressionTest.kt`:
    - `signInWithEmail` com `my_membership` aceito transita diretamente para `AuthGateState.READY`; com `shared_policy_accepted_at = null` transita para `AuthGateState.ONBOARDING_REQUIRED`; com `my_membership = []` falha fechado em `UNAUTHENTICATED` (nunca `READY`).
    - `BiometricGateScreen` continua renderizando bloqueio nativo do Android e erro fail-closed quando não há biometria/PIN.
    - `TransactionsRepository.previewStatementImport` envia `startOrdinal`, `totalRows`, `mappingHash`, `currency` e `options` compatíveis com `0016_file_imports.sql`.

- [ ] **Step 2: Rodar os testes modificados para confirmar RED**
  Run: `.\gradlew.bat testDebugUnitTest --tests "*Auth*" --tests "*ReviewFindingsRegressionTest"`
  Expected: FAIL (ainda referencia `MFA_CHALLENGE_REQUIRED` / `READY_AAL2`).

- [ ] **Step 3: Remover MFA TOTP do app e alinhar repositórios/DTOs ao contrato real**
  - `AuthRepository.kt`: trocar `AuthGateState` para `UNAUTHENTICATED`, `ONBOARDING_REQUIRED`, `READY`, `DEMO_MODE`; remover `TotpEnrollment`, `enrollTotp`, `verifyTotp`, `requireMfaChallenge`, `resolveFactorsForCallback`, `fetchVerifiedTotpFactorId`, `verifiedFactorId` e `aal2` em `PersistedSession`; após `signInWithEmail` ou `exchangeOAuthCode` chamar `refreshMembershipGate()` imediatamente (se retornar `false`, fazer `signOut()` e retornar `Failure(FORBIDDEN, ...)`).
  - `SupabaseGateway.kt` & `AppContainer.kt`: remover callback `onMfaRequired`; HTTP 403 sempre mapeia para `CommandErrorCode.FORBIDDEN` (ou código do envelope JSON).
  - `AuthViewModel.kt`, `AuthScreens.kt`, `MainActivity.kt`: remover `MfaScreen`, `startTotpEnroll`, `verifyTotp`, `enrollment`; atualizar `LoginScreen` com rótulo `"Senha"` e manter `BiometricGateScreen` + `ON_STOP` + `FLAG_SECURE` + limpeza total no logout/401.
  - `TransactionsRepository.kt` & `ReconciliationRepository.kt`: garantir compatibilidade exata dos campos de `import-gateway` (incluindo `totalRows`, `startOrdinal`, `mappingHash`, `currency`, `options`, `rows` e envio de `rows`/manifest no `COMMIT` conforme `0016`) e `evidence-gateway` (`PREPARE` → `PUT` → `CONFIRM` → `DOWNLOAD_TICKET` → `DELETE`).

- [ ] **Step 4: Rodar todos os testes unitários + Robolectric + Lint**
  Run: `.\gradlew.bat testDebugUnitTest lintDebug --console=plain`
  Expected: 100% dos testes unitários/Robolectric PASS e 0 erros no `lintDebug`.

- [ ] **Step 5: Commit**
  Run: `git add app && git commit -m "refactor(android): remover fluxo MFA TOTP em favor da biometria Android e alinhar contratos reais"`
  Expected: commit limpo na branch `codex/supabase-monorepo-integration`.

---

### Task 5: Suíte de Integração Real Ao Vivo Kotlin → Supabase Docker (`SupabaseDockerIntegrationTest`)

**Files:**
- Create: `app/src/test/java/com/financasdocasal/app/integration/SupabaseDockerIntegrationTest.kt`
- Modify: quaisquer DTOs/repositórios ou Edge Functions onde a execução real contra PostgreSQL 17 revelar divergência de campo/formato

**Interfaces:**
- Consumes: Supabase Docker ativo (`http://127.0.0.1:54321`), Edge Functions da Task 3, repositórios Kotlin da Task 4.
- Produces: prova automatizada e reproduzível de ponta a ponta (Auth → Onboarding → Contas → Renda → Lançamento Manual → Views → Importação CSV + Undo → Comprovante PDF + Rejeição de arquivo forjado → Acerto/Relatório → Exportação CSV com SHA-256 → Isolamento de família externa).

- [ ] **Step 1: Escrever `SupabaseDockerIntegrationTest.kt`**
  - Lê `System.getenv("SUPABASE_LIVE_URL")` e `System.getenv("SUPABASE_LIVE_ANON_KEY")`; aplica `Assume.assumeTrue(...)` quando ausentes para não bloquear builds sem Docker.
  - Testa com `HttpClient(OkHttp)` real contra o Supabase Docker (zero `MockEngine`, zero `service_role` no Kotlin):
    1. Login `a@example.test` / `synthetic-local-only` → `refreshMembershipGate()` → `acceptSharedPolicy` + `saveOnboarding` → `AuthGateState.READY`.
    2. `HouseholdRepository`: `createManualAccount`, `listAccounts`, `createCategory`, `listCategories`, `setIncomePeriod`, `listIncomes`.
    3. `TransactionsRepository`: `recordManualEntry`, `listReviewTransactions`, `previewStatementImport` + `commitStatementImport` (CSV) + `listImportBatches` + `undoImportBatch` via `import-gateway`.
    4. `ReconciliationRepository`: cria obrigação (ou usa obrigação gerada pela classificação) e executa `uploadEvidence` com PDF válido (3 etapas `PREPARE` → `PUT` → `CONFIRM` no bucket `financial-evidence`), `listEvidence`, download e `deleteEvidence`; e confirma que arquivo forjado (`EXE_BYTES`) enviado direto à URL assinada é rejeitado no `CONFIRM` do servidor.
    5. `SettlementReportsRepository`: `readMonthlySettlement`, `readFinancialReport`, `readPeriodClosure` e `exportCsv("transactions", ...)` com validação real do `SHA-256` retornado pelo PostgreSQL.
    6. Isolamento: login com `externo@example.test` → `listAccounts()` e `listReviewTransactions()` retornam 0 registros da família A.

- [ ] **Step 2: Resetar o banco Docker (`npx supabase db reset`) e executar `SupabaseDockerIntegrationTest` ao vivo**
  Run: obter `ANON_KEY` via `npx supabase status -o env`, exportar `SUPABASE_LIVE_URL=http://127.0.0.1:54321` e `SUPABASE_LIVE_ANON_KEY`, e rodar `.\gradlew.bat testDebugUnitTest --tests "*SupabaseDockerIntegrationTest" --rerun-tasks --console=plain`.
  Expected: se algum contrato real divergir (campo JSON, formato de data/cursor, URL assinada local), corrigir a causa raiz (repositório ou Edge Function) e repetir até **100% PASS**.

- [ ] **Step 3: Confirmar que `./gradlew testDebugUnitTest` continua verde tanto COM quanto SEM `SUPABASE_LIVE_URL`**
  Run: rodar `.\gradlew.bat testDebugUnitTest --console=plain` sem env vars (todos os unitários PASS + live test skipped) e com env vars apontando para Docker (todos os unitários + live integration PASS).
  Expected: `BUILD SUCCESSFUL` em ambos os modos.

- [ ] **Step 4: Commit**
  Run: `git add app supabase && git commit -m "test(integration): adicionar e validar integração real Kotlin com Supabase em Docker"`
  Expected: commit limpo com todos os fluxos ponta a ponta comprovados.

---

### Task 6: Atualizar Documentação Monorepo, `local.properties.example`, CI com Docker Supabase e Gate Final

**Files:**
- Modify: `AGENTS.md`, `PRD_FINANCAS_DO_CASAL.md`, `README.md`, `local.properties.example`
- Modify: `docs/SUPABASE_CONTRATO.md`, `docs/DECISOES.md`, `docs/OPERACAO.md`, `docs/PROGRESSO.md`, `docs/VALIDACAO.md`
- Modify: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: evidências reais da Task 2 (`pgTAP`), Task 4 (Android sem MFA) e Task 5 (`SupabaseDockerIntegrationTest`).
- Produces: documentação 100% coerente com o monorepo Android + Supabase sem MFA, CI automatizado com job Android + job Supabase Docker, e artefatos APK verificados.

- [ ] **Step 1: Atualizar documentação do monorepo e `local.properties.example`**
  - Atualizar `AGENTS.md`, `PRD_FINANCAS_DO_CASAL.md`, `README.md`, `docs/SUPABASE_CONTRATO.md`, `docs/DECISOES.md`, `docs/OPERACAO.md` para refletir:
    - Monorepo `app/` (Android Kotlin) + `supabase/` (54 migrações + 3 Edge Functions + `pgTAP`).
    - Autenticação simplificada sem MFA (`aal1` + allowlist + `[auth.email] enable_signup = false` + RLS + biometria/PIN nativa do Android + Keystore + `FLAG_SECURE`).
    - Como subir o Supabase local via Docker (`npx supabase start` / `supabase functions serve`) e conectar o emulador (`10.0.2.2:54321`) ou aparelho USB (`adb reverse tcp:54321 tcp:54321`).
  - Registrar todas as evidências reais executadas em `docs/PROGRESSO.md` e `docs/VALIDACAO.md` (mantendo como `NOT_RUN` apenas o deploy em Supabase Cloud e testes visuais em emulador Android).

- [ ] **Step 2: Atualizar `.github/workflows/ci.yml` com o job `supabase-integration`**
  - Manter o job `verify` (Android JDK 21 + SDK 37.2: `testDebugUnitTest`, `lintDebug`, `assembleDebug`, `assembleRelease`).
  - Adicionar job `supabase-integration` (`runs-on: ubuntu-24.04`) que instala Supabase CLI (`supabase/setup-cli@v1`), sobe o Supabase em Docker (`supabase start`), executa `supabase test db`, serve as 3 Edge Functions e roda `./gradlew testDebugUnitTest --tests "*SupabaseDockerIntegrationTest" --no-daemon` com `SUPABASE_LIVE_URL` e `SUPABASE_LIVE_ANON_KEY` locais.

- [ ] **Step 3: Executar Gate Final completo local (Docker + Android + Higiene)**
  Run:
  1. `npx supabase db reset && npx supabase test db`
  2. `.\gradlew.bat testDebugUnitTest lintDebug assembleDebug assembleRelease --console=plain` (com `SUPABASE_LIVE_URL` + `SUPABASE_LIVE_ANON_KEY` do Docker ativo!)
  3. Checagem de segredos (`SUPABASE_SERVICE_ROLE_KEY` zero em `app/src/`), zero `Float`/`Double` em `domain/money/` e zero arquivos web na raiz.
  Expected: `BUILD SUCCESSFUL`, 100% `pgTAP` PASS, 100% testes unitários/Robolectric + `SupabaseDockerIntegrationTest` PASS, 0 erros Lint, `app-debug.apk` e `app-release-unsigned.apk` gerados.

- [ ] **Step 4: Commit**
  Run: `git add -A && git commit -m "docs(monorepo): atualizar documentação, CI com Supabase Docker e evidências de validação"`
  Expected: working tree limpa na branch `codex/supabase-monorepo-integration`.
