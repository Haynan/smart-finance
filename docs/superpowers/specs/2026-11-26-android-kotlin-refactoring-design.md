# Design — Refatoração Completa do Finanças do Casal para Android Nativo (Kotlin / APK) com Backend Supabase

**Data:** 26/11/2026  
**Tamanho do trabalho:** Projeto completo (refatoração integral da camada de aplicação para Android nativo Kotlin, consumindo o backend Supabase já validado)  
**Status:** Revisado tecnicamente; aguardando aprovação do proprietário

---

## 1. Intenção e o Porquê

O **Finanças do Casal** existe hoje como um sistema web full-stack (Next.js 16 + TypeScript + Supabase PostgreSQL + Vercel) com as Sprints 00–11 implementadas e **53 migrações SQL** (RLS, constraints, views `security_invoker` e RPCs transacionais) já validadas.

O proprietário está migrando de carreira para **desenvolvimento Android** e decidiu transformar este projeto pessoal em um **aplicativo Android nativo em Kotlin (APK)** para adquirir experiência prática real na plataforma Android, mantendo **todas as funcionalidades reais** para uso diário dele e de sua esposa.

Decisões centrais fechadas com o proprietário:
- **Repositório 100% Android:** ao final da refatoração, este repositório (`smart-finance`) deve conter **somente arquivos do sistema Android** (Gradle, Kotlin, recursos, testes, CI Android e documentação atualizada). Todo o legado web (`src/`, `package.json`, Next.js, Playwright, Vitest, Vercel) e a pasta `supabase/` (preservada em tag git para extração ao repositório separado de backend) serão removidos deste repositório.
- **Sincronização real sem gambiarra (Opção 2):** os dois celulares do casal se comunicam diretamente com o **backend Supabase** (Auth + MFA TOTP + PostgreSQL/RLS/RPCs + Storage), aproveitando o motor financeiro transacional já construído e evitando sincronização manual de arquivos ou motores complexos de merge offline.
- **Frontend moderno, preto e azul:** interface Android nativa em **Jetpack Compose + Material 3**, moderna e ergonômica para finanças pessoais no smartphone, preservando a identidade visual **preto e azul** (`#0C0A09` / `#121216` / `#18181E` / `#202028` + `#2563EB` / `#60A5FA`, fonte **Mulish** local).
- **Sem overengineering:** é um aplicativo pessoal para **2 usuários (o casal)**, distribuído por **APK direto (sideload, sem Google Play Store neste momento)**. Sem multi-módulo prematuro, sem DI pesada por geração de código, sem espelhamento duplicado de 40 tabelas no Room e sem Firebase/Play Billing/Analytics.
- **Ordem obrigatória:** corrigir **toda a documentação primeiro** para orientar a execução, instalar o toolchain Android local (JDK 17 + Android SDK), remover o legado web e desenvolver o aplicativo Android com TDD.

---

## 2. Objetivos, Não-Objetivos e Anti-Objetivos

