# Decisões Arquiteturais — Finanças do Casal (Android Kotlin)

## Migração integral para Android Nativo (26/11/2026)

- **Contexto:** o proprietário está migrando de carreira para desenvolvimento Android e decidiu transformar o **Finanças do Casal** de um sistema web (Next.js + Supabase + Vercel) em um **aplicativo Android nativo em Kotlin (APK)** para uso real dele e de sua esposa, sem publicação na Google Play Store nesta fase.
- **Preservação do legado:** todo o estado web concluído (Sprints 00–11) e as 53 migrações SQL de `supabase/` foram arquivados na tag git `archive/web-v1-final` antes da limpeza. Este repositório passa a conter **exclusivamente o projeto Android em Kotlin** e sua documentação.
- **Arquitetura escolhida (Opção 2 — Android Cliente + Backend Supabase Separado):**
  - Os dois celulares do casal sincronizam em tempo real pelo **mesmo projeto Supabase** (Auth + MFA TOTP AAL2 + PostgreSQL/RLS/RPCs + Storage), reaproveitando integralmente as 53 migrações SQL já validadas sem gambiarra de troca de arquivos nem motor CRDT offline.
  - ~95% das telas consomem diretamente as views `public.*_read` e RPCs `public.*` via `postgrest-kt` com o JWT AAL2 do integrante.
  - Os 3 fluxos restritos a `service_role` nas migrações (`0016`, `0033`, `0036`, `0052`) — **importação/undo OFX-CSV**, **comprovantes privados (`financial-evidence`)** e **exportação CSV reservada com `SHA-256`** — são chamados via `functions-kt` contra **3 Supabase Edge Functions finas** (`import-gateway`, `evidence-gateway`, `export-gateway`) mantidas no repositório separado do backend. **Nenhuma `service_role` key ou segredo Pluggy entra no APK.**
- **Decisões anti-overengineering (`Ponytail full`):**
  - **Módulo único Gradle (`:app`)** com separação rigorosa por pacotes (`domain/`, `data/`, `security/`, `ui/`, `di/`), evitando boilerplate de multi-módulo para 2 usuários.
  - **Injeção manual (`AppContainer`)** na `Application` em vez de Hilt/Dagger/Koin — zero geração de código KSP de DI, build rápido e substituição trivial por fakes/mocks em testes.
  - **Sem Room espelhando PostgreSQL:** o banco autoritativo é o Supabase; no aparelho ficam apenas preferências leves de UI (`DataStore Preferences`) e sessão JWT cifrada (Android Keystore AES-256-GCM), limpa integralmente no logout. Sem rede, o app informa estado offline honesto sem gravação falsa.
  - **Modo Demo Sintético (`E01`–`E06`) somente leitura + prévia:** permite inspecionar todas as telas, gráficos, filtros, privacidade e prévias sem servidor configurado, sem duplicar um motor SQL mutável em Kotlin. Todos os fluxos de escrita, conflitos `VERSION_CONFLICT`, `MFA_REQUIRED` e idempotência são testados com Ktor `MockEngine`.
  - **Builds `debug` e `release` assinável:** `debug` para desenvolvimento/CI sem keystore; `release` (`isDebuggable = false`, R8 com `proguard-rules.pro`) lendo `keystore.properties` (fora do Git) para atualizações in-place seguras nos celulares do casal.
- **Visual e UX:**
  - Frontend Android moderno em **Jetpack Compose + Material 3** (5 abas inferiores, `TopAppBar` compacta, `ModalBottomSheet`, gráficos nativos `Canvas` + tabela equivalente + drill-down), preservando integralmente a paleta **preto e azul** (`#0C0A09` / `#121216` / `#18181E` / `#202028` + `#2563EB` / `#60A5FA`) e a fonte **Mulish** local (`Mulish-Variable.ttf`).
- **Dinheiro e datas no cliente Kotlin:**
  - Centavos inteiros em `@JvmInline value class Cents(val value: Long)` e `BigInteger` para somatórios agregados; DTOs em string decimal inteira; `BigDecimal` apenas no parsing de entrada; proibido `Float`/`Double` monetário.
  - Datas civis com `java.time.LocalDate` e `YearMonth` nativos (`minSdk = 26`), preservando dia-âncora (ex.: dia 31).
