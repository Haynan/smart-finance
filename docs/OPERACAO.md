# Operação — Finanças do Casal (Android Kotlin + Backend Supabase)

## 1. Ambiente de desenvolvimento Android

Requisitos locais:
- **JDK 17 LTS** (Eclipse Temurin 17)
- **Android SDK 35** (`platform-tools`, `build-tools;35.0.0`, `platforms;android-35`)

Configurar `local.properties` na raiz (arquivo ignorado pelo Git; usar `local.properties.example` como modelo):

```properties
sdk.dir=C:\\Users\\<usuario>\\AppData\\Local\\Android\\Sdk
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<publishable-ou-anon-key>
```

> Para testar contra Supabase local rodando no Docker na mesma máquina:
> - Emulador Android: `SUPABASE_URL=http://10.0.2.2:54321`
> - Aparelho físico no mesmo Wi-Fi (com `adb reverse tcp:54321 tcp:54321`): `SUPABASE_URL=http://127.0.0.1:54321`

**Proibido:** nunca colocar `SUPABASE_SERVICE_ROLE_KEY`, `PLUGGY_CLIENT_SECRET`, senhas ou tokens reais em `local.properties`, `BuildConfig`, código ou logs.

---

## 2. Verificação local e geração dos APKs

```powershell
# Gate completo: testes unitários/Robolectric/Compose + Lint + Debug APK + Release APK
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

Ou transfira o `.apk` para o celular e habilite "Instalar apps desconhecidos" apenas durante a instalação.

---

## 4. Extração do Backend Supabase (Repositório Separado)

As **53 migrações SQL** (tabelas, RLS, views `public.*_read` e RPCs `public.*`) foram preservadas integralmente na tag git `archive/web-v1-final`. Para extrair o backend para um repositório separado (ex.: `smart-finance-backend`):

```powershell
git archive archive/web-v1-final supabase/ -o supabase-backend.zip
```

### 4.1 Configuração de Auth no Supabase para o APK Android
1. **Redirect URL (OAuth PKCE Google):** adicionar `financasdocasal://auth/callback` em **Authentication → URL Configuration → Redirect URLs** no painel do Supabase.
2. **Provedor Google + Allowlist:** habilitar Google OAuth e executar `private.initialize_household(id, nome, emailA, emailB)` conforme o procedimento administrativo da migração inicial; o hook `before_user_created` continua bloqueando qualquer terceiro e-mail.
3. **MFA TOTP (AAL2):** manter MFA TOTP habilitado; todas as views e RPCs financeiras exigem `aal2`.

### 4.2 As 3 Supabase Edge Functions finas (`functions-kt`)
Para manter as 53 migrações intactas sem jamais expor `service_role` no APK, publique 3 Edge Functions no repositório de backend Supabase (todas validam `Authorization: Bearer <jwt>` com `aal2`, membership e aceite da política antes de usar `SUPABASE_SERVICE_ROLE_KEY` somente no ambiente da Edge Function):

1. **`import-gateway`** — recebe `{ action: "PREVIEW" | "COMMIT" | "PREVIEW_UNDO" | "UNDO", ... }` e chama `preview_file_import_batch`, `commit_file_import_batch`, `preview_undo_file_import` ou `undo_file_import`.
2. **`evidence-gateway`** — recebe `{ action: "PREPARE" | "CONFIRM" | "DOWNLOAD_TICKET" | "DELETE", ... }`, gerencia uploads assinados no bucket privado `financial-evidence`, valida magic bytes/tamanho (≤ 5 MiB)/`SHA-256` no servidor e chama `reserve_financial_evidence`, `finalize_financial_evidence`, `issue_financial_evidence_download`, `consume_financial_evidence_download` e `request_delete_financial_evidence`.
3. **`export-gateway`** — recebe `{ filters, cursor? }`, executa `reserve_financial_export` com o JWT do usuário seguido de `read_reserved_financial_export` no servidor e retorna páginas de 50 linhas + `SHA-256`.

> **Nota sobre Supabase Free:** projetos gratuitos pausam após 7 dias de inatividade; reative pelo painel do Supabase caso o app exiba indisponibilidade após longo período sem uso.

---

## 5. Segurança, privacidade e recuperação

- **Sessão local:** o refresh token do Supabase é persistido cifrado via Android Keystore (AES-256-GCM) e apagado integralmente no logout, juntamente com os estados em memória (`StateFlow`).
- **Trava biométrica e tela segura:** `BiometricPrompt` (`BIOMETRIC_STRONG or DEVICE_CREDENTIAL`) e `FLAG_SECURE` (bloqueio de captura/prévia em apps recentes) podem ser ativados nas Configurações.
- **Recuperação de perda de autenticador TOTP:** processo estritamente administrativo no painel do Supabase (remover fator perdido, revogar sessões e desabilitar temporariamente na allowlist em caso de incidente). Nunca desabilitar RLS/AAL2 nem criar bypass no APK.
- **Backup do banco e anexos:** realizado diretamente sobre o projeto Supabase (dump PostgreSQL + bucket `financial-evidence`, cifrado fora do repositório).
