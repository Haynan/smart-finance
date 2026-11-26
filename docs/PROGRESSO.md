# Progresso — Finanças do Casal (Android Kotlin)

**Marco anterior arquivado (26/11/2026):** a versão web (Next.js 16 + Supabase, Sprints 00–11) foi congelada na tag local `archive/web-v1-final` (commit `efd9fdf`).

**Objetivo vigente (26/11/2026):** refatoração completa do repositório para **aplicativo Android nativo em Kotlin + Jetpack Compose (APK)** consumindo o backend Supabase separado (Opção 2 aprovada pelo proprietário), na branch `codex/android-kotlin-refactoring`, seguindo o plano [2026-11-26-android-kotlin-refactoring.md](superpowers/plans/2026-11-26-android-kotlin-refactoring.md).

| Fase / Tarefa | Escopo | Estado |
|---|---|---|
| Task 1 | Tag `archive/web-v1-final`, `docs/SUPABASE_CONTRATO.md` e reescrita completa da documentação | Em andamento |
| Task 2 | Instalação local de JDK 17 LTS e Android SDK 35 | Pendente |
| Task 3 | Limpeza total do legado web/Supabase e scaffold Android Gradle/Kotlin/Compose + CI | Pendente |
| Task 4 | Domínio financeiro puro (`Cents`, rateios, Alabama, datas civis, OFX/CSV, OWASP CSV, anexos) | Pendente |
| Task 5 | Cliente `supabase-kt`/Ktor, Auth (Google PKCE + E-mail), MFA TOTP AAL2, Keystore/Biometria/`DataStore` | Pendente |
| Task 6 | Repositórios de domínio, Modo Demo (`E01`–`E06` read-only + prévia) e `AppContainer` | Pendente |
| Task 7 | Design System preto & azul + Mulish, componentes financeiros, gráficos `Canvas` + tabela e shell 5 abas | Pendente |
| Task 8 | Telas de Acesso (Login, MFA, Onboarding, Biometria) e Início / Visão Geral | Pendente |
| Task 9 | Lançamentos, Revisão, Regras, Transferências, Duplicados e Importação OFX/CSV | Pendente |
| Task 10 | Contas, Cartões Próprios, Faturas (composição/quitação/estornos/encargos/saldo) e Parcelamentos | Pendente |
| Task 11 | Compromissos (Lista/Calendário), Recorrências, Orçamento e Conciliação + Diferenças + Comprovantes | Pendente |
| Task 12 | Empréstimos em Dinheiro, Cartões de Terceiros (2 calendários) e `funding_links` | Pendente |
| Task 13 | Acerto bilateral, Reembolsos, Fechamento/Reabertura, Relatórios, Exportação CSV e Configurações | Pendente |
| Task 14 | Hardening final, `./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease` e revisão independente | Pendente |
| Gate Pós-Backend | Homologação ao vivo contra o projeto Supabase (Google PKCE, TOTP AAL2 real e 3 Edge Functions) | `NOT_RUN` (aguarda provisionamento do repo de backend) |
