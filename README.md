# Finanças do Casal (Android — Kotlin / Jetpack Compose)

Aplicativo Android nativo de gestão financeira pessoal e compartilhada para uso exclusivo de um casal, conforme [PRD_FINANCAS_DO_CASAL.md](PRD_FINANCAS_DO_CASAL.md) e [docs/SUPABASE_CONTRATO.md](docs/SUPABASE_CONTRATO.md).

> **Histórico:** a versão web anterior (Next.js + Supabase, Sprints 00–11) está preservada integralmente na tag git `archive/web-v1-final`. Este repositório contém **somente o aplicativo Android em Kotlin**. O backend Supabase (53 migrações + 3 Edge Functions) é mantido separadamente conforme [docs/OPERACAO.md](docs/OPERACAO.md).

## Requisitos locais

- **JDK 21 LTS** (Amazon Corretto / Eclipse Temurin 21)
- **Android SDK 37.2** (`platform-tools`, `build-tools;37.0.0`, `platforms;android-37.2`)
- Opcional: **Android Studio** ou dispositivo Android (API 26+) com depuração USB / sideload habilitado

## Configuração local

1. Copie `local.properties.example` para `local.properties` (arquivo ignorado pelo Git) e informe a URL e a chave pública (*publishable/anon*) do seu projeto Supabase:

```properties
sdk.dir=C:\\Users\\<usuario>\\AppData\\Local\\Android\\Sdk
SUPABASE_URL=https://<projeto>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<chave-publica-anon>
```

> **Nunca** coloque `SUPABASE_SERVICE_ROLE_KEY`, segredos Pluggy ou senhas de keystore no repositório. Sem `local.properties`, o build compila normalmente e permite explorar todas as telas no **Modo Demo Sintético (`E01`–`E06`, somente leitura + prévia)**.

## Compilar, testar e gerar APK

```powershell
# Verificação completa local (testes unitários + Robolectric/Compose + Lint + APKs)
.\gradlew.bat testDebugUnitTest lintDebug assembleDebug assembleRelease
```

Saídas geradas:
- **Debug APK (desenvolvimento/testes):** `app/build/outputs/apk/debug/app-debug.apk`
- **Release APK (uso diário nos dois celulares):** `app/build/outputs/apk/release/app-release.apk` (assinado automaticamente quando `keystore.properties` estiver presente fora do Git; veja [docs/OPERACAO.md](docs/OPERACAO.md)).

Instalar no celular conectado via USB (`adb`):

```powershell
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## Documentação

- [PRD do Produto](PRD_FINANCAS_DO_CASAL.md)
- [Contrato Congelado do Backend Supabase](docs/SUPABASE_CONTRATO.md)
- [Design System (Preto & Azul + Mulish)](docs/DESIGN_SYSTEM.md)
- [Decisões Arquiteturais](docs/DECISOES.md)
- [Operação, Extração do Backend e Assinatura de APK](docs/OPERACAO.md)
- [Progresso](docs/PROGRESSO.md) e [Validação](docs/VALIDACAO.md)
