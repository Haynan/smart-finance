# Finanças do Casal — Refatoração para Android Nativo (Kotlin / APK) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refatorar integralmente o repositório `smart-finance` de Next.js/web para um aplicativo Android nativo completo em Kotlin + Jetpack Compose (gerando APK `debug` e `release`), conectado ao backend Supabase já validado (53 migrações), atualizando toda a documentação primeiro e removendo todos os arquivos web ao final.

**Architecture:** Repositório 100% Android em módulo único Gradle (`:app`) com injeção manual (`AppContainer`), separação estrita em pacotes (`domain/` Kotlin puro sem imports Android, `data/` via `supabase-kt` 3.x + Ktor `OkHttp` + `kotlinx.serialization`, `security/` Keystore AES-GCM + `BiometricPrompt` + `FLAG_SECURE`, `ui/` Jetpack Compose + Material 3 preto/azul + Mulish). Aproximadamente 95% das operações consomem diretamente as views `public.*_read` e RPCs `public.*` com JWT AAL2; os 3 fluxos restritos a `service_role` nas migrações (`0016`/`0033`/`0036`/`0052`) consomem 3 Supabase Edge Functions finas via `functions-kt` (`import-gateway`, `evidence-gateway`, `export-gateway`). Sem Room duplicando o PostgreSQL; modo Demo sintético (`E01`–`E06`) somente leitura + prévia para inspeção sem servidor.

**Tech Stack:** Kotlin 2.1.x, AGP 8.7.x, Gradle 8.11.x (`libs.versions.toml`), JDK 17, Android SDK 35 (`minSdk = 26`, `targetSdk = 35`), Jetpack Compose + Material 3 + Navigation Compose, `supabase-kt` 3.x (`auth-kt`, `postgrest-kt`, `functions-kt`), Ktor 3.x (`OkHttp` + `MockEngine`), `kotlinx.serialization`, `kotlinx.coroutines`, `DataStore Preferences`, `androidx.biometric`, JUnit 4, Robolectric, Compose UI Test.

**Spec:** [docs/superpowers/specs/2026-11-26-android-kotlin-refactoring-design.md](../specs/2026-11-26-android-kotlin-refactoring-design.md)

## Global Constraints

- Repositório final deve conter **somente arquivos do sistema Android** e documentação atualizada; nenhum arquivo web (`src/`, `supabase/`, `package.json`, `next.config.ts`, `playwright*`, `vitest*`, `vercel.json`) permanece após a limpeza.
- Preservar estado web final na tag git local `archive/web-v1-final` na `main`; trabalhar na branch `codex/android-kotlin-refactoring`; sem push, merge ou deploy automático.
- `minSdk = 26`, `compileSdk = 35`, `targetSdk = 35`, JDK 17 LTS, módulo único Gradle (`:app`), DI manual via `AppContainer` (sem Hilt/Dagger/Koin, sem Room espelhando PostgreSQL, sem Play Store/Firebase).
- Dinheiro exclusivamente em centavos inteiros (`Long` / `BigInteger` em somas agregadas; DTOs como string decimal inteira; `BigDecimal` apenas no parsing de entrada; proibido `Float`/`Double` monetário). Desconhecido é `null`, nunca `0`.
- Identidade visual obrigatória: tema escuro preto e azul (`#0C0A09`, `#121216`, `#18181E`, `#202028`, `#171717`, `#F2F2F2`, `#A1A1AA`, `#27272A`, `#71717A`, primária `#2563EB`, links/destaque `#60A5FA`), fonte **Mulish** empacotada localmente em `app/src/main/res/font/`, dígitos tabulares (`tnum`), sem abreviação de centavos e sem animação numérica.
- Segurança: somente `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` via `local.properties` (gitignored); **nunca** `SUPABASE_SERVICE_ROLE_KEY`, `PLUGGY_CLIENT_SECRET`, tokens, segredos TOTP ou dados reais/pessoais em código, commits, logs ou APK.
- TDD obrigatório (RED → GREEN → REFACTOR) e **Ponytail `full`** (menor solução completa, sem abstrações especulativas). Dados exclusivamente sintéticos (`E01`–`E06`) nesta etapa.
- Gate local obrigatório ao final: `./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease` (além de validação de zero arquivos web e revisão independente).

## Review Focus

1. **Parsing monetário pt-BR/ISO e overflow:** entradas `"1.234,56"`, `"0,01"`, `"-50,00"`, `"abc"`, `""`, `999999999999999` e somas multi-item > `Long.MAX_VALUE` via `BigInteger` devem retornar validação limpa sem `Double`/crash nem perda de centavos → testado na **Task 4**.
2. **Expiração de sessão / AAL1 no meio do fluxo:** resposta `MFA_REQUIRED` ou `401/AUTH_REQUIRED` de qualquer RPC/view nunca exibe saldo zerado (`R$ 0,00`) nem apaga rascunhos digitados; roteia para o desafio MFA/relogin preservando estado → testado nas **Tasks 5 e 8**.
3. **Conflito otimista (`VERSION_CONFLICT`) e idempotência (`p_key`):** quando o outro integrante altera o mesmo registro, o ViewModel preserva todos os campos digitados, impede reenvio duplicado da mesma `p_key` e exige nova prévia antes de confirmar → testado nas **Tasks 6 e 9**.
4. **Arquivos OFX/CSV adversariais e CSV Injection (OWASP):** arquivo > 2 MiB ou > 10.000 linhas, encoding Windows-1252, aspas com quebras de linha, `<!DOCTYPE` / XXE em OFX e células exportadas iniciando com `=`, `+`, `-`, `@`, `\t`, `\r` devem ser rejeitados/escapados com segurança → testado na **Task 4**.
5. **Privacidade fixa e logout sem vazamento:** com privacidade ativa, todo valor monetário renderiza exatamente `R$ •••••` (sem revelar número de dígitos); ao sair (`logout`), tokens no Keystore e caches em memória (`StateFlow`) são limpos imediatamente, impedindo exposição ao pressionar Voltar → testado nas **Tasks 5, 7 e 8**.

---

## Mapa de Estrutura Final do Repositório

