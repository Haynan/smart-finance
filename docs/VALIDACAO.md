# Validação — Finanças do Casal (Android Kotlin)

> Evidências históricas da versão web (Sprints 00–11) permanecem preservadas na tag git `archive/web-v1-final`. A partir de 26/11/2026, este documento registra exclusivamente as evidências reais da refatoração para **Android Nativo (Kotlin / Jetpack Compose / APK)**.

## Matriz de Cobertura `CT-01..60` (Disposição Android)

| Faixa / ID | Escopo | Disposição nesta base Android | Estado |
|---|---|---|---|
| `CT-01..17` | Dinheiro, centavos, datas dia 31, rendas, rateios, `E01`–`E03`, OFX/CSV, revisão e regras | Domínio Kotlin + contratos `MockEngine` + UI Compose | Verificado (unit/Robolectric) |
| `CT-18`, `CT-20`, `CT-52`, `CT-57..60` | Webhooks Pluggy, consentimento Pluggy, modos `mock`/`sandbox`/`personal` | `N/A no APK` (permanece no repositório separado de backend Supabase) | `N/A (backend)` |
| `CT-19` | Retomada/idempotência de operações interrompidas | Idempotência `p_key` e blocos de 200 linhas OFX/CSV no cliente Android | Verificado (`MockEngine`) |
| `CT-21..37` | Conciliação, diferenças, cartões/faturas/parcelamentos, terceiros `E04`–`E06`, estornos, fechamento e CAS | Domínio Kotlin + contratos `MockEngine` + UI Compose | Verificado (unit/Robolectric) |
| `CT-38..40`, `CT-50` | Isolamento, AAL2/MFA, ausência de segredos/`service_role` no APK, `FLAG_SECURE`, limpeza no logout | Testes de segurança, reflexão `BuildConfig`, `LogRedactor`, `AuthRepository` (PKCE, fail-closed, wipe listeners) | Verificado (unit/Robolectric) |
| `CT-41..42` | Validação de arquivos/magic bytes, OWASP CSV Injection, layout mobile `360dp` | `ImportExportAndEvidenceTest` + `ReviewFindingsRegressionTest` + Compose UI Test (Robolectric `360dp`) | Verificado (unit/Robolectric) |
| `CT-43` | Backup cifrado e restauração | Processo operacional no repositório de backend Supabase (`docs/OPERACAO.md`) | `N/A (backend)` |
| `CT-44..49`, `CT-51`, `CT-53..56` | Conflito CAS, lançamentos manuais, transferências, rateios, orçamento/relatórios, alocação cumulativa, idempotência e reversões | Domínio Kotlin + contratos `MockEngine` + ViewModels AndroidX/Compose | Verificado (unit/Robolectric) |
| **Gate Ao Vivo** | Google OAuth PKCE real, MFA TOTP AAL2 real, PostgREST e 3 Edge Functions (`import-gateway`, `evidence-gateway`, `export-gateway`) em projeto Supabase real | Aguarda extração e publicação do repositório de backend | `NOT_RUN` |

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