### Objetivos
1. **Cobrir 100% dos fluxos funcionais do produto no aplicativo Android:**
   - **Acesso e segurança:** Login via Supabase Auth (Google OAuth via Custom Tabs/PKCE + E-mail/Senha para ambiente local/sintético), enrolamento e desafio **MFA TOTP (AAL2)** obrigatório pelo RLS, onboarding do casal (nome da família e aceite da política de visibilidade compartilhada), logout com limpeza de sessão/cache e bloqueio rápido opcional por **`BiometricPrompt`** + **`FLAG_SECURE`**.
   - **Núcleo financeiro (`FIN-01..60`):** dinheiro exclusivamente em centavos inteiros (`Long` / `BigInteger` em somatórios; DTOs como string inteira igual ao backend; `BigDecimal` só no parsing de entrada; zero ponto flutuante), datas civis (`java.time.LocalDate` / `YearMonth`), rendas mensais por competência, categorias, contas (`BANK`, `CASH`, `CREDIT_CARD`), lançamentos manuais e motor de rateio/contribuição/acerto.
   - **Revisão e entradas:** fila de revisão com filtros persistentes e seleção em lote com prévia, detalhe completo (original preservado, componentes/shares, vínculos, histórico), regras locais de classificação (sugestão + opt-in automático + desfazer), transferências bilaterais, revisão/mesclagem auditada de duplicados e **importação OFX/CSV** via Storage Access Framework (SAF) com prévia, limites (2 MiB / 10.000 linhas) e undo.
   - **Cartões próprios:** composição de faturas (com cobertura incompleta visível), planos de compras parceladas (criação, adoção e vínculo), quitação integral/parcial com prévia proporcional/explícita e resolução de pendências, estornos, encargos e saldo carregado.
   - **Recorrências, calendário e orçamento:** cadastro de contas fixas/variáveis/reajustáveis com histórico de vigência, lista e calendário unificados, avisos internos, orçamento por categoria e projeção líquida sem duplicidade.
   - **Conciliação e evidências:** fila de obrigações abertas com sugestões explicáveis (score determinístico §12.1), conciliação integral/parcial/agrupada, explicação de diferenças (`E02`/`E03`: reajuste vs custo evitável bruto vs desconto), comprovantes privados (PDF/JPEG/PNG até 5 MiB via SAF) e reversão auditada.
   - **Empréstimos e cartões de terceiros:** empréstimos em dinheiro (com saldo inicial de implantação), cartões de terceiros com dois calendários independentes (`E04`/`E05`), devoluções/antecipação/renegociação/perdão e vínculos de origem financiada (`funding_links`, `E06`).
   - **Acerto, fechamento e relatórios:** painel bilateral do casal (`E01`, confirmado/provisório/previsão, saldo inicial bilateral), registro e conciliação de reembolsos, fechamento e reabertura de competência com exceções explícitas, visão geral com **até 2 gráficos claros em Compose Canvas + tabela equivalente + drill-down**, exportação CSV protegida contra formula injection (OWASP) salva via SAF e tela técnica de operação/auditoria.
2. **Arquitetura Android limpa e enxuta (`Ponytail full`):**
   - Código idiomático em Kotlin + Compose + Coroutines/`StateFlow` + `supabase-kt`/Ktor, fácil de ler, evoluir e usar como portfólio técnico real de transição para Android.
3. **Qualidade e verificação determinística:**
   - TDD (RED → GREEN → REFACTOR) em domínio, parsers OFX/CSV, clientes/repositórios (via Ktor `MockEngine`), ViewModels e UI Compose (Robolectric), além de Android Lint e build real de APK (`debug` e `release`).
   - Exclusivamente **dados sintéticos** durante o desenvolvimento e testes.

### Não-Objetivos (fora desta versão)
- Publicação na Google Play Store, Google Play Billing, Play Integrity, Firebase/Crashlytics/Analytics.
- Manter arquivos de backend (`supabase/`), Next.js, Node/pnpm ou Edge Functions dentro deste repositório Android.
- Modo offline de gravação financeira (sem fila de escrita offline/CRDT nem espelho de 40 tabelas no Room — sem rede, o app informa indisponibilidade sem gravar dados falsos e sem persistir extratos em cache inseguro).
- Embutir `SUPABASE_SERVICE_ROLE_KEY`, `PLUGGY_CLIENT_SECRET` ou qualquer segredo privilegiado dentro do APK.
- Leitura de SMS/notificações Android, OCR, IA paga, cálculo automático de índices, conversão cambial automática, push remoto/WhatsApp/e-mail.

### Anti-Objetivos (o que caracteriza falha)
- Cortar telas ou regras financeiras (`FIN-01..60`) para transformar o app em demo de estudo.
- Usar `Double`/`Float` para valores monetários ou ignorar `CommandResult`, `version` (CAS), `operation_key` (idempotência) ou prévia obrigatória antes de confirmar ações financeiras.
- Vazamento de `service_role`, tokens de sessão em logs, ou persistência de dados financeiros em cache inseguro após logout.
- Overengineering: multi-módulo Gradle excessivo, Hilt/Dagger, espelhamento Room de todo o PostgreSQL ou abstrações especulativas.
- Deixar resíduos do sistema web no repositório final.

---

## 3. Abordagens Consideradas