```text
PRD_FINANCAS_DO_CASAL.md
AGENTS.md
README.md
docs/
  SUPABASE_CONTRATO.md
  DESIGN_SYSTEM.md
  DECISOES.md
  OPERACAO.md
  PROGRESSO.md
  VALIDACAO.md
  SKILLS.md
  superpowers/{specs,plans}/
.github/workflows/ci.yml
.gitignore
settings.gradle.kts
build.gradle.kts
gradle.properties
local.properties.example
gradlew
gradlew.bat
gradle/
  libs.versions.toml
  wrapper/{gradle-wrapper.jar,gradle-wrapper.properties}
app/
  build.gradle.kts
  proguard-rules.pro
  src/main/
    AndroidManifest.xml
    res/
      font/mulish_{regular,medium,semibold,bold}.ttf
      xml/file_paths.xml
      values/{strings.xml,themes.xml}
      drawable/ / mipmap-*/
    java/com/financasdocasal/app/
      FinancasApplication.kt
      MainActivity.kt
      di/AppContainer.kt
      domain/
        money/{Cents.kt,MoneyParser.kt,MoneyFormatter.kt,AllocationEngine.kt,SettlementCalculator.kt}
        dates/CivilDateMath.kt
        model/{CommandResult.kt,HouseholdModels.kt,TransactionModels.kt,CardModels.kt,RecurrenceModels.kt,ReconciliationModels.kt,DebtModels.kt,SettlementModels.kt,ReportModels.kt}
        importexport/{CsvParser.kt,OfxParser.kt,CsvExporter.kt,EvidenceValidator.kt}
      data/
        remote/{SupabaseClientFactory.kt,SupabaseGateway.kt}
        preferences/UserPreferencesStore.kt
        fixtures/DemoFixtures.kt
        repository/{AuthRepository.kt,HouseholdRepository.kt,TransactionsRepository.kt,CardsRepository.kt,RecurrencesRepository.kt,ReconciliationRepository.kt,DebtsRepository.kt,SettlementReportsRepository.kt}
      security/{SessionCryptoStorage.kt,BiometricLockManager.kt,LogRedactor.kt}
      ui/
        theme/{Color.kt,Type.kt,Theme.kt}
        components/{MoneyText.kt,MoneyInputField.kt,AllocationEditor.kt,ConfirmFinancialSheet.kt,FinanceCharts.kt,StateViews.kt,StatusChip.kt}
        navigation/{AppDestination.kt,FinancasAppShell.kt}
        screens/
          auth/{LoginScreen.kt,MfaScreen.kt,OnboardingScreen.kt,BiometricGate.kt,AuthViewModel.kt}
          home/{HomeScreen.kt,HomeViewModel.kt}
          transactions/{TransactionsScreen.kt,TransactionDetailScreen.kt,ManualTransactionSheet.kt,RulesScreen.kt,TransfersScreen.kt,DuplicatesScreen.kt,ImportScreen.kt,TransactionsViewModel.kt}
          accounts/{AccountsScreen.kt,CardBillsScreen.kt,CardBillDetailScreen.kt,InstallmentPlansScreen.kt,AccountsViewModel.kt}
          commitments/{CommitmentsScreen.kt,RecurrencesScreen.kt,BudgetScreen.kt,CommitmentsViewModel.kt}
          reconciliation/{ReconciliationScreen.kt,ReconciliationDetailScreen.kt,DifferenceSheet.kt,EvidenceSheet.kt,ReconciliationViewModel.kt}
          debts/{DebtsScreen.kt,DebtDetailScreen.kt,ThirdPartyCardSheet.kt,FundingLinksScreen.kt,DebtsViewModel.kt}
          settlement/{SettlementScreen.kt,ReimbursementSheet.kt,PeriodClosureScreen.kt,SettlementViewModel.kt}
          reports/{ReportsScreen.kt,ExportScreen.kt,ReportsViewModel.kt}
          settings/{SettingsScreen.kt,IncomesScreen.kt,CategoriesScreen.kt,OperationsAuditScreen.kt,SettingsViewModel.kt}
  src/test/java/com/financasdocasal/app/
    domain/...
    data/...
    security/...
    ui/...
```

---

### Task 1: Congelar contrato Supabase, criar tag de arquivo e reescrever toda a documentação

**Files:**
- Create: `docs/SUPABASE_CONTRATO.md`
- Modify: `PRD_FINANCAS_DO_CASAL.md`
- Modify: `AGENTS.md`
- Modify: `README.md`
- Modify: `docs/DESIGN_SYSTEM.md`
- Modify: `docs/DECISOES.md`
- Modify: `docs/OPERACAO.md`
- Modify: `docs/PROGRESSO.md`
- Modify: `docs/VALIDACAO.md`
- Modify: `docs/SKILLS.md`

**Interfaces:**
- Consumes: `supabase/migrations/*.sql`, `src/server/db/database.types.ts`, `src/server/*.ts`, `src/app/api/**/*.ts`, spec aprovada.
- Produces: `docs/SUPABASE_CONTRATO.md` (catálogo fechado de todas as views `public.*_read`, RPCs `public.*` com parâmetros/retornos, `CommandResult` e os 3 contratos das Edge Functions `import-gateway`, `evidence-gateway`, `export-gateway`) e documentação 100% Android do repositório.

- [ ] **Step 1: Criar tag `archive/web-v1-final` na `main` e criar branch `codex/android-kotlin-refactoring`**
  Run: `git tag -a archive/web-v1-final -m "Snapshot final da versão web (Sprints 00-11) antes da refatoração para Android Kotlin" && git checkout -b codex/android-kotlin-refactoring`
  Expected: Tag criada no HEAD da `main` e branch ativa `codex/android-kotlin-refactoring`.

- [ ] **Step 2: Extrair e escrever `docs/SUPABASE_CONTRATO.md`**
  Inspecionar `supabase/migrations/*.sql`, `src/server/commands/result.ts`, `src/server/evidence.ts`, `src/app/app/importacoes/actions.ts` e `src/app/api/reports/export/route.ts`. Documentar:
  1. Envelope `CommandResult` (`ok`, `data`, `version`, `code`, `message`, `correlationId`, `retryAfterSeconds`).
  2. Lista completa das views `public.*_read` (colunas principais e paginação 50).
  3. Lista completa das RPCs `public.*` usadas pelo cliente autenticado AAL2 (assinaturas, payloads JSON e chaves idempotentes `p_key`/`p_version`).
  4. Contratos HTTP JSON das 3 Edge Functions (`import-gateway`, `evidence-gateway`, `export-gateway`) com cabeçalho `Authorization: Bearer <jwt-aal2>`.

- [ ] **Step 3: Reescrever `PRD_FINANCAS_DO_CASAL.md` e `AGENTS.md` para Android Kotlin + Supabase**
  Atualizar todas as referências de stack (Next.js/Tailwind/shadcn/Vitest/Playwright/Vercel → Kotlin/Jetpack Compose/Material 3/`supabase-kt`/Ktor/JUnit/Robolectric/Gradle APK), mantendo intactas todas as regras financeiras (`FIN-01..60`), exemplos normativos (`E01`–`E06`), regra §12.1 de conciliação, paleta preto/azul + Mulish, TDD, Ponytail `full` e numeração `CT-01..60` (marcando Pluggy/servidor como backend/N/A no APK).

