# Validação — Finanças do Casal (Android Kotlin)

> Evidências históricas da versão web (Sprints 00–11) permanecem preservadas na tag git `archive/web-v1-final`. A partir de 26/11/2026, este documento registra exclusivamente as evidências reais da refatoração para **Android Nativo (Kotlin / Jetpack Compose / APK)**.

## Matriz de Cobertura `CT-01..60` (Disposição Android)

| Faixa / ID | Escopo | Disposição nesta base Android | Estado |
|---|---|---|---|
| `CT-01..17` | Dinheiro, centavos, datas dia 31, rendas, rateios, `E01`–`E03`, OFX/CSV, revisão e regras | Domínio Kotlin + contratos `MockEngine` + UI Compose | Verificado (unit/Robolectric) |
| `CT-18`, `CT-20`, `CT-52`, `CT-57..60` | Webhooks Pluggy, consentimento Pluggy, modos `mock`/`sandbox`/`personal` | `N/A no APK` (permanece no repositório separado de backend Supabase) | `N/A (backend)` |
| `CT-19` | Retomada/idempotência de operações interrompidas | Idempotência `p_key` e blocos de 200 linhas OFX/CSV no cliente Android | Verificado (`MockEngine`) |
| `CT-21..37` | Conciliação, diferenças, cartões/faturas/parcelamentos, terceiros `E04`–`E06`, estornos, fechamento e CAS | Domínio Kotlin + contratos `MockEngine` + UI Compose | Verificado (unit/Robolectric) |
| `CT-38..40`, `CT-50` | Isolamento, AAL1 + allowlist + biometria Android (sem MFA TOTP), ausência de segredos/`service_role` no APK, `FLAG_SECURE`, limpeza no logout | `pgTAP` (`010_identity`, `030_isolation`, `283_security_boundaries`, `285_android_aal1_auth`), `SupabaseDockerIntegrationTest` (isolamento entre `a@example.test` e `externo@example.test`), `BuildConfigContractTest`, `LogRedactor`, `AuthRepository` | Verificado (Docker live + pgTAP + unit) |
| `CT-41..42` | Validação de arquivos/magic bytes, OWASP CSV Injection, layout mobile `360dp` | `ImportExportAndEvidenceTest` + `SupabaseDockerIntegrationTest` (rejeição server-side de EXE forjado como PDF no `evidence-gateway` + SHA-256 live no `export-gateway`) + Compose UI Test (`360dp`) | Verificado (Docker live + unit/Robolectric) |
| `CT-43` | Backup cifrado e restauração | Processo operacional no backend Supabase (`docs/OPERACAO.md`) | `N/A (operação)` |
| `CT-44..49`, `CT-51`, `CT-53..56` | Conflito CAS, lançamentos manuais, transferências, rateios, orçamento/relatórios, alocação cumulativa, idempotência e reversões | `pgTAP` (`110` arquivos / `3.253` testes) + domínio Kotlin + `SupabaseDockerIntegrationTest` + ViewModels AndroidX/Compose | Verificado (Docker live + pgTAP + unit) |
| **Gate Ao Vivo (Docker Local)** | Login real `aal1`, onboarding, contas, lançamentos, `import-gateway`, `evidence-gateway` (3 etapas + EXE forjado), relatórios, `export-gateway` (SHA-256) e isolamento RLS entre famílias | Executado em `http://127.0.0.1:54321` via `SupabaseDockerIntegrationTest` (`tests=1, failed=0, skipped=0`) | Verificado (Docker live) |
| **Emulador Android + Supabase Cloud** | UI interativa em emulador/dispositivo físico com `BiometricPrompt` real + deploy em Supabase Cloud (`db push`, `functions deploy`, Google OAuth PKCE real) | Próxima etapa após validação em Docker | `NOT_RUN` |

## Registro de Execuções (RED → GREEN)