| Abordagem | Resumo | Trade-offs | Decisão |
|---|---|---|---|
| **Opção 1 — Android Local-First (Room/SQLite + Google Drive cifrado ou backup manual)** | Toda a lógica financeira reescrita em Kotlin + Room no aparelho; sincronização entre os dois celulares por arquivo cifrado versionado. | (+) 1 único repositório e funcionamento offline total. (–) Exige reescrever 53 migrações em SQLite e lidar com conflitos de arquivo inteiro entre dois aparelhos. | Rejeitada |
| **Opção 2 — Android Cliente Nativo (Kotlin + Compose + Supabase-kt) + Backend Supabase Separado** | Este repositório vira 100% Android puro; o app se conecta diretamente ao backend Supabase (Auth/MFA/PostgreSQL/RLS/RPCs/Storage) preservado fora deste repo. | (+) Sincronização simultânea real entre os dois celulares sem gambiarra; reaproveita as 53 migrações já validadas; foco total em engenharia Android moderna de cliente (Compose, Ktor, OAuth/MFA, StateFlow, SAF). (–) Exige manter `supabase/` em repositório separado de backend, depende de conexão para gravar e segue os limites do Supabase Free (pausa após 7 dias sem uso). | **Escolhida pelo proprietário** |

---

## 4. Restrições, Segurança e Fronteira com o Backend Supabase

### 4.1 Contrato de comunicação Android ↔ Supabase
- **Credenciais permitidas no APK:** somente `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` (anon/publishable key pública), injetadas em build-time via `local.properties` (gitignored, com `local.properties.example` versionado) em `BuildConfig`. **Proibido** incluir `service_role`, segredos Pluggy ou segredos de cron no APK.
- **Autorização:** toda leitura usa views `public.*_read` (`security_invoker = true`) e toda escrita usa RPCs `public.*` com o **JWT autenticado AAL2** do integrante. O envelope padrão `CommandResult` (`ok`, `data`, `version`, `code`, `message`, `correlationId`) e os campos `p_version` (CAS) + `p_key` (UUID idempotente) são preservados fielmente em Kotlin.
- **Fronteira exata dos 3 fluxos que usam `service_role` no backend (`Decisão do agente`):**
  - A grande maioria do sistema (~95% das telas, views `*_read` e RPCs `public.*`) já funciona diretamente via `postgrest-kt` com o JWT AAL2 do usuário — mantendo as **53 migrações SQL 100% intactas**.
  - Os 3 fluxos que nas migrações `0016`/`0033`/`0036`/`0052` exigem `service_role` (**importação e undo OFX/CSV**, **comprovantes privados em `financial-evidence`** e **exportação CSV reservada com `SHA-256`**) **não** receberão `service_role` no APK nem enfraquecerão as garantias do banco. O cliente Android usará **`functions-kt`** (HTTP autenticado com o JWT AAL2 do usuário) contra **3 Supabase Edge Functions finas** hospedadas no repositório separado do backend:
    1. `import-gateway` — encapsula `preview_file_import_batch`, `commit_file_import_batch`, `preview_undo_file_import` e `undo_file_import` (preservando a prévia respaldada pelo banco, o manifesto de aprovação e o bloqueio de undo). O app Android faz pré-validação local de tamanho (2 MiB / 10.000 linhas), encoding e parsing OFX/CSV para feedback imediato antes do envio.
    2. `evidence-gateway` — encapsula preparação de upload assinado, validação server-side de magic bytes/tamanho/`SHA-256` (`finalize_financial_evidence`), download autenticado e remoção auditada, mantendo o bucket `financial-evidence` fechado.
    3. `export-gateway` — encapsula `reserve_financial_export` + `read_reserved_financial_export` paginado (50 linhas/página com carimbo `SHA-256`); o cliente Android verifica o `SHA-256`, monta o CSV protegido contra formula injection (OWASP, UTF-8 BOM, `;`) e salva via SAF.
  - **Contrato congelado antes da limpeza:** antes de remover `supabase/` e `src/` na Etapa 3, será gerado e versionado `docs/SUPABASE_CONTRATO.md` congelando todas as views `public.*_read`, assinaturas/payloads das RPCs `public.*` e os contratos JSON das 3 Edge Functions, a partir das migrações e tipos atuais. `docs/OPERACAO.md` documentará a extração de `supabase/` via `git archive archive/web-v1-final supabase/` e a especificação pronta das 3 Edge Functions para o repositório de backend.
  - **Pluggy / Cron diário:** permanecem no repositório separado de backend; no app Android, a tela de Conexões/Operação exibe somente leitura do estado já persistido (`bank_connections_read`, `sync_jobs_read`, `read_operational_status`), sem manipular `PLUGGY_CLIENT_SECRET`.

