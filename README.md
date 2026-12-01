# Finanças do Casal (Monorepo Android Kotlin + Supabase)

Aplicativo Android nativo de gestão financeira pessoal e compartilhada para uso exclusivo de um casal, integrado ao backend Supabase no mesmo repositório (`app/` + `supabase/`), conforme [PRD_FINANCAS_DO_CASAL.md](PRD_FINANCAS_DO_CASAL.md) e [docs/SUPABASE_CONTRATO.md](docs/SUPABASE_CONTRATO.md).

> **Histórico:** a versão web anterior (Next.js + TypeScript + Vercel, Sprints 00–11) está preservada na tag git `archive/web-v1-final`. Este repositório contém **somente o app Android em Kotlin (`app/`)** e o **backend Supabase (`supabase/`: 54 migrações SQL, 110 suítes `pgTAP`, `seed.sql` e 3 Edge Functions Deno)**.

## Requisitos locais

- **JDK 21 LTS** (Amazon Corretto / Eclipse Temurin 21)
- **Android SDK 37.2** (`platform-tools`, `build-tools;37.0.0`, `platforms;android-37.2`)
- **Docker Desktop + Node.js (`npx supabase`)** para rodar e testar o backend Supabase local
- Opcional: **Android Studio** ou dispositivo/emulador Android (API 26+)

## 1. Subir o backend Supabase local no Docker

```powershell
# Sobe PostgreSQL 17, GoTrue, PostgREST, Storage e Studio em http://127.0.0.1:54321
npx supabase start

# Aplica todas as 54 migrações + seed sintético e executa os testes pgTAP (110 arquivos / 3253 testes)
npx supabase db reset
npx supabase test db

# Em outro terminal, sobe as 3 Edge Functions (import-gateway, evidence-gateway, export-gateway)
npx supabase functions serve --no-verify-jwt
```

Consulte `npx supabase status` para obter a `ANON_KEY` local sintética. Usuários de desenvolvimento do `seed.sql` (senha `synthetic-local-only`): `a@example.test`, `b@example.test` e `externo@example.test`.

## 2. Configurar `local.properties` para o app Android

Copie `local.properties.example` para `local.properties` (ignorado pelo Git):

```properties
sdk.dir=C:\\Users\\<usuario>\\AppData\\Local\\Android\\Sdk
# Emulador Android conectando ao Docker na máquina host:
SUPABASE_URL=http://10.0.2.2:54321
SUPABASE_PUBLISHABLE_KEY=<anon-key-do-supabase-status>
```

> **Nunca** coloque `SUPABASE_SERVICE_ROLE_KEY`, segredos Pluggy ou senhas de keystore no repositório. Sem `local.properties`, o build compila normalmente e permite explorar todas as telas no **Modo Demo Sintético (`E01`–`E06`, somente leitura + prévia)**.

## 3. Compilar, testar (offline e live Docker) e gerar APK

```powershell
# Verificação completa local (testes unitários + Robolectric/Compose + Lint + APKs)
.\gradlew.bat testDebugUnitTest lintDebug assembleDebug assembleRelease

# Incluir a suíte de integração end-to-end contra o Supabase Docker local:
$env:SUPABASE_LIVE_URL = "http://127.0.0.1:54321"
$env:SUPABASE_LIVE_ANON_KEY = "<anon-key-do-supabase-status>"
.\gradlew.bat testDebugUnitTest --tests "*SupabaseDockerIntegrationTest" --rerun
```

Saídas geradas:
- **Debug APK (desenvolvimento/testes):** `app/build/outputs/apk/debug/app-debug.apk`
- **Release APK (uso diário nos dois celulares):** `app/build/outputs/apk/release/app-release.apk` (assinado automaticamente quando `keystore.properties` estiver presente fora do Git; veja [docs/OPERACAO.md](docs/OPERACAO.md)).

Instalar no celular/emulador conectado via USB (`adb`):

```powershell
adb reverse tcp:54321 tcp:54321 # opcional para celular físico apontando para 127.0.0.1:54321
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## Documentação

- [PRD do Produto](PRD_FINANCAS_DO_CASAL.md)
- [Contrato do Backend Supabase](docs/SUPABASE_CONTRATO.md)
- [Design System (Preto & Azul + Mulish)](docs/DESIGN_SYSTEM.md)
- [Decisões Arquiteturais](docs/DECISOES.md)
- [Operação, Docker Local, Deploy Cloud e Assinatura de APK](docs/OPERACAO.md)
- [Progresso](docs/PROGRESSO.md) e [Validação](docs/VALIDACAO.md)