- **Rastreabilidade `CT-01..60`:**
  - Numeração preservada sem renumerar: CTs financeiros (`CT-01..17`, `CT-21..37`, `CT-41..49`, `CT-51`, `CT-53..56`) cobertos na camada Kotlin/contrato; CTs exclusivos de Pluggy/nuvem (`CT-18`, `CT-20`, `CT-52`, `CT-57..60`) atribuídos ao repositório separado de backend (`N/A no APK`); CTs de segurança (`CT-38..40`, `CT-42`, `CT-50`) mapeados para AAL2/JWT, ausência de segredos no APK, `FLAG_SECURE`, limpeza de sessão no logout e viewport mobile `360dp`.

## Decisões financeiras preservadas do domínio (`archive/web-v1-final`)

Todas as regras financeiras definidas nas Sprints 00–11 permanecem inalteradas no backend Supabase e no cliente Android:
- **Faturas e parcelamentos (US-06-01..04):** total desconhecido é `null`; soma conhecida não imputa zero a desconhecido; alocação proporcional cumulativa resistente ao paradoxo do Alabama; `REVIEW_PENDING` no mesmo payment; estornos conservam composição original; saldo carregado segue cadeia sem dupla contagem.
- **Recorrências, calendário e orçamento (US-07-01..04):** fixa/reajustável/variável com vigência versionada; dia-âncora preservado; lista e calendário compartilham a mesma fonte; orçamento exclui principal financiado e não duplica cartão em fatura.
- **Conciliação e evidências (US-08-01..05):** score determinístico 0–100 (§12.1), máximo 5 sugestões, confirmação humana obrigatória; diferença separada em reajuste regular, encargo evitável bruto e desconto; comprovantes PDF/JPEG/PNG até 5 MiB validados por magic bytes e SHA-256; reversão auditada sem apagar movimento.
- **Empréstimos e cartões de terceiros (US-09-01..05):** dois calendários independentes (`E04`/`E05`), renegociação preservando pagos, `funding_links` (`E06`) evitando acerto duplo.
- **Acerto, fechamento e relatórios (US-10-01..05):** acerto bilateral com soma zero (`E01`), reembolso conciliado, fechamento com exceções explícitas, relatórios competência vs caixa com denominador confirmado e exportação CSV UTF-8 BOM `;` protegida contra OWASP CSV Injection.

## Integração Monorepo Android + Supabase em Docker e Remoção de MFA TOTP (01/12/2026)

- **Contexto:** o proprietário decidiu unificar o aplicativo Android (`app/`) e o backend Supabase (`supabase/`) em um único repositório (`smart-finance`), validando tudo primeiro via **Supabase Docker local** antes de avançar para emulador Android e deploy em nuvem.
- **Abordagem 1 aprovada (53 migrações restauradas + 1 migração aditiva + 3 Edge Functions Deno):**
  - Restauradas integralmente as 53 migrações SQL, `seed.sql` e 99 suítes `pgTAP` da tag `archive/web-v1-final`, sem trazer nenhum arquivo web (Next.js/TypeScript).
  - Adicionada a migração `supabase/migrations/202612010054_android_aal1_auth.sql` para remover a exigência de `aal2`/MFA TOTP nas 30 funções PostgreSQL, preservar 100% do isolamento RLS por `household_id` + allowlist (`private.allowed_identities`) + aceite de política compartilhada e garantir o bucket privado `financial-evidence`.
  - Implementadas as 3 Edge Functions Deno (`import-gateway`, `evidence-gateway`, `export-gateway`) em `supabase/functions/`, validando JWT via `auth.getUser(token)` antes de acionar `service_role` exclusivamente no servidor.
- **Remoção de MFA TOTP e Opção A para e-mail/senha:**
  - Como o app é privado para dois celulares (fora da Play Store), a proteção de dispositivo usa **biometria/PIN nativo do Android (`BiometricPrompt`) + Keystore AES-256-GCM + `FLAG_SECURE`** em vez de TOTP no Supabase.
  - E-mail/senha funciona apenas para contas provisionadas administrativamente (`[auth.email] enable_signup = false` + hook `private.before_user_created` bloqueando cadastros públicos); `private.link_authorized_user` vincula contas `email` e `google` presentes na allowlist.
- **Contratos reais alinhados pela suíte live Docker (`SupabaseDockerIntegrationTest`):**
  - `save_onboarding` (`step = "ready"`, `version = 0`), `create_manual_account` (`ownerId` explícito inclusive `null` para contas `JOINT`), `import-gateway` (`version = 0` para lote novo e extração de `approval`), `evidence-gateway` (URL relativa em HTTP local para compatibilidade com JVM `127.0.0.1`, emulador `10.0.2.2` e LAN + validação server-side de magic bytes/SHA-256) e `SettlementReportsRepository` (mapeamento dos payloads aninhados reais do PostgreSQL 17).