### 26/11/2026 — Tasks 1 a 13 (Implementação Incremental TDD)
- **Task 1 (`fdb3495`):** tag `archive/web-v1-final` criada no commit `efd9fdf`; `docs/SUPABASE_CONTRATO.md` congelado a partir das 53 migrações SQL; toda documentação reescrita para Android Kotlin.
- **Task 2:** JDK 17 LTS (Amazon Corretto `17.0.21.1`) instalado em `%LOCALAPPDATA%\jdk-17\jdk17.0.21_1` e Android SDK 35 (`platform-tools`, `build-tools;35.0.0`, `platforms;android-35`) instalado em `%LOCALAPPDATA%\Android\Sdk`.
- **Task 3 (`dc9e90e`):** 100% do legado web/Next.js/`supabase/` removido do repositório; projeto Gradle 8.11.1 / AGP 8.7.3 / Kotlin 2.1.10 / Compose BOM `2025.02.00` criado; `Mulish-Variable.ttf` movida para `app/src/main/res/font/mulish_variable.ttf`.
- **Tasks 4–13 (`e70acd3`, `8727a87`, `5b98c3e`, `f3acbdd`, `7888603`, `17631e0`, `86d2158`, `d63e828`):** domínio financeiro exato, parsers OFX/CSV/OWASP/comprovantes, segurança local (`KeystoreSessionStorage`, `BiometricLockManager`, `LogRedactor`), cliente Ktor/Supabase, 7 repositórios + `DemoGateway` (`E01`–`E06`), Design System preto & azul + Mulish, 5 destinos principais + Configurações, e correções de API 26 (`BigInteger` compatível com `minSdk = 26`).

### 26/11/2026 — Task 14 (Revisão Independente + Pacote TDD de Correções + Gate Final)
1. **Revisão independente da branch inteira** identificou 4 achados Críticos, 5 Importantes (+ 1 regra R8 para `PersistedSession` reclassificada como Importante) e ajustes menores.
2. **RED comprovado** via `ReviewFindingsRegressionTest` (falhou antes das correções em PKCE, membership fail-closed, HTTP 204, SHA-256 `\n`, HTTP 403 vs `MFA_REQUIRED`, UTF-8 estrito/aspas abertas/OWASP, `FIN-07` `openCents: Long?`, overflow de `Long`, wipe listeners em 401/logout, payload `record_manual_entry`, chunking 200 linhas e fluxo 3 etapas `evidence-gateway`).
3. **GREEN — Gate completo executado após correções:**
   - **Comando:** `.\gradlew.bat testDebugUnitTest lintDebug assembleDebug assembleRelease --console=plain`
   - **Resultado:** `BUILD SUCCESSFUL` (exit code `0`)
   - **Testes automatizados (`44/44` PASS, `0` falhas, `0` erros):**
     - `BuildConfigContractTest`: `2/2` PASS
     - `SupabaseGatewayAndAuthTest`: `2/2` PASS
     - `RepositoriesContractTest`: `2/2` PASS
     - `CivilDateMathTest`: `2/2` PASS
     - `ImportExportAndEvidenceTest`: `4/4` PASS
     - `MoneyAndAllocationTest`: `9/9` PASS
     - `ReviewFindingsRegressionTest`: `8/8` PASS
     - `SecurityAndRedactorTest`: `2/2` PASS
     - `DesignSystemAndComponentsTest`: `5/5` PASS (Robolectric `360dp`)
     - `AuthAndHomeTest`: `3/3` PASS (Robolectric `360dp`)
     - `CommitmentsDebtsAndSettlementTest`: `3/3` PASS (Robolectric `360dp`)
     - `TransactionsAndAccountsFlowTest`: `2/2` PASS (Robolectric `360dp`)
   - **Android Lint (`lintDebug`):** `0` erros (`app/build/reports/lint-results-debug.html`)
   - **APKs gerados:**
     - Debug: `app/build/outputs/apk/debug/app-debug.apk` (**22,11 MB**)
     - Release (R8 minificado + shrinkResources): `app/build/outputs/apk/release/app-release-unsigned.apk` (**3,54 MB**)
   - **Higiene do repositório e segurança:**
     - Zero arquivos legados web (`package.json`, `next.config.*`, `tsconfig.json`, `supabase/`, `src/`, `public/`, `playwright.config.ts`) na raiz.
     - Zero ocorrências de `SUPABASE_SERVICE_ROLE_KEY` ou `PLUGGY_CLIENT_SECRET` em `app/src/`.
     - Zero ocorrências de `Float` ou `Double` em `app/src/main/java/com/financasdocasal/app/domain/money/`.
4. **Pendências explícitas (`NOT_RUN` — dependem de ambiente externo):**
   - Homologação ao vivo com projeto Supabase provisionado (53 migrações extraídas de `archive/web-v1-final` + deploy das 3 Edge Functions + redirect `financasdocasal://auth/callback` no Google OAuth).
   - Assinatura do APK `release` com `keystore.properties` pessoal (mantido fora do git).

