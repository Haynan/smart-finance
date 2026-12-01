# Progresso — Finanças do Casal (Monorepo Android Kotlin + Supabase)

**Marco web arquivado (26/11/2026):** a versão web (Next.js 16 + Supabase, Sprints 00–11) foi congelada na tag git `archive/web-v1-final` (commit `efd9fdf`).

## Fase 1 — Refatoração para Android Nativo e Stack LTS 2026 (concluída na `main`, `7c4b678`)

| Fase / Tarefa | Escopo | Estado |
|---|---|---|
| Tasks 1–14 (26/11/2026) | App Android nativo completo em Kotlin + Jetpack Compose + Material 3, design system preto & azul + Mulish, domínio financeiro exato (`Cents`/`BigInteger`), 7 repositórios, Modo Demo (`E01`–`E06`), revisão independente e correções TDD | Concluída (`main`) |
| Stack Upgrade (26/11/2026) | Atualização para JDK 21 LTS, Gradle `9.9.2`, AGP `9.5.3` (Kotlin nativo), Kotlin `2.4.21`, Android SDK `37.2`, Compose BOM `2026.11.01`, `supabase-kt 3.9.0`, Ktor `3.6.2` | Concluída (`7c4b678`) |

## Fase 2 — Integração Monorepo Android + Supabase Docker sem MFA TOTP (`codex/supabase-monorepo-integration`)

Plano de execução: [2026-12-01-supabase-monorepo-integration.md](superpowers/plans/2026-12-01-supabase-monorepo-integration.md)

| Tarefa | Escopo | Estado |
|---|---|---|
| Task 1 | Restauração de `supabase/` (53 migrações, `seed.sql`, 99 `pgTAP`) sem legado web + `config.toml` (`aal1`, `enable_signup = false`, deep link Android) + boot Docker local | Concluída (`89740be`) |
| Task 2 | Migração aditiva `202612010054_android_aal1_auth.sql` removendo `aal2`/MFA TOTP nas 30 funções SQL, mantendo allowlist/RLS/política compartilhada + `285_android_aal1_auth.test.sql` + `110/110` suítes `pgTAP` (`3.253` testes PASS) | Concluída |
| Task 3 | 3 Edge Functions Deno (`import-gateway`, `evidence-gateway`, `export-gateway`) em `supabase/functions/` + `_shared/auth.ts` servidas no Edge Runtime Docker | Concluída (`f8f0890`) |
| Task 4 | Remoção do fluxo MFA TOTP no Android (`AuthGateState.READY` + `BiometricPrompt`) e alinhamento dos contratos reais de onboarding, importação e evidências | Concluída (`b74c82e`) |
| Task 5 | Suíte live `SupabaseDockerIntegrationTest` end-to-end contra Docker local + alinhamento dos parsers reais (`SettlementReportsRepository`, `HouseholdRepository`, `import-gateway`, `evidence-gateway`) | Concluída (`829d975`) |
| Task 6 | Documentação do monorepo, `local.properties.example`, job `supabase-integration` no `.github/workflows/ci.yml` e gate completo (Docker + Android + APKs) | Concluída |

## Próximas etapas explicitamente pendentes (`NOT_RUN`)

| Etapa | Escopo | Estado |
|---|---|---|
| Testes em Emulador / Dispositivo Android | Subir AVD/aparelho físico apontando `local.properties` para `http://10.0.2.2:54321` (ou `adb reverse`) e validar UX ponta a ponta + `BiometricPrompt` real | `NOT_RUN` (próxima fase planejada) |
| Deploy em Supabase Cloud | `supabase link` + `supabase db push` + `supabase functions deploy` + Google OAuth PKCE real + assinatura de release com `keystore.properties` pessoal | `NOT_RUN` (aguarda validação local em emulador) |