### 4.2 Ambiente local na máquina
- **Já presente:** Windows + PowerShell, `android-cli` 1.1 (`~/.android/bin/android-cli.exe`), `winget` e `choco`.
- **A instalar pelo agente via terminal (após aprovação):**
  - **JDK 17 LTS** (Eclipse Temurin 17 via `winget`).
  - **Android SDK** via `android-cli sdk install`: `platform-tools`, `build-tools` (35.x) e `platforms/android-35`.
  - **Opcional para o proprietário:** Android Studio ou AVD via `android-cli emulator` para inspeção visual em emulador (não bloqueia build, testes JVM/Robolectric nem geração do APK).

---

## 5. Arquitetura Android e Escolhas Técnicas

### 5.1 Decisões fechadas pelo proprietário
- Linguagem e entregável: **Kotlin**, aplicativo Android nativo gerando **APK** (sideload, sem Google Play Store).
- Arquitetura: **Android Cliente + Backend Supabase** (Opção 2), com sincronização real entre os dois celulares.
- Visual: **frontend Android moderno** para controle financeiro pessoal, preservando **preto e azul** (`finance-ai` + Mulish).
- Escopo: **todas as funcionalidades** (não demo de estudo), mas **sem overengineering** (apenas para o casal).
- Repositório final: **somente arquivos do sistema Android**; reescrever **toda a documentação primeiro**.

### 5.2 Escolhas técnicas propostas pelo agente (`Decisão do agente`)

1. **Stack Android enxuta (via `gradle/libs.versions.toml`):**
   - `minSdk = 26` (Android 8.0 — `java.time` nativo), `compileSdk = 35`, `targetSdk = 35`.
   - **Kotlin 2.1.x**, **AGP 8.7.x**, **Gradle 8.11.x**, **JDK 17**.
   - **UI:** Jetpack Compose (Compose BOM estável) + Material 3 + Navigation Compose + ícones vetoriais/Material Icons + fonte **Mulish** (OFL) em `app/src/main/res/font/`.
   - **Rede e Backend:** **`supabase-kt` 3.x** (`auth-kt`, `postgrest-kt`, `storage-kt`, `functions-kt`) sobre **Ktor 3.x (`OkHttp` engine)** + **`kotlinx.serialization`** (JSON estrito, sem `Gson`/reflexão) + **`kotlinx.coroutines`**.
   - **Armazenamento local mínimo (sem Room duplicado):**
     - `DataStore Preferences` apenas para preferências não-sensíveis de UI (modo privacidade, mês/competência, perspectiva `Casal/A/B`, trava biométrica ativa, `FLAG_SECURE`).
     - Armazenamento seguro de sessão JWT/refresh token via **Android Keystore + AES-GCM** (limpo integralmente no logout — sem cache persistente de extratos financeiros no disco).
   - **Segurança no aparelho:** `BiometricPrompt` (`BIOMETRIC_STRONG or DEVICE_CREDENTIAL`) opcional para destravar o app ao retomar + `FLAG_SECURE` contra captura em apps recentes + redação rigorosa de logs.
   - **Arquivos no aparelho:** Storage Access Framework (`ActivityResultContracts.OpenDocument` / `CreateDocument`) para selecionar extratos OFX/CSV, anexar comprovantes (PDF/JPEG/PNG até 5 MiB) e salvar exportações CSV.
   - **Módulo único Gradle (`:app`) e DI manual (`AppContainer`):**
     - Sem multi-módulo Gradle e sem Hilt/Dagger/Koin: uma classe `AppContainer(context)` na `Application` instancia o cliente Supabase, repositórios e casos de uso e fornece `ViewModelProvider.Factory`. Build rápido, código direto e trivial de injetar fakes em testes.
   - **Estrutura de pacotes (`app/src/main/java/com/financasdocasal/app/`):**
     - `domain/` — Kotlin puro (**zero imports `android.*`**): `money/` (`Cents`, `BigDecimal` parsing, formatação pt-BR sem float, rateio maiores restos, alocação cumulativa para prévias/validação local), `dates/` (`LocalDate`/`YearMonth` e dia-âncora), `model/` (DTOs/modelos imutáveis tipados), `rules/` (validações `FIN-01..60`, validação de anexos magic bytes/5 MiB), `importexport/` (parser OFX/CSV nativo + exportador CSV protegido OWASP).
     - `data/` — `remote/` (`SupabaseClientFactory`, `CommandResult` parser, chamadas PostgREST/RPC/Auth/Storage com retry seguro apenas em leitura e tratamento de conflito `VERSION_CONFLICT` / `MFA_REQUIRED` / `FORBIDDEN` / `RATE_LIMITED`), `repository/` (repositórios finos por área: `AuthRepository`, `HouseholdRepository`, `TransactionsRepository`, `CardsRepository`, `RecurrencesRepository`, `ReconciliationRepository`, `DebtsRepository`, `SettlementRepository`, `ReportsRepository`, `OperationsRepository`), `preferences/` (`UserPreferencesStore`), `fixtures/` (dataset sintético `E01`–`E06` para testes e modo preview/demo sem credenciais).
     - `security/` — `SessionCryptoStorage` (Keystore AES-GCM), `BiometricLockManager`, `LogRedactor`.
     - `ui/` — `theme/` (tokens preto/azul + Mulish), `components/` (`MoneyText` com modo privacidade, `MoneyInputField` em centavos, `AllocationPreviewCard`, `ConfirmFinancialSheet`, gráficos nativos `Canvas` + tabela equivalente, estados `Loading/Empty/Error/Offline/Conflict`), `navigation/` (Navigation Compose com 5 destinos + rotas tipadas), `screens/` (telas UDF `StateFlow<UiState>`).