- [ ] **Step 4: Reescrever `README.md`, `docs/DESIGN_SYSTEM.md`, `docs/DECISOES.md`, `docs/OPERACAO.md`, `docs/PROGRESSO.md`, `docs/VALIDACAO.md` e `docs/SKILLS.md`**
  - `README.md`: requisitos (JDK 17, Android SDK 35), configuração de `local.properties`, `./gradlew testDebugUnitTest lintDebug assembleDebug`, instalação de APK via `adb` ou sideload.
  - `docs/DESIGN_SYSTEM.md`: tokens preto/azul + Mulish traduzidos para Material 3 / Jetpack Compose (`ColorScheme`, `Typography` com `tnum`, 5 abas inferiores, `ModalBottomSheet`, `Canvas` charts + tabela equivalente).
  - `docs/DECISOES.md`: registro formal da migração para Opção 2 (Android Cliente + Backend Supabase Separado), módulo único, DI manual, sem Room duplicado, 3 Edge Functions via `functions-kt`, modo Demo read-only+prévia e builds `debug`/`release`.
  - `docs/OPERACAO.md`: extração de `supabase/` da tag `archive/web-v1-final` via `git archive`, especificação de implantação das 3 Edge Functions no repo de backend, geração e guarda do `release.jks` (`keytool`), `keystore.properties` (fora do git), instalação/atualização do APK nos celulares do casal e recuperação de MFA.
  - `docs/PROGRESSO.md` e `docs/VALIDACAO.md`: reiniciar checklist e matriz de evidências Android, mantendo histórico resumido do marco `archive/web-v1-final`.
  - `docs/SKILLS.md`: atualizar para skills ativas (`superpowers`, `ponytail`, `android-cli`, `test-driven-development`).

- [ ] **Step 5: Verificar coerência documental (nenhuma instrução vigente mandando rodar Next.js/pnpm/Vercel)**
  Run: `Select-String -Path "AGENTS.md","README.md","docs/DESIGN_SYSTEM.md","docs/OPERACAO.md" -Pattern "pnpm verify|next\.config|vercel\.json"`
  Expected: 0 ocorrências como comando/arquitetura ativa.

- [ ] **Step 6: Commit documental**
  Run: `git add PRD_FINANCAS_DO_CASAL.md AGENTS.md README.md docs/ && git commit -m "docs: reescrever documentação e congelar contrato Supabase para Android Kotlin"`

---

### Task 2: Instalar toolchain Android local (JDK 17 + Android SDK 35)

**Files:**
- Nenhum arquivo de produto alterado (ambiente local).

**Interfaces:**
- Produces: JDK 17 (`java`/`javac`) + Android SDK em `%LOCALAPPDATA%\Android\Sdk` (`platform-tools`, `build-tools;35.0.0`, `platforms;android-35`) prontos para Gradle.

- [ ] **Step 1: Instalar Eclipse Temurin JDK 17 via `winget` (se ausente)**
  Run: `winget install --id EclipseAdoptium.Temurin.17.JDK --accept-package-agreements --accept-source-agreements --silent`
  Expected: Instalação concluída com exit 0 (ou já instalado); localizar `JAVA_HOME`.

- [ ] **Step 2: Instalar pacotes do Android SDK via `android-cli`**
  Run: `& "$env:USERPROFILE\.android\bin\android-cli.exe" sdk install platform-tools "build-tools;35.0.0" "platforms;android-35"` (ajustando sintaxe exata conforme `android-cli sdk list --all`).
  Expected: Diretórios `platform-tools`, `build-tools/35.0.0` e `platforms/android-35` existentes em `%LOCALAPPDATA%\Android\Sdk`.

- [ ] **Step 3: Verificar toolchain completo**
  Run: `java -version; & "$env:USERPROFILE\.android\bin\android-cli.exe" info; & "$env:USERPROFILE\.android\bin\android-cli.exe" sdk list`
  Expected: Java 17.x reportado e SDK 35 + build-tools + platform-tools listados como instalados.

---

### Task 3: Remover legado web/Supabase e criar scaffold Android Gradle/Kotlin/Compose na raiz

**Files:**
- Delete: `src/`, `supabase/`, `tests/`, `scripts/`, `public/`, `.next/`, `node_modules/`, `coverage/`, `playwright-report/`, `test-results/`, `.playwright-mcp/`, `package.json`, `pnpm-lock.yaml`, `next.config.ts`, `next-env.d.ts`, `tsconfig.json`, `tsconfig.tsbuildinfo`, `eslint.config.mjs`, `postcss.config.mjs`, `playwright.config.ts`, `playwright.performance.config.ts`, `vitest.config.ts`, `vercel.json`, `components.json`, `.node-version`, `.npmrc`, `.prettierrc.json`, `.prettierignore`, `.env.example`, `.env.local`
- Create: `settings.gradle.kts`, `build.gradle.kts`, `gradle.properties`, `gradle/libs.versions.toml`, `gradlew`, `gradlew.bat`, `gradle/wrapper/*`, `local.properties.example`, `.gitignore`, `.github/workflows/ci.yml`
- Create: `app/build.gradle.kts`, `app/proguard-rules.pro`, `app/src/main/AndroidManifest.xml`, `app/src/main/res/values/strings.xml`, `app/src/main/res/values/themes.xml`, `app/src/main/res/xml/file_paths.xml`, `app/src/main/res/font/mulish_*.ttf`, `app/src/main/res/drawable/*`
- Create: `app/src/main/java/com/financasdocasal/app/FinancasApplication.kt`, `app/src/main/java/com/financasdocasal/app/MainActivity.kt`
- Test: `app/src/test/java/com/financasdocasal/app/BuildConfigContractTest.kt`

**Interfaces:**
- Produces: Projeto Gradle `:app` compilável com `BuildConfig.SUPABASE_URL`, `BuildConfig.SUPABASE_PUBLISHABLE_KEY`, `BuildConfig.DEMO_ALLOWED`, `debug` + `release` (assinável via `keystore.properties` fora do git), fonte Mulish local e CI GitHub Actions Android.

- [ ] **Step 1: Salvar arquivos da fonte Mulish local (se já presentes em `public/` ou `src/`) em staging antes da limpeza (ou baixar/copiar OFL Mulish para `app/src/main/res/font/`)**
  Conferir se há `.ttf`/`.woff2` de Mulish no repo antes de apagar `src/`/`public/`.

- [ ] **Step 2: Remover todos os arquivos e pastas do legado web/Supabase**
  Remover todos os itens listados em `Delete`, preservando `.git/`, `PRD_FINANCAS_DO_CASAL.md`, `AGENTS.md`, `README.md` e `docs/`. Conferir com `git status`.