### 26/11/2026 — Atualização Integral da Stack para Versões LTS / Estáveis de Novembro de 2026
- **Stack atualizada:** JDK 21 LTS (`21.0.13.1`), Gradle `9.9.2`, AGP `9.5.3` (Kotlin nativo sem `kotlin-android`), Kotlin `2.4.21`, Android SDK `37.2` (`compileSdk = 37.2`, `targetSdk = 37`, `build-tools 37.0.0`), Compose BOM `2026.11.01`, `core-ktx 1.19.1`, `lifecycle 2.11.1`, `activity-compose 1.13.0`, `navigation-compose 2.10.2`, `datastore 1.3.0`, `browser 1.10.0`, `coroutines 1.11.0`, `serialization 1.13.0`, `supabase-kt 3.9.0`, `ktor 3.6.2`, `robolectric 4.18.1`, GitHub Actions (`checkout@v7`, `setup-java@v6`, `upload-artifact@v7`).
- **Verificação local:** `.\gradlew.bat testDebugUnitTest lintDebug assembleDebug assembleRelease --console=plain` → **BUILD SUCCESSFUL** (`44/44` testes PASS, `0` falhas, `0` erros Lint, `app-debug.apk` 26,62 MB, `app-release-unsigned.apk` 4,20 MB).

### 01/12/2026 — Monorepo Android Kotlin + Supabase Docker (Remoção de MFA TOTP + 3 Edge Functions + Integração Live)
1. **Restauração e Migração AAL1 (`supabase/`):**
   - Restauradas 53 migrações + `seed.sql` + 99 suítes `pgTAP` de `archive/web-v1-final` sem legado web.
   - **RED (`285_android_aal1_auth.test.sql`):** `8/12` falhas esperadas por `MFA_REQUIRED`/`aal2` antes da migração `0054`.
   - **GREEN (`202612010054_android_aal1_auth.sql`):** `0` verificações `aal2` restantes em `pg_proc`; allowlist (`private.allowed_identities`), `[auth.email] enable_signup = false`, `private.before_user_created`, `private.link_authorized_user` (`email` + `google`), RLS por `household_id` e bucket privado `financial-evidence` preservados.
   - **Comando:** `npx --yes supabase db reset && npx --yes supabase test db`
   - **Resultado:** `All tests successful. Files=110, Tests=3253, 50 wallclock secs. Result: PASS`
2. **Edge Functions Deno em Docker (`supabase/functions/`):**
   - Implementadas `import-gateway`, `evidence-gateway` e `export-gateway` com `_shared/auth.ts` (`auth.getUser(token)` + `verify_jwt = false` no `config.toml`), servidas via `npx --yes supabase functions serve --no-verify-jwt`.
   - Sem JWT, todas devolvem HTTP `401` (`AUTH_REQUIRED`).
3. **App Android sem MFA TOTP + Contratos Reais + Integração Live Docker (`SupabaseDockerIntegrationTest`):**
   - **RED (Tarefa 4):** testes unitários atualizados para `AuthGateState.READY` sem `MfaScreen` falharam na compilação antes da remoção do MFA.
   - **RED → GREEN (Tarefa 5 live Docker):** execução contra `http://127.0.0.1:54321` descobriu e corrigiu 4 desalinhamentos reais de contrato (`createManualAccount` `ownerId` explícito para contas `JOINT`, `import-gateway` `version = 0` em lote novo e extração de `approval`, `evidence-gateway` caminho relativo em HTTP local quando Kong omite porta `:54321`, e parsers aninhados do Postgres 17 em `SettlementReportsRepository`).
   - **Comando (gate completo com Docker live):** `SUPABASE_LIVE_URL=http://127.0.0.1:54321 SUPABASE_LIVE_ANON_KEY=<anon-local> .\gradlew.bat :app:testDebugUnitTest --rerun lintDebug assembleDebug assembleRelease --console=plain`
   - **Resultado:** `BUILD SUCCESSFUL` (exit code `0`)
     - **Testes automatizados (`45/45` PASS, `0` falhas, `0` pulados):**
       - `BuildConfigContractTest`: `2/2` PASS
       - `SupabaseGatewayAndAuthTest`: `2/2` PASS
       - `RepositoriesContractTest`: `2/2` PASS
       - `CivilDateMathTest`: `2/2` PASS
       - `ImportExportAndEvidenceTest`: `4/4` PASS
       - `MoneyAndAllocationTest`: `9/9` PASS
       - `SupabaseDockerIntegrationTest`: `1/1` PASS (`2.382s`, live contra PostgreSQL 17 + GoTrue + PostgREST + Storage + 3 Edge Functions em Docker)
       - `ReviewFindingsRegressionTest`: `8/8` PASS
       - `SecurityAndRedactorTest`: `2/2` PASS
       - `DesignSystemAndComponentsTest`: `5/5` PASS
       - `AuthAndHomeTest`: `3/3` PASS
       - `CommitmentsDebtsAndSettlementTest`: `3/3` PASS
       - `TransactionsAndAccountsFlowTest`: `2/2` PASS
     - **Suíte offline (sem `SUPABASE_LIVE_URL`):** `.\gradlew.bat :app:testDebugUnitTest --rerun --console=plain` → `BUILD SUCCESSFUL` (`SupabaseDockerIntegrationTest` pulado via `Assume.assumeTrue`).
     - **Android Lint (`lintDebug`):** `0` erros.
     - **APKs gerados:** `app-debug.apk` (**26,74 MB**), `app-release-unsigned.apk` (**4,20 MB**, R8).
     - **Higiene e segurança:** `0` segredos em `app/src/`, `0` `Float`/`Double` em `domain/money/`, `0` arquivos legados web.