2. **Design System e Navegação Mobile-First (Preto & Azul + Moderno):**
   - **Paleta preservada:**
     - Canvas: `#0C0A09` · Superfícies: `#121216` (`surface1`), `#18181E` (`surface2`), `#202028` (`surface3`) · Sobreposições/BottomSheets: `#171717` (opaco)
     - Texto principal: `#F2F2F2` · Texto secundário: `#A1A1AA`
     - Borda decorativa: `#27272A` · Borda de controle: `#71717A` (contraste ≥ 3:1)
     - Primária: `#2563EB` (texto `#FFFFFF`) · Links/Foco/Destaque: `#60A5FA`
     - Semânticos (sucesso, atenção, erro) sempre acompanhados de rótulo textual — nunca confundir revisão com quitação.
   - **Tipografia:** Mulish local (Regular, Medium, SemiBold, Bold), `fontFeatureSettings = "tnum"` em todos os valores monetários, BRL integral (sem abreviar centavos), sem animações numéricas.
   - **Navegação em 5 abas na Bottom Navigation Bar + Top Bar compacta:**
     1. **Início:** 4 cards Bento do mês (Gastos, Contas a vencer, Acerto do casal, Dívida externa), pendências prioritárias acionáveis, até 2 gráficos claros em Compose `Canvas` (gastos por categoria + previsto vs pago) com tabela equivalente e drill-down, e FAB `+` (novo lançamento/compra).
     2. **Lançamentos:** fila de revisão com chips de filtro (período, conta, status, busca), seleção em lote com prévia, detalhe completo (original, componentes/rateio, vínculos, histórico) e atalhos para **Importar OFX/CSV**, **Regras**, **Transferências** e **Duplicados**.
     3. **Contas:** contas bancárias/espécie e cartões próprios, acesso direto a **Faturas** (composição, cobertura incompleta, quitação integral/parcial, estornos/encargos/saldo carregado) e **Parcelamentos** (planos e ocorrências).
     4. **Compromissos:** alternância Lista/Calendário (default Lista), **Recorrências**, **Conciliação** (sugestões §12.1, diferenças `E02`/`E03`, comprovantes privados e reversão), **Orçamento & Projeção** e **Terceiros** (empréstimos + cartões de terceiros com dois calendários + `funding_links`).
     5. **Acerto:** painel bilateral do casal (`E01`, confirmado/provisório/previsão, saldo inicial bilateral), **Reembolsos**, **Fechamento & Reabertura**, **Relatórios** e **Exportação CSV** via SAF.
   - **Top Bar global:** competência atual (seletor de mês), botão **Privacidade** (olho — mascara valores como `R$ •••••` sem expor comprimento), chip de **Perspectiva** (`Casal / A / B`) e ícone de **Configurações** (rendas mensais, categorias, regras, terceiros, conexões/operação somente-leitura, histórico de auditoria, MFA/segurança biométrica e logout).
   - **Padrões de interação:** prévia obrigatória antes de confirmar qualquer comando financeiro (`ModalBottomSheet` ou tela de confirmação dedicada — nunca modal sobre modal), preservação de rascunho em erro/conflito de versão/rotação, e erro offline honesto sem gravação falsa.

