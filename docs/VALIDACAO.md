# Validação — Finanças do Casal (Android Kotlin)

> Evidências históricas da versão web (Sprints 00–11) permanecem preservadas na tag git `archive/web-v1-final`. A partir de 26/11/2026, este documento registra exclusivamente as evidências reais da refatoração para **Android Nativo (Kotlin / Jetpack Compose / APK)**.

## Matriz de Cobertura `CT-01..60` (Disposição Android)

| Faixa / ID | Escopo | Disposição nesta base Android | Estado |
|---|---|---|---|
| `CT-01..17` | Dinheiro, centavos, datas dia 31, rendas, rateios, `E01`–`E03`, OFX/CSV, revisão e regras | Domínio Kotlin + contratos `MockEngine` + UI Compose | Pendente |
| `CT-18`, `CT-20`, `CT-52`, `CT-57..60` | Webhooks Pluggy, consentimento Pluggy, modos `mock`/`sandbox`/`personal` | `N/A no APK` (permanece no repositório separado de backend Supabase) | `N/A (backend)` |
| `CT-19` | Retomada/idempotência de operações interrompidas | Idempotência `p_key` e blocos OFX/CSV no cliente Android | Pendente |
| `CT-21..37` | Conciliação, diferenças, cartões/faturas/parcelamentos, terceiros `E04`–`E06`, estornos, fechamento e CAS | Domínio Kotlin + contratos `MockEngine` + UI Compose | Pendente |
| `CT-38..40`, `CT-50` | Isolamento, AAL2/MFA, ausência de segredos/`service_role` no APK, `FLAG_SECURE`, limpeza no logout | Testes de segurança, reflexão `BuildConfig`, `LogRedactor`, `AuthRepository` | Pendente |
| `CT-41..42` | Validação de arquivos/magic bytes, OWASP CSV Injection, layout mobile `360dp` | `ImportExportAndEvidenceTest` + Compose UI Test (Robolectric) | Pendente |
| `CT-43` | Backup cifrado e restauração | Processo operacional no repositório de backend Supabase (`docs/OPERACAO.md`) | `N/A (backend)` |
| `CT-44..49`, `CT-51`, `CT-53..56` | Conflito CAS, lançamentos manuais, transferências, rateios, orçamento/relatórios, alocação cumulativa, idempotência e reversões | Domínio Kotlin + contratos `MockEngine` + ViewModels/Compose | Pendente |
| **Gate Ao Vivo** | Google OAuth PKCE real, MFA TOTP AAL2 real, PostgREST e 3 Edge Functions (`import-gateway`, `evidence-gateway`, `export-gateway`) em projeto Supabase real | Aguarda extração e publicação do repositório de backend | `NOT_RUN` |

## Registro de Execuções (RED → GREEN)

*(As entradas serão registradas a cada tarefa concluída com comandos realmente executados, resultados, contagens e commits.)*