4. **Pendências explícitas (`NOT_RUN`):**
   - Testes interativos em emulador/dispositivo Android com `BiometricPrompt` real (próxima etapa).
   - Deploy em Supabase Cloud (`db push`, `functions deploy`, Google OAuth PKCE real) e assinatura de APK `release` com `keystore.properties` pessoal.

### 01/12/2026 — Revisão Independente da Branch Inteira + Pacote TDD de Correções
- **Achados Críticos corrigidos (5/5):**
  1. `evidence-gateway` `CONFIRM`: passou a autorizar estritamente via `authorize_financial_evidence` (JWT do usuário), ignorando `storagePath` do cliente, validando `detectedMime === expectedMime` e `bytes.length === expectedSize`, e removendo objeto inválido somente enquanto `state === "PENDING"` (bloqueia IDOR cross-household, deleção arbitrária no Storage, spoofing de SHA-256 e MIME).
  2. `evidence-gateway` `PREPARE`: só gera URL assinada de upload quando `reserveRes.data.uploadAllowed === true` (impede sobrescrita de comprovante já `ACTIVE` via replay de `p_key`).
  3. Exportação CSV com `NULL` e cabeçalhos: `ExportPageDto.rows` e `CsvExporter.toCsvBytes` passaram a aceitar `List<List<String?>>` (preservando `null` no cálculo de SHA-256 compatível com Postgres e renderizando `""` no CSV) e `export-gateway` + `SettlementReportsRepository` alinhados às 13/11/13/12/12 colunas exatas da migração `0048`.
  4. HTTP local no build `debug`: adicionados `app/src/debug/AndroidManifest.xml` e `app/src/debug/res/xml/network_security_config.xml` liberando cleartext apenas para `10.0.2.2`, `127.0.0.1` e `localhost` em `debug` (mantendo `usesCleartextTraffic="false"` estrito em `release`).
  5. Parsers reais do Postgres 17 alinhados em `RecurrencesRepository.readMonthlyPlan`, `ReconciliationRepository.listTargets`/`readCandidates` e `DebtsRepository.listFundingPending`.
- **Achados Importantes corrigidos (6/6) + Minor #1/#4:**
  - `.github/workflows/ci.yml`: fail-closed se Edge Functions não responderem HTTP 401 em 60s ou se `API_URL`/`ANON_KEY` vierem vazios + `REQUIRE_SUPABASE_LIVE=true` no CI.
  - `TransactionsViewModel`: payload de classificação em lote alinhado ao contrato `0017` (`records[]`, `economicType`, `categoryId`, `operatorId`).
  - `TransactionsRepository`: agregação de contagens em `previewStatementImport` (>200 linhas) e `statement` obrigatório em `commitStatementImport`.
  - `MainActivity` + `AuthRepository`: `signOut()` fail-closed se `refreshMembershipGate()` falhar no callback OAuth por fragmento + `removeOnSessionWipedListener` no `onDispose`.
  - Edge Functions: erros 500 registram detalhe apenas no log do servidor e retornam mensagem genérica localizada.
  - `SupabaseDockerIntegrationTest`: ampliado com provas live para bloqueio HTTP `/auth/v1/signup`, HTTP 401 sem JWT nas 3 Edge Functions, ataque IDOR cross-household em `evidence-gateway`, replay de `PREPARE` pós-`CONFIRM`, `exportCsv` com `categoryId = null` (13 colunas), `readMonthlyPlan`, `listTargets`, `readCandidates` e `listFundingPending`.
- **Verificação final pós-correções (`REQUIRE_SUPABASE_LIVE=true`):** `BUILD SUCCESSFUL` (`45/45` testes PASS, `0` falhas, `0` pulados, `0` erros Lint, `app-debug.apk` e `app-release-unsigned.apk` gerados).