3. **Builds (`debug` e `release` assinável), Modo Demo enxuto e Pipeline de Qualidade:**
   - **`debug` (`app-debug.apk`):** desenvolvimento diário e CI local; lê `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` de `local.properties` (suportando também um **Modo Demo Sintético somente leitura + prévia** baseado nos fixtures `E01`–`E06`, para navegar em todas as telas, gráficos, filtros e prévias sem servidor rodando — **sem** duplicar um motor SQL mutável em memória; gravações no modo Demo exibem aviso claro para conectar ao Supabase).
   - **`release` (`app-release.apk`):** `isDebuggable = false`, `isMinifyEnabled = true` (R8 + regras keep para Ktor/`kotlinx.serialization`/Compose/Keystore) e assinatura lida de `keystore.properties` (gitignored) ou variáveis de ambiente, para instalação e atualização segura nos dois celulares do casal.
   - **Verificação obrigatória local neste repositório Android (substituindo `pnpm verify`):**
     - `./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease` (sem chave privada no repo; `release` gera APK não assinado quando `keystore.properties` está ausente e assinado quando presente).
     - **Testes JVM/Robolectric (`app/src/test/`):** domínio monetário/datas/rateio/OFX-CSV/OWASP (`E01`–`E06`, `FIN-01..60`), testes de contratos RPC/PostgREST/Edge Functions com **Ktor `MockEngine`** alinhados a `docs/SUPABASE_CONTRATO.md` (incluindo todos os fluxos de escrita, `VERSION_CONFLICT`, `MFA_REQUIRED`, `FORBIDDEN`, `RATE_LIMITED`, idempotência), ViewModels (preservação de rascunho, fluxo prévia→confirmação) e UI Compose (privacidade, estados offline/erro/vazio, layout 360dp).
   - **Fronteira de homologação ao vivo (`Decisão do agente`):** a conclusão neste repositório exige 100% dos gates locais determinísticos (JVM + Ktor `MockEngine` + Compose + Lint + APK `debug`/`release`). A validação ponta a ponta contra o projeto **Supabase ao vivo** (Google OAuth PKCE real, TOTP AAL2 real, PostgREST e as 3 Edge Functions implantadas) fica explicitamente registrada como **gate pós-provisionamento do repositório de backend** em `docs/VALIDACAO.md` — nunca simulada ou declarada aprovada via mock.
   - **GitHub Actions CI:** Ubuntu + JDK 17 + cache Gradle + `./gradlew testDebugUnitTest lintDebug assembleDebug` (zero Node/pnpm/Docker/Vercel; nenhum segredo de produção no CI).

4. **Preservação do legado web e rastreabilidade `CT-01..60` (`Decisão do agente`):**
   - Antes de remover qualquer arquivo web/Supabase deste repositório, criar a **tag git local `archive/web-v1-final`** no commit atual da `main` e executar toda a migração na branch dedicada `codex/android-kotlin-refactoring` (sem push/merge automático).
   - `docs/OPERACAO.md` trará o comando exato para extrair `supabase/` da tag `archive/web-v1-final` para o repositório separado de backend.
   - A numeração `CT-01..60` no PRD será preservada sem renumerar: os CTs financeiros (`CT-01..17`, `CT-21..37`, `CT-41..49`, `CT-51`, `CT-53..56`) continuam cobertos na camada Android/contrato; os CTs exclusivos de servidor/Pluggy/PWA (`CT-18`, `CT-20`, `CT-52`, `CT-57..60`) ficam atribuídos explicitamente ao **repositório de backend Supabase** (ou `N/A no APK`), e os CTs de segurança cliente (`CT-38..40`, `CT-42`, `CT-50`) passam a validar AAL2/JWT, ausência de `service_role`/segredos no APK, `FLAG_SECURE`, limpeza de sessão no logout e layout 360dp.