- [ ] **Step 3: Criar scaffold Gradle/Android na raiz com `libs.versions.toml`, Gradle Wrapper e `app/build.gradle.kts`**
  Configurar:
  - `minSdk = 26`, `compileSdk = 35`, `targetSdk = 35`, `applicationId = "com.financasdocasal.app"`.
  - Dependências estáveis fixadas no `libs.versions.toml`: Compose BOM, Material 3, Navigation Compose, Lifecycle ViewModel Compose, `supabase-kt` (`auth-kt`, `postgrest-kt`, `functions-kt`), Ktor (`ktor-client-okhttp`, `ktor-client-mock`), `kotlinx-serialization-json`, `kotlinx-coroutines-android`, `datastore-preferences`, `androidx.biometric`, `androidx.browser` (Custom Tabs), JUnit 4, Robolectric, `ui-test-junit4`, `coroutines-test`.
  - Leitura segura de `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` de `local.properties` (fallback vazio em CI sem segredos) e rejeição explícita se qualquer propriedade contendo `SERVICE_ROLE` ou `PLUGGY_CLIENT_SECRET` existir no `BuildConfig`.
  - `buildTypes`: `debug` (`isDebuggable = true`) e `release` (`isDebuggable = false`, `isMinifyEnabled = true`, `proguard-rules.pro`, signingConfig lido apenas se `keystore.properties` existir).
  - `AndroidManifest.xml`: `INTERNET`, `ACCESS_NETWORK_STATE`, `FileProvider`, `intent-filter` deep link `financasdocasal://auth/callback`, `allowBackup="false"`.
  - `.github/workflows/ci.yml`: Ubuntu 24.04 + JDK 17 + cache Gradle + `./gradlew testDebugUnitTest lintDebug assembleDebug` (permissions `contents: read`, sem secrets de produção).

- [ ] **Step 4: Escrever teste RED `BuildConfigContractTest` e rodar**
  Testar:
  - `BuildConfig` não declara nenhum campo `SERVICE_ROLE` ou `PLUGGY_SECRET` (inspeção por reflexão).
  - `AndroidManifest` tem `allowBackup=false` e scheme `financasdocasal`.
  Run: `./gradlew testDebugUnitTest --tests "*BuildConfigContractTest"`

- [ ] **Step 5: Validar build completo da fundação Android (GREEN)**
  Run: `./gradlew testDebugUnitTest lintDebug assembleDebug`
  Expected: `BUILD SUCCESSFUL` e APK gerado em `app/build/outputs/apk/debug/app-debug.apk`.

- [ ] **Step 6: Commit da fundação Android**
  Run: `git add -A && git commit -m "chore: US-00-02 remover legado web e criar scaffold Android Kotlin/Compose"`

---

### Task 4: Domínio financeiro puro em Kotlin (`domain/`)

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/domain/money/Cents.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/money/MoneyParser.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/money/MoneyFormatter.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/money/AllocationEngine.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/money/SettlementCalculator.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/dates/CivilDateMath.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/model/CommandResult.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/importexport/CsvParser.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/importexport/OfxParser.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/importexport/CsvExporter.kt`
- Create: `app/src/main/java/com/financasdocasal/app/domain/importexport/EvidenceValidator.kt`
- Test: `app/src/test/java/com/financasdocasal/app/domain/money/MoneyAndAllocationTest.kt`
- Test: `app/src/test/java/com/financasdocasal/app/domain/dates/CivilDateMathTest.kt`
- Test: `app/src/test/java/com/financasdocasal/app/domain/importexport/ImportExportAndEvidenceTest.kt`

**Interfaces:**
- Produces:
  - `Cents(val value: Long)` + `MoneyParser.parseBrlToCents(raw: String): Result<Cents>` + `MoneyParser.parseDtoCents(raw: String?): Cents?` + `MoneyParser.sumExact(values: List<Cents>): BigInteger`
  - `MoneyFormatter.formatBrl(cents: Cents?, hidden: Boolean = false): String` (retorna `"R$ •••••"` se `hidden`, `"Não informado"` se `null`, `"R$ 1.234,56"` ou `"-R$ 50,00"` se presente)
  - `AllocationEngine.splitByWeights(total: Cents, weights: List<Long>): List<Cents>`, `splitInstallments(total: Cents, count: Int): List<Cents>`, `allocateCumulative(alreadyUsed: List<Cents>, newPayment: Cents, capacities: List<Cents>): List<Cents>` (Hamilton + proteção contra paradoxo do Alabama)
  - `SettlementCalculator.computeNetCredit(contributions: Pair<Cents, Cents>, responsibilities: Pair<Cents, Cents>): Pair<Cents, Cents>` (soma zero, `E01`)
  - `CivilDateMath.anchoredDueDate(anchorDay: Int, period: YearMonth): LocalDate`, `lastInstallmentDueDate(firstDue: LocalDate, anchorDay: Int, count: Int): LocalDate`
  - `CsvParser.parse(bytes: ByteArray, encoding: Charset, delimiter: Char): Result<ParsedStatement>` (limite 2 MiB / 10.000 linhas)
  - `OfxParser.parse(bytes: ByteArray): Result<ParsedStatement>` (FITID por conta, rejeita `<!DOCTYPE`)
  - `CsvExporter.toCsvBytes(headers: List<String>, rows: List<List<String>>): ByteArray` (UTF-8 BOM, `;`, prefixo `'` em células `= + - @ \t \r`)
  - `EvidenceValidator.validate(fileName: String, bytes: ByteArray): Result<ValidatedEvidence>` (PDF/JPEG/PNG por magic bytes, ≤ 5 MiB, SHA-256)
  - `sealed interface CommandResult<out T>` (`Ok(data, version, correlationId)`, `Failure(code, message, correlationId, retryAfterSeconds)`)

- [ ] **Step 1: Escrever testes RED de dinheiro, rateio, datas e Review Focus #1**
  Em `MoneyAndAllocationTest` e `CivilDateMathTest`, testar:
  - Parsing pt-BR/ISO (`"1.234,56"` → `123456`, `"0,01"` → `1`, `"-50,00"` → `-5000`, `"abc"`/`""` → erro, magnitude `999_999_999_999_999`, soma `BigInteger` > `Long.MAX_VALUE`).
  - Privacidade: `formatBrl(Cents(1), hidden = true) == "R$ •••••"` e `formatBrl(Cents(999999999), hidden = true) == "R$ •••••"` (mesmo comprimento!).
  - `E01`: resultado exato `43000` (R$ 430,00) a receber por A / `-43000` para B.
  - `FIN-04`: `100000 / 3` → `33333, 33333, 33334` (residuais nas últimas); `80000` com pesos `700000/300000` → `56000/24000`; `INCOME_RATIO` com renda total zero → erro.
  - `FIN-06` + Paradoxo do Alabama (US-06-03): pesos `1500/1500/900/500/500/200`, usados `25` (`7/7/4/3/3/1`), novo pagamento `1` → nenhum delta negativo, soma exata `1`, capacidades respeitadas.
  - `FIN-29`: âncora dia `31` em `2026-01`, `2026-02` (`28`), `2026-03` (`31`), `2026-04` (`30`), `2028-02` bissexto (`29`).

