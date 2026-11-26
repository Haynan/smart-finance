# Progresso — Finanças do Casal (Android Kotlin)

**Marco anterior arquivado (26/11/2026):** a versão web (Next.js 16 + Supabase, Sprints 00–11) foi congelada na tag local `archive/web-v1-final` (commit `efd9fdf`).

**Objetivo vigente (26/11/2026):** refatoração completa do repositório para **aplicativo Android nativo em Kotlin + Jetpack Compose (APK)** consumindo o backend Supabase separado (Opção 2 aprovada pelo proprietário), na branch `codex/android-kotlin-refactoring`, seguindo o plano [2026-11-26-android-kotlin-refactoring.md](superpowers/plans/2026-11-26-android-kotlin-refactoring.md).

| Fase / Tarefa | Escopo | Estado |
|---|---|---|
| Task 1 | Tag `archive/web-v1-final`, `docs/SUPABASE_CONTRATO.md` e reescrita completa da documentação | Concluída (`fdb3495`) |
| Task 2 | Instalação local de JDK 17 LTS (`17.0.21.1`) e Android SDK 35 (`build-tools 35.0.0`, `platform-tools`) | Concluída |
| Task 3 | Limpeza total do legado web/Supabase e scaffold Android Gradle/Kotlin/Compose + CI | Concluída (`dc9e90e`) |
| Task 4 | Domínio financeiro puro (`Cents`, rateios, Alabama, datas civis, OFX/CSV, OWASP CSV, anexos) | Concluída (`e70acd3`) |
| Task 5 | Cliente Ktor/`supabase-kt`, Auth (Google PKCE + E-mail), MFA TOTP AAL2, Keystore/Biometria/`DataStore` | Concluída (`8727a87`) |
| Task 6 | Repositórios de domínio, Modo Demo (`E01`–`E06` read-only + prévia) e `AppContainer` | Concluída (`5b98c3e`) |
| Task 7 | Design System preto & azul + Mulish, componentes financeiros, gráficos `Canvas` + tabela e shell 5 abas | Concluída (`f3acbdd`) |
| Task 8 | Telas de Acesso (Login, MFA, Onboarding, Biometria) e Início / Visão Geral | Concluída (`7888603`) |
| Task 9 | Lançamentos, Revisão, Regras, Transferências, Duplicados e Importação OFX/CSV | Concluída (`17631e0`) |
| Task 10 | Contas, Cartões Próprios, Faturas (composição/quitação/estornos/encargos/saldo) e Parcelamentos | Concluída (`17631e0`) |
| Task 11 | Compromissos (Lista/Calendário), Recorrências, Orçamento e Conciliação + Diferenças + Comprovantes | Concluída (`86d2158`) |
| Task 12 | Empréstimos em Dinheiro, Cartões de Terceiros (2 calendários) e `funding_links` | Concluída (`86d2158`) |
| Task 13 | Acerto bilateral, Reembolsos, Fechamento/Reabertura, Relatórios, Exportação CSV e Configurações | Concluída (`86d2158`) |
| Task 14 | Hardening, revisão independente da branch inteira, correção TDD dos achados críticos/importantes e gate completo (`44/44` testes, `0` erros Lint, APKs `debug` e `release` gerados) | Concluída |
| Gate Pós-Backend | Homologação ao vivo contra o projeto Supabase (Google PKCE, TOTP AAL2 real e 3 Edge Functions) | `NOT_RUN` (aguarda provisionamento do repo de backend) |
