# Operação — Finanças do Casal (Monorepo Android Kotlin + Supabase)

## 1. Ambiente de desenvolvimento local (Android + Supabase Docker)

Requisitos locais:
- **JDK 21 LTS** (Amazon Corretto / Eclipse Temurin 21)
- **Android SDK 37.2** (`platform-tools`, `build-tools;37.0.0`, `platforms;android-37.2`)
- **Docker Desktop + Node.js (`npx supabase`)**

### 1.1 Subir o backend Supabase no Docker

```powershell
# Sobe PostgreSQL 17, GoTrue, PostgREST, Storage e Studio em http://127.0.0.1:54321
npx supabase start

# Aplica todas as 54 migrações + seed sintético e executa as 110 suítes pgTAP
npx supabase db reset
npx supabase test db

# Em outro terminal, sobe as 3 Edge Functions Deno (import-gateway, evidence-gateway, export-gateway)
npx supabase functions serve --no-verify-jwt
```

Consulte `npx supabase status` para ver `API URL` (`http://127.0.0.1:54321`) e `ANON_KEY` sintética local.  
Usuários sintéticos de desenvolvimento (`supabase/seed.sql`, senha `synthetic-local-only`): `a@example.test`, `b@example.test` (Família A) e `externo@example.test` (Família B, para provas de isolamento RLS).

### 1.2 Configurar `local.properties` para o app Android

Copie `local.properties.example` para `local.properties` (ignorado pelo Git):

```properties
sdk.dir=C:\\Users\\<usuario>\\AppData\\Local\\Android\\Sdk
# Emulador Android conectando ao Supabase Docker local:
SUPABASE_URL=http://10.0.2.2:54321
# Aparelho físico via `adb reverse tcp:54321 tcp:54321`:
# SUPABASE_URL=http://127.0.0.1:54321
# Ou Supabase Cloud:
# SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<publishable-ou-anon-key>
```

**Proibido:** nunca colocar `SUPABASE_SERVICE_ROLE_KEY`, `PLUGGY_CLIENT_SECRET`, senhas ou tokens reais em `local.properties`, `BuildConfig`, código Kotlin ou logs.

---

## 2. Verificação local e geração dos APKs

```powershell
# Gate offline completo: testes unitários/Robolectric/Compose + Lint + Debug APK + Release APK
.\gradlew.bat testDebugUnitTest lintDebug assembleDebug assembleRelease

# Gate incluindo integração live contra o Supabase Docker:
$env:SUPABASE_LIVE_URL = "http://127.0.0.1:54321"
$env:SUPABASE_LIVE_ANON_KEY = "<anon-key-do-supabase-status>"
.\gradlew.bat testDebugUnitTest lintDebug assembleDebug assembleRelease
```

Artefatos gerados:
- `app/build/outputs/apk/debug/app-debug.apk`
- `app/build/outputs/apk/release/app-release.apk` (ou `app-release-unsigned.apk` quando `keystore.properties` não estiver presente)

---

## 3. Assinatura do APK `release` para os celulares do casal (sideload)

Para instalar nos celulares do proprietário e da esposa permitindo atualizações futuras **sem perder sessão/preferências** (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), gere uma única chave pessoal fora do repositório:

```powershell
keytool -genkeypair -v `
  -keystore "$env:USERPROFILE\.android\financas-casal-release.jks" `
  -alias financas-casal `
  -keyalg RSA -keysize 2048 -validity 10000
```

Crie `keystore.properties` na raiz do projeto (ignorado pelo `.gitignore` — **nunca commitar**):

```properties
storeFile=C:\\Users\\<usuario>\\.android\\financas-casal-release.jks
storePassword=<sua-senha>
keyAlias=financas-casal
keyPassword=<sua-senha>
```

Guarde o arquivo `.jks` e a senha em um gerenciador de senhas / backup seguro. Ao rodar `.\gradlew.bat assembleRelease`, o Gradle gera `app/build/outputs/apk/release/app-release.apk` assinado e otimizado com R8 (`isDebuggable = false`).

Instalação via USB:

```powershell
adb install -r app/build/outputs/apk/release/app-release.apk
```

---

## 4. Publicação do Backend no Supabase Cloud (quando liberar uso real)

Como `supabase/` está neste mesmo repositório:

```powershell
npx supabase link --project-ref <project-ref>
npx supabase db push
npx supabase functions deploy import-gateway --no-verify-jwt
npx supabase functions deploy evidence-gateway --no-verify-jwt
npx supabase functions deploy export-gateway --no-verify-jwt
```

### 4.1 Configuração de Auth no Supabase Cloud
1. **Redirect URL (OAuth PKCE Google):** adicionar `financasdocasal://auth/callback` em **Authentication → URL Configuration → Redirect URLs**.
2. **Provedor Google + Allowlist:** habilitar Google OAuth e inicializar o casal via `private.initialize_household(id, nome, emailA, emailB)`; o hook `before_user_created` continua bloqueando terceiros e `[auth.email] enable_signup = false` impede cadastros públicos por e-mail.
3. **Sem MFA TOTP:** `[auth.mfa.totp]` permanece desabilitado; as 54 migrações operam em `aal1` com RLS por `household_id` + política compartilhada, enquanto o Android protege o acesso local com biometria/PIN (`BiometricPrompt`).

> **Nota sobre Supabase Free:** projetos gratuitos pausam após 7 dias de inatividade; reative pelo painel do Supabase caso o app exiba indisponibilidade após longo período sem uso.

---

## 5. Segurança, privacidade e recuperação

- **Sessão local:** o refresh token do Supabase é persistido cifrado via Android Keystore (AES-256-GCM) e apagado integralmente no logout, juntamente com os estados em memória (`StateFlow`).
- **Trava biométrica e tela segura:** `BiometricPrompt` (`BIOMETRIC_STRONG or DEVICE_CREDENTIAL`) e `FLAG_SECURE` (bloqueio de captura/prévia em apps recentes) protegem o acesso nos dois aparelhos do casal.
- **Perda ou roubo de aparelho:** revogar sessões do usuário no painel do Supabase Auth e desativar temporariamente o vínculo na allowlist (`private.allowed_identities` / `public.household_members`). Nunca desabilitar RLS nem embutir `service_role` no APK.
- **Backup do banco e anexos:** realizado diretamente sobre o projeto Supabase (dump PostgreSQL + bucket privado `financial-evidence`, cifrado fora do repositório).