---

## 6. Plano de Transição em Etapas

### Etapa 1 — Reescrita completa da documentação e congelamento do contrato Supabase (antes de remover legado ou escrever código)
Atualizar todos os documentos do repositório para a arquitetura **Android Kotlin + Backend Supabase Separado** e congelar o contrato do banco antes da limpeza:
- `docs/SUPABASE_CONTRATO.md` (novo) — catálogo completo das views `public.*_read`, RPCs `public.*` e contratos HTTP das 3 Edge Functions (`import-gateway`, `evidence-gateway`, `export-gateway`), extraído diretamente de `supabase/migrations/` e `src/server/`.
- `PRD_FINANCAS_DO_CASAL.md`, `AGENTS.md`, `README.md`, `docs/DESIGN_SYSTEM.md`, `docs/DECISOES.md`, `docs/OPERACAO.md`, `docs/PROGRESSO.md`, `docs/VALIDACAO.md`, `docs/SKILLS.md`.

### Etapa 2 — Preparação do ambiente Android local
- Instalar **JDK 17 LTS** (`winget`) e **Android SDK** (`platform-tools`, `build-tools`, `platforms/android-35` via `android-cli`).
- Verificar `java -version` e `android-cli info`.

### Etapa 3 — Tag de arquivo, limpeza total do legado web e scaffold Android na raiz
- Criar tag `archive/web-v1-final` na `main` e criar branch `codex/android-kotlin-refactoring`.
- Remover todos os arquivos/pastas web e `supabase/` deste repositório, deixando **somente** documentação + projeto Android Gradle/Kotlin na raiz (`settings.gradle.kts`, `build.gradle.kts`, `gradle/`, `gradlew`, `gradlew.bat`, `local.properties.example`, `.gitignore` Android, `.github/workflows/ci.yml` Android, `app/`).

### Etapa 4 — Desenvolvimento incremental com TDD
1. **Domínio puro (`domain/`):** centavos `Long`/DTO string, datas civis + âncora 31, rateios/alocações para prévia, parser OFX/CSV, exportador CSV OWASP, validação de anexos e contratos `CommandResult`.
2. **Camada de Dados, Auth e Segurança (`data/`, `security/`):** `supabase-kt`/Ktor, Auth (Google PKCE + Email/Senha), MFA TOTP (AAL2), armazenamento cifrado de sessão, `BiometricPrompt`, `FLAG_SECURE`, `DataStore`, repositórios de todos os domínios + modo Demo sintético (`E01`–`E06`) para testes/avaliação sem servidor.
3. **Design System Preto & Azul + Shell (`ui/theme`, `ui/components`, `ui/navigation`):** tokens `#0C0A09`/`#2563EB`, Mulish local, componentes financeiros, gráficos `Canvas` + tabela equivalente, bottom bar 5 destinos, top bar com privacidade, login/MFA/onboarding.
4. **Telas completas por módulo funcional:**
   - Início / Visão Geral + Relatórios + Exportação CSV.
   - Lançamentos (fila de revisão, lote, detalhe, manual, regras, transferências, duplicados, importação OFX/CSV).
   - Contas, Cartões próprios, Faturas (composição, quitação, estornos/encargos/saldo carregado) e Parcelamentos.
   - Compromissos (calendário/lista, recorrências, orçamento/projeção, conciliação + diferenças + comprovantes + reversão, empréstimos e cartões de terceiros + `funding_links`).
   - Acerto bilateral, Reembolsos, Fechamento/Reabertura e Configurações/Rendas/Categorias/Operação/Auditoria/Segurança.
5. **Verificação final integrada:** `./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease`, revisão independente de conformidade com todos os fluxos e conferência de que restam **somente arquivos Android** no repositório.

---

## 7. O que fica a cargo do implementador

- Versões patch exatas no `gradle/libs.versions.toml` (dentro das faixas estáveis compatíveis com Kotlin 2.1 / AGP 8.7 / `supabase-kt` 3.x / SDK 35, sem alpha/canary).
- Organização granular de Composables, rotas internas de detalhes/bottom sheets e fixtures JSON do Ktor `MockEngine`, desde que espelhem exatamente os nomes e formatos das views `public.*_read` e RPCs `public.*` já existentes no Supabase.