- [ ] **Step 2: Escrever testes RED de OFX/CSV, OWASP CSV Injection e anexos (Review Focus #4)**
  Em `ImportExportAndEvidenceTest`, testar:
  - CSV > 2 MiB ou > 10.000 linhas → rejeitado com mensagem clara.
  - CSV Windows-1252 com `;`, aspas e quebra de linha interna na descrição → preservado intacto.
  - OFX com FITID por conta e duas linhas válidas idênticas preservadas; OFX contendo `<!DOCTYPE foo [<!ENTITY ...>]>` → rejeitado.
  - `CsvExporter`: células `"=CMD|..."`, `"+1+1"`, `"-2"`, `"@SUM(A1)"`, `"\t=1"` recebem escape seguro e saída começa com UTF-8 BOM.
  - `EvidenceValidator`: PDF/JPEG/PNG válidos com magic bytes reais passam com SHA-256; arquivo `.pdf` com bytes de texto/EXE (MIME falsificado) ou > 5 MiB é rejeitado.

- [ ] **Step 3: Executar testes e confirmar RED**
  Run: `./gradlew testDebugUnitTest --tests "com.financasdocasal.app.domain.*"`
  Expected: FAIL (classes ainda não existem).

- [ ] **Step 4: Implementar todo o pacote `domain/` (Kotlin puro, zero imports `android.*`)**
  Implementar as classes listadas em `Files`, respeitando `FIN-01..60`.

- [ ] **Step 5: Executar testes e confirmar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "com.financasdocasal.app.domain.*"`
  Expected: PASS 100%.

- [ ] **Step 6: Commit do domínio puro**
  Run: `git add app/src/main/java/com/financasdocasal/app/domain app/src/test/java/com/financasdocasal/app/domain && git commit -m "feat: US-03-01 implementar domínio financeiro puro, datas civis e parsers OFX/CSV"`

---

### Task 5: Camada Supabase, Autenticação/MFA (AAL2) e Segurança no Aparelho

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/security/SessionCryptoStorage.kt`
- Create: `app/src/main/java/com/financasdocasal/app/security/BiometricLockManager.kt`
- Create: `app/src/main/java/com/financasdocasal/app/security/LogRedactor.kt`
- Create: `app/src/main/java/com/financasdocasal/app/data/preferences/UserPreferencesStore.kt`
- Create: `app/src/main/java/com/financasdocasal/app/data/remote/SupabaseClientFactory.kt`
- Create: `app/src/main/java/com/financasdocasal/app/data/remote/SupabaseGateway.kt`
- Create: `app/src/main/java/com/financasdocasal/app/data/repository/AuthRepository.kt`
- Test: `app/src/test/java/com/financasdocasal/app/security/SecurityAndRedactorTest.kt`
- Test: `app/src/test/java/com/financasdocasal/app/data/remote/SupabaseGatewayAndAuthTest.kt`

**Interfaces:**
- Consumes: `CommandResult`, `BuildConfig`
- Produces:
  - `interface RemoteGateway` (`rpc(name, params)`, `selectView(view, filters, limit, offset)`, `invokeFunction(name, body)`, `invokeFunctionBytes(name, body)`) + `SupabaseGateway`
  - `class AuthRepository` (`sessionState: StateFlow<AuthSessionState>`, `signInWithEmail`, `buildGoogleOAuthUri`, `handleAuthCallback`, `enrollTotp`, `verifyTotp`, `loadMembershipAndOnboarding`, `acceptSharedPolicy`, `saveOnboarding`, `signOut`)
  - `enum class AuthGateState { UNAUTHENTICATED, MFA_ENROLL_REQUIRED, MFA_CHALLENGE_REQUIRED, ONBOARDING_REQUIRED, READY_AAL2, DEMO_MODE }`
  - `class UserPreferencesStore` (`preferences: Flow<UserPreferences>`, `setPrivacyHidden`, `setSelectedPeriod`, `setPerspective`, `setBiometricEnabled`, `setFlagSecureEnabled`)
  - `LogRedactor.redact(input: String): String`

- [ ] **Step 1: Escrever testes RED de segurança e gateway Supabase (Review Focus #2 e #5)**
  - `SecurityAndRedactorTest`: `LogRedactor` remove JWT (`eyJ...`), `Bearer ...`, `totp`, `secret`, `password`, e-mails; criptografia de sessão round-trip e limpeza total no `clear()`.
  - `SupabaseGatewayAndAuthTest` (com Ktor `MockEngine`):
    - Envelope `CommandResult` mapeia `ok=true`, `VERSION_CONFLICT`, `MFA_REQUIRED`, `FORBIDDEN`, `RATE_LIMITED` (com `retryAfterSeconds`) e `IOException` → `OFFLINE`.
    - Usuário autenticado em `aal1` resulta em `AuthGateState.MFA_CHALLENGE_REQUIRED` (ou `MFA_ENROLL_REQUIRED`) e **nunca** `READY_AAL2`.
    - Chamada RPC que retorna `MFA_REQUIRED` em sessão ativa emite evento de re-autenticação MFA sem mascarar como lista vazia.
    - `signOut()` limpa sessão cifrada e redefine `sessionState` para `UNAUTHENTICATED`.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*SecurityAndRedactorTest" --tests "*SupabaseGatewayAndAuthTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar `security/`, `UserPreferencesStore`, `SupabaseClientFactory`, `SupabaseGateway` e `AuthRepository`**
  - `SupabaseClientFactory` usa apenas `BuildConfig.SUPABASE_URL` e `BuildConfig.SUPABASE_PUBLISHABLE_KEY` com Ktor `OkHttp` e PKCE (`financasdocasal://auth/callback`).
  - `SessionCryptoStorage` usa Android Keystore AES-256-GCM (com fallback em memória apenas para testes JVM).

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*SecurityAndRedactorTest" --tests "*SupabaseGatewayAndAuthTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/security app/src/main/java/com/financasdocasal/app/data/preferences app/src/main/java/com/financasdocasal/app/data/remote app/src/main/java/com/financasdocasal/app/data/repository/AuthRepository.kt app/src/test/ && git commit -m "feat: US-01-02 implementar cliente Supabase, Auth/MFA AAL2 e segurança local"`

---

### Task 6: Modelos, Repositórios de Domínio, Modo Demo (`E01`–`E06`) e `AppContainer`

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/domain/model/{HouseholdModels.kt,TransactionModels.kt,CardModels.kt,RecurrenceModels.kt,ReconciliationModels.kt,DebtModels.kt,SettlementModels.kt,ReportModels.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/data/repository/{HouseholdRepository.kt,TransactionsRepository.kt,CardsRepository.kt,RecurrencesRepository.kt,ReconciliationRepository.kt,DebtsRepository.kt,SettlementReportsRepository.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/data/fixtures/DemoFixtures.kt`
- Create: `app/src/main/java/com/financasdocasal/app/di/AppContainer.kt`
- Modify: `app/src/main/java/com/financasdocasal/app/FinancasApplication.kt`
- Test: `app/src/test/java/com/financasdocasal/app/data/repository/RepositoriesContractTest.kt`

**Interfaces:**
- Consumes: `RemoteGateway`, `Cents`, `CommandResult`, `docs/SUPABASE_CONTRATO.md`
- Produces: Todos os 7 repositórios tipados + `DemoFixtures` (somente leitura + prévia para `E01`–`E06`) + `AppContainer` com alternância limpa entre `SupabaseGateway` real e `DemoGateway` (que devolve `DemoFixtures` nas leituras/prévias e `Failure(FORBIDDEN, "Modo demonstração — conecte ao Supabase para salvar alterações")` em comandos de gravação).

- [ ] **Step 1: Escrever testes RED de contratos dos repositórios (Review Focus #3)**
  Em `RepositoriesContractTest` usando Ktor `MockEngine`:
  - Validar nomes exatos das views `*_read` e RPCs de `docs/SUPABASE_CONTRATO.md` para os 7 domínios (rendas/contas/categorias, revisão/regras/transferências/duplicados/importação `import-gateway`, faturas/parcelamentos/quitação/estornos, recorrências/calendário/orçamento, conciliação/diferenças/evidências `evidence-gateway`/reversões, empréstimos/cartões de terceiros/`funding_links`, acerto/reembolsos/fechamento/relatórios/`export-gateway`).
  - Validar envio explícito de `p_version` e `p_key` (UUID) nos comandos de escrita e propagação de `VERSION_CONFLICT`.
  - Validar que `DemoGateway` retorna `E01`–`E06` consistentes nas leituras e bloqueia gravações com mensagem honesta.
  - Validar verificação `SHA-256` na exportação paginada (`export-gateway`) antes de montar o CSV.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*RepositoriesContractTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar modelos `@Serializable`, repositórios, `DemoFixtures` e `AppContainer`**
  Manter os repositórios enxutos (sem boilerplate de UseCase redundante onde há apenas 1 chamada direta — Ponytail `full`).

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*RepositoriesContractTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/domain/model app/src/main/java/com/financasdocasal/app/data app/src/main/java/com/financasdocasal/app/di app/src/main/java/com/financasdocasal/app/FinancasApplication.kt app/src/test/ && git commit -m "feat: US-03-05 implementar repositórios Supabase, modo Demo E01-E06 e AppContainer"`

---

### Task 7: Design System Preto & Azul + Mulish, Componentes Financeiros e Shell de Navegação

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/ui/theme/{Color.kt,Type.kt,Theme.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/ui/components/{MoneyText.kt,MoneyInputField.kt,AllocationEditor.kt,ConfirmFinancialSheet.kt,FinanceCharts.kt,StateViews.kt,StatusChip.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/ui/navigation/{AppDestination.kt,FinancasAppShell.kt}`
- Test: `app/src/test/java/com/financasdocasal/app/ui/components/DesignSystemAndComponentsTest.kt`

**Interfaces:**
- Consumes: `Cents`, `MoneyFormatter`, `MoneyParser`, `AllocationEngine`, `UserPreferences`
- Produces: `FinancasTheme`, `MoneyText`, `MoneyInputField`, `AllocationEditor`, `ConfirmFinancialSheet` (previne duplo clique e exige motivo quando configurado), `CategoryBreakdownChart` & `PlannedVsPaidChart` (Compose `Canvas` + tabela equivalente + callback de drill-down), `StateViews`, `StatusChip`, `AppDestination` (5 abas: Início, Lançamentos, Contas, Compromissos, Acerto) e `FinancasAppShell`.

- [ ] **Step 1: Escrever testes RED de UI Compose com Robolectric (360dp, Review Focus #5)**
  Testar:
  - `MoneyText`: quando `privacyHidden = true`, exibe `"R$ •••••"` para `R$ 0,01` e `R$ 999.999,99` igualmente; quando `null`, exibe `"Não informado"` (nunca `"R$ 0,00"`).
  - `ConfirmFinancialSheet`: enquanto `isSubmitting = true`, botão Confirmar fica desabilitado (sem duplo submit).
  - `CategoryBreakdownChart`: renderiza legenda/gráfico E tabela equivalente com os mesmos valores e dispara drill-down ao tocar em uma categoria.
  - `FinancasAppShell`: exibe as 5 abas inferiores com rótulos claros e toggle de privacidade na Top Bar.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*DesignSystemAndComponentsTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar tema preto/azul + Mulish (`#0C0A09`, `#121216`, `#18181E`, `#202028`, `#2563EB`, `#60A5FA`), componentes e `FinancasAppShell`**

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*DesignSystemAndComponentsTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/ui/theme app/src/main/java/com/financasdocasal/app/ui/components app/src/main/java/com/financasdocasal/app/ui/navigation app/src/test/ && git commit -m "feat: US-02-01 implementar design system preto/azul Mulish e shell mobile"`

---

### Task 8: Fluxo de Acesso (Login, MFA TOTP AAL2, Onboarding, Biometria) e Tela Início

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/auth/{AuthViewModel.kt,LoginScreen.kt,MfaScreen.kt,OnboardingScreen.kt,BiometricGate.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/home/{HomeViewModel.kt,HomeScreen.kt}`
- Modify: `app/src/main/java/com/financasdocasal/app/MainActivity.kt`
- Test: `app/src/test/java/com/financasdocasal/app/ui/screens/AuthAndHomeTest.kt`

**Interfaces:**
- Consumes: `AuthRepository`, `SettlementReportsRepository`, `RecurrencesRepository`, `UserPreferencesStore`, `BiometricLockManager`, `FinancasAppShell`
- Produces: Fluxo completo de entrada (`Login` → `MFA TOTP` → `Onboarding` → `BiometricGate` → `HomeScreen`) ligado na `MainActivity` com suporte a deep link PKCE e `FLAG_SECURE`.

- [ ] **Step 1: Escrever testes RED de Auth/MFA e Home (Review Focus #2 e #5)**
  - Usuário AAL1 fica retido em `MfaScreen` e não acessa `HomeScreen`.
  - Logout em `AuthViewModel` limpa estado em memória do `HomeViewModel` e retorna para `LoginScreen`.
  - `HomeScreen` em modo Demo exibe os 4 indicadores principais (`E03`/`E01`), pendências, 2 gráficos + tabelas equivalentes e respeita privacidade.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*AuthAndHomeTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar `AuthViewModel`, telas de acesso, `HomeViewModel`, `HomeScreen` e integração em `MainActivity`**
  - Em `MfaScreen`, nunca exibir a chave secreta TOTP em logs nem pré-preencher; oferecer QR Code (desenhado localmente ou URI `otpauth://`) + botão explícito "Copiar chave" com aviso.
  - Em `MainActivity`, aplicar `WindowManager.LayoutParams.FLAG_SECURE` quando a preferência estiver ativa e rotear `onNewIntent` do callback PKCE.

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*AuthAndHomeTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/ui/screens/auth app/src/main/java/com/financasdocasal/app/ui/screens/home app/src/main/java/com/financasdocasal/app/MainActivity.kt app/src/test/ && git commit -m "feat: US-01-03 implementar login, MFA TOTP AAL2, onboarding e tela Início"`

---

### Task 9: Módulo Lançamentos, Revisão, Regras, Transferências, Duplicados e Importação OFX/CSV

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/transactions/{TransactionsViewModel.kt,TransactionsScreen.kt,TransactionDetailScreen.kt,ManualTransactionSheet.kt,RulesScreen.kt,TransfersScreen.kt,DuplicatesScreen.kt,ImportScreen.kt}`
- Modify: `app/src/main/java/com/financasdocasal/app/ui/navigation/FinancasAppShell.kt`
- Test: `app/src/test/java/com/financasdocasal/app/ui/screens/TransactionsFlowTest.kt`

**Interfaces:**
- Consumes: `TransactionsRepository`, `HouseholdRepository`, `CsvParser`, `OfxParser`, `AllocationEditor`, `ConfirmFinancialSheet`
- Produces: Fluxo completo da aba **Lançamentos** (fila paginada, lote com prévia, detalhe, manual, regras com undo, transferências bilaterais, duplicados/merge/reversão e importação OFX/CSV via SAF).

- [ ] **Step 1: Escrever testes RED (incluindo Review Focus #3 — `VERSION_CONFLICT` preservando rascunho)**
  - Editar classificação/regra e receber `VERSION_CONFLICT` preserva todos os campos digitados, exibe banner de conflito e exige nova prévia antes de reenviar com nova `p_key`.
  - Lançamento manual em conta conjunta sem pagador explícito é bloqueado na validação.
  - Seleção em lote limpa ao mudar filtro/página e exige prévia antes de confirmar.
  - Importação OFX/CSV valida arquivo localmente antes do envio ao `import-gateway` e permite desfazer lote elegível.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*TransactionsFlowTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar `TransactionsViewModel` e as telas do módulo de Lançamentos**

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*TransactionsFlowTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/ui/screens/transactions app/src/main/java/com/financasdocasal/app/ui/navigation app/src/test/ && git commit -m "feat: US-05-01 implementar lançamentos, regras, transferências, duplicados e OFX/CSV"`

---

### Task 10: Módulo Contas, Cartões Próprios, Faturas e Parcelamentos

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/accounts/{AccountsViewModel.kt,AccountsScreen.kt,CardBillsScreen.kt,CardBillDetailScreen.kt,InstallmentPlansScreen.kt}`
- Modify: `app/src/main/java/com/financasdocasal/app/ui/navigation/FinancasAppShell.kt`
- Test: `app/src/test/java/com/financasdocasal/app/ui/screens/AccountsAndCardsFlowTest.kt`

**Interfaces:**
- Consumes: `HouseholdRepository`, `CardsRepository`, `AllocationEngine`, `ConfirmFinancialSheet`
- Produces: Aba **Contas** (contas `BANK`/`CASH`/`CREDIT_CARD`, faturas com cobertura incompleta, quitação integral/parcial/`REVIEW_PENDING`, estornos/encargos/saldo carregado e planos de parcelamento com adoção/vínculo).

- [ ] **Step 1: Escrever testes RED de Contas, Faturas e Parcelamentos**
  - Fatura com total `null` exibe `"Não informado"` e cobertura `UNKNOWN`, nunca `R$ 0,00`.
  - Quitação parcial de fatura mista exibe prévia proporcional/explícita, fração pendente e ambos os pagadores.
  - Estorno parcial e saldo carregado preservam origem sem duplicar consumo.
  - Plano de parcelamento (1.200 em 6x) exibe 200 por competência e total informativo separado.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*AccountsAndCardsFlowTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar `AccountsViewModel` e telas de Contas/Faturas/Parcelamentos**

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*AccountsAndCardsFlowTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/ui/screens/accounts app/src/main/java/com/financasdocasal/app/ui/navigation app/src/test/ && git commit -m "feat: US-06-03 implementar contas, faturas, quitação, estornos e parcelamentos"`

---

### Task 11: Módulo Compromissos (Recorrências, Calendário/Lista, Orçamento) e Conciliação + Evidências

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/commitments/{CommitmentsViewModel.kt,CommitmentsScreen.kt,RecurrencesScreen.kt,BudgetScreen.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/reconciliation/{ReconciliationViewModel.kt,ReconciliationScreen.kt,ReconciliationDetailScreen.kt,DifferenceSheet.kt,EvidenceSheet.kt}`
- Modify: `app/src/main/java/com/financasdocasal/app/ui/navigation/FinancasAppShell.kt`
- Test: `app/src/test/java/com/financasdocasal/app/ui/screens/CommitmentsAndReconciliationTest.kt`

**Interfaces:**
- Consumes: `RecurrencesRepository`, `ReconciliationRepository`, `EvidenceValidator`, `ConfirmFinancialSheet`
- Produces: Aba **Compromissos** (Lista/Calendário unificados, avisos internos, wizard de recorrências, orçamento/projeção sem duplicidade, fila de conciliação §12.1, diferenças `E02`/`E03`, comprovantes privados via SAF + `evidence-gateway` e reversão auditada).

- [ ] **Step 1: Escrever testes RED de Compromissos e Conciliação**
  - Lista e Calendário leem a mesma coleção de ocorrências; default mobile é Lista; atrasada sem movimento não exibe rótulo de inadimplência comprovada.
  - Sugestões de conciliação (§12.1) exibem evidências legíveis (nunca `"95% de certeza"`), máximo 5 candidatos e desabilitam movimento bancário não liquidado.
  - Explicação de diferença (`E02`: `E0=2500`, `E=2625`, `P=2680`, multa `55`) separa reajuste de encargo evitável bruto e valida `U = 0` para baixa integral.
  - Upload de comprovante rejeita MIME/magic bytes inválidos ou > 5 MiB antes de chamar `evidence-gateway`.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*CommitmentsAndReconciliationTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar `CommitmentsViewModel`, `ReconciliationViewModel` e telas correspondentes**

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*CommitmentsAndReconciliationTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/ui/screens/commitments app/src/main/java/com/financasdocasal/app/ui/screens/reconciliation app/src/main/java/com/financasdocasal/app/ui/navigation app/src/test/ && git commit -m "feat: US-08-05 implementar recorrências, calendário, orçamento, conciliação e comprovantes"`

---

### Task 12: Módulo Terceiros (Empréstimos em Dinheiro, Cartões de Terceiros e `funding_links`)

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/debts/{DebtsViewModel.kt,DebtsScreen.kt,DebtDetailScreen.kt,ThirdPartyCardSheet.kt,FundingLinksScreen.kt}`
- Modify: `app/src/main/java/com/financasdocasal/app/ui/navigation/FinancasAppShell.kt`
- Test: `app/src/test/java/com/financasdocasal/app/ui/screens/DebtsFlowTest.kt`

**Interfaces:**
- Consumes: `DebtsRepository`, `CivilDateMath`, `ConfirmFinancialSheet`
- Produces: Telas de credores externos, empréstimos em dinheiro (novo ou saldo inicial), cartões de terceiros (dois calendários independentes `E04`/`E05`), devoluções/antecipação, renegociação/perdão e vínculos `funding_links` (`E06`).

- [ ] **Step 1: Escrever testes RED de Empréstimos, Cartões de Terceiros e `funding_links`**
  - `E05` (compra 2.400 em 6x, reembolso em 3x de 800): exibe dois calendários distintos mantendo total econômico e dívida externa iguais a R$ 2.400,00.
  - `E06`: vínculo `funding_links` sinaliza origem financiada e impede acerto duplo; pendências de origem aparecem visíveis.
  - Renegociação preserva parcelas pagas; perdão exige motivo e confirmação explícita.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*DebtsFlowTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar `DebtsViewModel` e telas de Terceiros**

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*DebtsFlowTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/ui/screens/debts app/src/main/java/com/financasdocasal/app/ui/navigation app/src/test/ && git commit -m "feat: US-09-05 implementar empréstimos, cartões de terceiros e funding_links"`

---

### Task 13: Módulo Acerto, Fechamento, Relatórios, Exportação CSV e Configurações

**Files:**
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/settlement/{SettlementViewModel.kt,SettlementScreen.kt,ReimbursementSheet.kt,PeriodClosureScreen.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/reports/{ReportsViewModel.kt,ReportsScreen.kt,ExportScreen.kt}`
- Create: `app/src/main/java/com/financasdocasal/app/ui/screens/settings/{SettingsViewModel.kt,SettingsScreen.kt,IncomesScreen.kt,CategoriesScreen.kt,OperationsAuditScreen.kt}`
- Modify: `app/src/main/java/com/financasdocasal/app/ui/navigation/FinancasAppShell.kt`
- Test: `app/src/test/java/com/financasdocasal/app/ui/screens/SettlementReportsAndSettingsTest.kt`

**Interfaces:**
- Consumes: `SettlementReportsRepository`, `HouseholdRepository`, `AuthRepository`, `UserPreferencesStore`, `CsvExporter`, `FinanceCharts`, `ConfirmFinancialSheet`
- Produces: Aba **Acerto** (painel bilateral `E01`, saldo inicial, reembolsos, fechamento/reabertura), **Relatórios & Exportação CSV** (gráficos + tabela + SAF) e **Configurações** (rendas mensais, categorias, operação/conexões somente leitura, auditoria, biometria/`FLAG_SECURE`, logout).

- [ ] **Step 1: Escrever testes RED de Acerto, Fechamento, Relatórios e Configurações**
  - Painel de acerto exibe `R$ 430,00` (`E01`) separando confirmado, provisório e previsão; reembolso exige destino explícito para excedente.
  - Fechamento exige aceite de cada grupo de pendência com justificativa e bloqueia quando há erro de integridade.
  - Relatório `E03` exibe encargos evitáveis brutos (`R$ 55,00`), descontos separados (`R$ 5,00`), pendentes (`R$ 180,00`, nunca como economia) e `"Não calculável"` quando renda confirmada está ausente/zero.
  - Exportação CSV pagina via `export-gateway`, confere `SHA-256` e gera bytes protegidos contra formula injection.

- [ ] **Step 2: Rodar RED**
  Run: `./gradlew testDebugUnitTest --tests "*SettlementReportsAndSettingsTest"`
  Expected: FAIL.

- [ ] **Step 3: Implementar `SettlementViewModel`, `ReportsViewModel`, `SettingsViewModel` e todas as telas correspondentes**

- [ ] **Step 4: Rodar GREEN**
  Run: `./gradlew testDebugUnitTest --tests "*SettlementReportsAndSettingsTest"`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add app/src/main/java/com/financasdocasal/app/ui/screens/settlement app/src/main/java/com/financasdocasal/app/ui/screens/reports app/src/main/java/com/financasdocasal/app/ui/screens/settings app/src/main/java/com/financasdocasal/app/ui/navigation app/src/test/ && git commit -m "feat: US-10-05 implementar acerto, fechamento, relatórios, exportação CSV e configurações"`

---

### Task 14: Hardening Final, Verificação Integrada do APK e Revisão Independente

**Files:**
- Modify: `docs/VALIDACAO.md`
- Modify: `docs/PROGRESSO.md`
- Modify: `app/proguard-rules.pro` (se R8 exigir ajuste)

**Interfaces:**
- Consumes: Todo o projeto Android concluído nas Tasks 1–13.
- Produces: APK `debug` e `release` compilados, suíte completa aprovada, auditoria de ausência de legado web/segredos, parecer `APPROVED` de revisor independente somente leitura e evidências registradas em `docs/VALIDACAO.md` e `docs/PROGRESSO.md`.

- [ ] **Step 1: Verificar higiene do repositório (zero arquivos web/Node/Supabase e zero segredos)**
  Run: `Get-ChildItem -Force | Select-Object Name` e busca por `SUPABASE_SERVICE_ROLE_KEY`, `PLUGGY_CLIENT_SECRET`, `Double` em `domain/money`.
  Expected: Somente arquivos Android + documentação; 0 ocorrências proibidas.

- [ ] **Step 2: Executar gate completo Android (`testDebugUnitTest`, `lintDebug`, `assembleDebug`, `assembleRelease`)**
  Run: `./gradlew clean testDebugUnitTest lintDebug assembleDebug assembleRelease`
  Expected: `BUILD SUCCESSFUL`, 0 testes falhando, 0 erros de Lint, APKs gerados em `app/build/outputs/apk/debug/app-debug.apk` e `app/build/outputs/apk/release/`.

- [ ] **Step 3: Revisão independente somente leitura**
  Despachar subagente somente leitura (`research`) para conferir o repositório completo contra `PRD_FINANCAS_DO_CASAL.md`, `docs/DESIGN_SYSTEM.md`, `docs/SUPABASE_CONTRATO.md` e os 5 pontos de Review Focus. Corrigir quaisquer achados com TDD e reexecutar o Step 2 até parecer `APPROVED`.

- [ ] **Step 4: Registrar evidências reais em `docs/VALIDACAO.md` e `docs/PROGRESSO.md`**
  Registrar comandos realmente executados, contagens de testes, tamanho/caminho dos APKs gerados e listar explicitamente a homologação contra o Supabase ao vivo (Google PKCE, TOTP AAL2 real e 3 Edge Functions implantadas no repo de backend) como gate pós-provisionamento ainda não executado (`NOT_RUN`).

- [ ] **Step 5: Commit final da entrega**
  Run: `git add -A && git commit -m "chore: US-11-04 validar APK final, lint, testes e evidências Android"`
