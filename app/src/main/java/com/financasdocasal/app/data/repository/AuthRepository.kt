package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.SupabaseClientFactory
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.security.SessionStorage
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.IOException
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList

enum class AuthGateState {
    UNAUTHENTICATED,
    MFA_ENROLL_REQUIRED,
    MFA_CHALLENGE_REQUIRED,
    ONBOARDING_REQUIRED,
    READY_AAL2,
    DEMO_MODE,
}

data class TotpEnrollment(
    val factorId: String,
    val qrUri: String,
    val secret: String,
)

data class AuthSessionState(
    val gate: AuthGateState = AuthGateState.UNAUTHENTICATED,
    val accessToken: String? = null,
    val refreshToken: String? = null,
    val userId: String? = null,
    val displayName: String = "",
    val householdId: String? = null,
    val householdName: String = "Finanças do Casal",
    val memberId: String? = null,
    val verifiedFactorId: String? = null,
    val policyAccepted: Boolean = false,
    val sharedPolicyVersion: String = "1",
    val membershipVersion: Int = 1,
    val biometricLocked: Boolean = false,
)

@Serializable
internal data class PersistedSession(
    val accessToken: String,
    val refreshToken: String,
    val userId: String,
    val aal2: Boolean,
    val verifiedFactorId: String? = null,
)

class AuthRepository(
    private val baseUrl: String,
    private val publishableKey: String,
    private val httpClient: HttpClient,
    private val sessionStorage: SessionStorage,
    private val json: Json = SupabaseClientFactory.strictJson,
) {
    private val _sessionState = MutableStateFlow(AuthSessionState())
    val sessionState: StateFlow<AuthSessionState> = _sessionState.asStateFlow()

    private val sessionWipedListeners = CopyOnWriteArrayList<() -> Unit>()

    @Volatile
    private var pendingPkceVerifier: String? = null

    @Volatile
    private var pendingOAuthState: String? = null

    val isBackendConfigured: Boolean
        get() = SupabaseClientFactory.isConfigured(baseUrl, publishableKey)

    fun currentAccessToken(): String? = _sessionState.value.accessToken

    fun addOnSessionWipedListener(listener: () -> Unit) {
        sessionWipedListeners.add(listener)
    }

    fun restorePersistedSession(requireBiometricLock: Boolean = false): Boolean {
        val raw = sessionStorage.loadSessionJson() ?: return false
        val saved = runCatching { json.decodeFromString<PersistedSession>(raw) }.getOrNull() ?: return false
        val gate = if (saved.aal2) AuthGateState.READY_AAL2 else AuthGateState.MFA_CHALLENGE_REQUIRED
        _sessionState.value = _sessionState.value.copy(
            gate = gate,
            accessToken = saved.accessToken,
            refreshToken = saved.refreshToken,
            userId = saved.userId,
            verifiedFactorId = saved.verifiedFactorId,
            biometricLocked = requireBiometricLock && gate == AuthGateState.READY_AAL2,
        )
        return true
    }

    fun unlockBiometric() {
        _sessionState.value = _sessionState.value.copy(biometricLocked = false)
    }

    fun lockForBiometric() {
        if (_sessionState.value.gate == AuthGateState.READY_AAL2 || _sessionState.value.gate == AuthGateState.DEMO_MODE) {
            _sessionState.value = _sessionState.value.copy(biometricLocked = true)
        }
    }

    fun buildGoogleOAuthUrl(): String {
        val verifier = generateRandomUrlSafe(48)
        val challenge = base64UrlNoPadding(
            MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)),
        )
        val state = generateRandomUrlSafe(24)
        pendingPkceVerifier = verifier
        pendingOAuthState = state
        val redirect = URLEncoder.encode("financasdocasal://auth/callback", "UTF-8")
        return "${baseUrl.trimEnd('/')}/auth/v1/authorize" +
            "?provider=google" +
            "&redirect_to=$redirect" +
            "&code_challenge=$challenge" +
            "&code_challenge_method=S256" +
            "&state=$state"
    }

    suspend fun exchangeOAuthCode(code: String, state: String?): CommandResult<Unit> {
        val expectedState = pendingOAuthState
        val verifier = pendingPkceVerifier
        if (verifier.isNullOrBlank()) {
            return CommandResult.Failure(CommandErrorCode.AUTH_REQUIRED, "Fluxo OAuth expirado. Tente entrar novamente.")
        }
        if (expectedState != null && state != expectedState) {
            pendingPkceVerifier = null
            pendingOAuthState = null
            return CommandResult.Failure(CommandErrorCode.FORBIDDEN, "Estado OAuth inválido. Repita o login.")
        }
        pendingPkceVerifier = null
        pendingOAuthState = null
        return try {
            val response = httpClient.post("${baseUrl.trimEnd('/')}/auth/v1/token?grant_type=pkce") {
                header("apikey", publishableKey)
                contentType(ContentType.Application.Json)
                setBody(
                    buildJsonObject {
                        put("auth_code", code)
                        put("code_verifier", verifier)
                    }.toString(),
                )
            }
            if (response.status.value !in 200..299) {
                return CommandResult.Failure(CommandErrorCode.AUTH_REQUIRED, "Não foi possível concluir o login Google.")
            }
            val payload = json.parseToJsonElement(response.bodyAsText()).jsonObject
            applyAuthTokenPayload(payload)
            CommandResult.Ok(Unit)
        } catch (_: IOException) {
            CommandResult.Failure(CommandErrorCode.OFFLINE, "Sem conexão para concluir o login Google.")
        } catch (_: Exception) {
            CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Erro ao validar retorno do Google.")
        }
    }

    suspend fun signInWithEmail(email: String, password: String): CommandResult<Unit> {
        if (!isBackendConfigured) {
            return CommandResult.Failure(
                CommandErrorCode.CREDENTIALS_REQUIRED,
                "Configure SUPABASE_URL e SUPABASE_PUBLISHABLE_KEY em local.properties ou use o Modo Demo.",
            )
        }
        return try {
            val response = httpClient.post("${baseUrl.trimEnd('/')}/auth/v1/token?grant_type=password") {
                header("apikey", publishableKey)
                contentType(ContentType.Application.Json)
                setBody(
                    buildJsonObject {
                        put("email", email.trim())
                        put("password", password)
                    }.toString(),
                )
            }
            if (response.status.value !in 200..299) {
                return CommandResult.Failure(CommandErrorCode.AUTH_REQUIRED, "Credenciais inválidas ou usuário não autorizado.")
            }
            val payload = json.parseToJsonElement(response.bodyAsText()).jsonObject
            applyAuthTokenPayload(payload)
            CommandResult.Ok(Unit)
        } catch (_: IOException) {
            CommandResult.Failure(CommandErrorCode.OFFLINE, "Sem conexão para autenticar.")
        } catch (_: Exception) {
            CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Não foi possível entrar agora.")
        }
    }

    fun handleOAuthCallback(
        accessToken: String,
        refreshToken: String,
        userId: String,
        hasVerifiedFactor: Boolean,
        factorId: String? = null,
    ) {
        val gate = if (hasVerifiedFactor && !factorId.isNullOrBlank()) {
            AuthGateState.MFA_CHALLENGE_REQUIRED
        } else {
            AuthGateState.MFA_ENROLL_REQUIRED
        }
        sessionStorage.saveSessionJson(
            json.encodeToString(
                PersistedSession.serializer(),
                PersistedSession(accessToken, refreshToken, userId, aal2 = false, verifiedFactorId = factorId),
            ),
        )
        _sessionState.value = _sessionState.value.copy(
            gate = gate,
            accessToken = accessToken,
            refreshToken = refreshToken,
            userId = userId,
            verifiedFactorId = factorId,
        )
    }

    suspend fun resolveFactorsForCallback(accessToken: String, refreshToken: String, userId: String) {
        val verifiedId = fetchVerifiedTotpFactorId(accessToken)
        handleOAuthCallback(
            accessToken = accessToken,
            refreshToken = refreshToken,
            userId = userId,
            hasVerifiedFactor = verifiedId != null,
            factorId = verifiedId,
        )
    }

    suspend fun enrollTotp(friendlyName: String = "Finanças do Casal Android"): CommandResult<TotpEnrollment> {
        val token = currentAccessToken() ?: return CommandResult.Failure(CommandErrorCode.AUTH_REQUIRED, "Faça login primeiro.")
        return try {
            val response = httpClient.post("${baseUrl.trimEnd('/')}/auth/v1/factors") {
                header("apikey", publishableKey)
                header(HttpHeaders.Authorization, "Bearer $token")
                contentType(ContentType.Application.Json)
                setBody(
                    buildJsonObject {
                        put("factor_type", "totp")
                        put("friendly_name", friendlyName)
                    }.toString(),
                )
            }
            if (response.status.value !in 200..299) {
                return CommandResult.Failure(CommandErrorCode.MFA_REQUIRED, "Não foi possível iniciar o cadastro do autenticador.")
            }
            val obj = json.parseToJsonElement(response.bodyAsText()).jsonObject
            val factorId = obj["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val totp = obj["totp"]?.jsonObject
            val uri = totp?.get("uri")?.jsonPrimitive?.contentOrNull.orEmpty()
            val secret = totp?.get("secret")?.jsonPrimitive?.contentOrNull.orEmpty()
            _sessionState.value = _sessionState.value.copy(verifiedFactorId = factorId)
            CommandResult.Ok(TotpEnrollment(factorId = factorId, qrUri = uri, secret = secret))
        } catch (_: IOException) {
            CommandResult.Failure(CommandErrorCode.OFFLINE, "Sem conexão para configurar MFA.")
        }
    }

    suspend fun verifyTotp(factorId: String, code: String): CommandResult<Unit> {
        val cleanCode = code.filter { it.isDigit() }
        if (cleanCode.length != 6) {
            return CommandResult.Failure(CommandErrorCode.VALIDATION_ERROR, "Informe o código de 6 dígitos do autenticador.")
        }
        val token = currentAccessToken() ?: return CommandResult.Failure(CommandErrorCode.AUTH_REQUIRED, "Sessão expirada.")
        return try {
            val challengeRes = httpClient.post("${baseUrl.trimEnd('/')}/auth/v1/factors/$factorId/challenge") {
                header("apikey", publishableKey)
                header(HttpHeaders.Authorization, "Bearer $token")
                contentType(ContentType.Application.Json)
                setBody("{}")
            }
            if (challengeRes.status.value !in 200..299) {
                return CommandResult.Failure(CommandErrorCode.MFA_REQUIRED, "Não foi possível abrir o desafio MFA.")
            }
            val challengeId = json.parseToJsonElement(challengeRes.bodyAsText()).jsonObject["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val verifyRes = httpClient.post("${baseUrl.trimEnd('/')}/auth/v1/factors/$factorId/verify") {
                header("apikey", publishableKey)
                header(HttpHeaders.Authorization, "Bearer $token")
                contentType(ContentType.Application.Json)
                setBody(
                    buildJsonObject {
                        put("challenge_id", challengeId)
                        put("code", cleanCode)
                    }.toString(),
                )
            }
            if (verifyRes.status.value !in 200..299) {
                return CommandResult.Failure(CommandErrorCode.MFA_REQUIRED, "Código TOTP inválido ou expirado.")
            }
            val obj = json.parseToJsonElement(verifyRes.bodyAsText()).jsonObject
            val newAccess = obj["access_token"]?.jsonPrimitive?.contentOrNull ?: token
            val newRefresh = obj["refresh_token"]?.jsonPrimitive?.contentOrNull ?: _sessionState.value.refreshToken.orEmpty()
            val uid = _sessionState.value.userId.orEmpty()
            sessionStorage.saveSessionJson(
                json.encodeToString(
                    PersistedSession.serializer(),
                    PersistedSession(newAccess, newRefresh, uid, aal2 = true, verifiedFactorId = factorId),
                ),
            )
            _sessionState.value = _sessionState.value.copy(
                accessToken = newAccess,
                refreshToken = newRefresh,
                verifiedFactorId = factorId,
            )
            val membershipOk = refreshMembershipGate()
            if (!membershipOk) {
                return CommandResult.Failure(
                    CommandErrorCode.FORBIDDEN,
                    "Não foi possível confirmar seu vínculo na casa. Tente novamente.",
                )
            }
            CommandResult.Ok(Unit)
        } catch (_: IOException) {
            CommandResult.Failure(CommandErrorCode.OFFLINE, "Sem conexão para validar o código MFA.")
        }
    }

    /**
     * Fail-closed: nunca libera READY_AAL2 se my_membership falhar, retornar [] ou tiver aceite SQL null.
     */
    suspend fun refreshMembershipGate(): Boolean {
        val token = currentAccessToken() ?: return false
        val res = runCatching {
            httpClient.get("${baseUrl.trimEnd('/')}/rest/v1/my_membership?select=*") {
                header("apikey", publishableKey)
                header(HttpHeaders.Authorization, "Bearer $token")
            }
        }.getOrNull()

        if (res == null) {
            if (_sessionState.value.gate == AuthGateState.READY_AAL2) {
                _sessionState.value = _sessionState.value.copy(gate = AuthGateState.ONBOARDING_REQUIRED)
            }
            return false
        }
        if (res.status.value == 401) {
            signOut()
            return false
        }
        if (res.status.value in 200..299) {
            val arr = runCatching { json.parseToJsonElement(res.bodyAsText()).jsonArray }.getOrNull()
            val row = arr?.firstOrNull()?.jsonObject
            if (row != null) {
                val acceptedAt = row["shared_policy_accepted_at"]?.jsonPrimitive?.contentOrNull
                val acceptedVersion = row["accepted_policy_version"]?.jsonPrimitive?.contentOrNull
                val sharedVersion = row["shared_policy_version"]?.jsonPrimitive?.contentOrNull ?: "1"
                val accepted = !acceptedAt.isNullOrBlank() && acceptedVersion == sharedVersion
                _sessionState.value = _sessionState.value.copy(
                    gate = if (accepted) AuthGateState.READY_AAL2 else AuthGateState.ONBOARDING_REQUIRED,
                    householdId = row["household_id"]?.jsonPrimitive?.contentOrNull,
                    memberId = row["member_id"]?.jsonPrimitive?.contentOrNull,
                    displayName = row["display_name"]?.jsonPrimitive?.contentOrNull ?: "",
                    policyAccepted = accepted,
                    sharedPolicyVersion = sharedVersion,
                    membershipVersion = row["version"]?.jsonPrimitive?.contentOrNull?.toIntOrNull() ?: 1,
                )
                return true
            }
        }
        // Fail closed: membership vazio ou erro HTTP não libera READY_AAL2
        if (_sessionState.value.gate == AuthGateState.READY_AAL2) {
            _sessionState.value = _sessionState.value.copy(gate = AuthGateState.ONBOARDING_REQUIRED, policyAccepted = false)
        }
        return false
    }

    fun requireMfaChallenge() {
        if (_sessionState.value.gate != AuthGateState.DEMO_MODE &&
            _sessionState.value.gate != AuthGateState.UNAUTHENTICATED
        ) {
            _sessionState.value = _sessionState.value.copy(gate = AuthGateState.MFA_CHALLENGE_REQUIRED)
        }
    }

    fun enterDemoMode() {
        _sessionState.value = AuthSessionState(
            gate = AuthGateState.DEMO_MODE,
            displayName = "Integrante A (Demo)",
            householdId = "00000000-0000-4000-8000-000000000001",
            householdName = "Casa Sintética (Demo E01–E06)",
            memberId = "00000000-0000-4000-8000-00000000000a",
            policyAccepted = true,
        )
    }

    fun markOnboardingComplete(householdName: String) {
        _sessionState.value = _sessionState.value.copy(
            gate = AuthGateState.READY_AAL2,
            householdName = householdName.ifBlank { _sessionState.value.householdName },
            policyAccepted = true,
        )
    }

    fun signOut() {
        pendingPkceVerifier = null
        pendingOAuthState = null
        sessionStorage.clear()
        _sessionState.value = AuthSessionState(gate = AuthGateState.UNAUTHENTICATED)
        sessionWipedListeners.forEach { listener -> runCatching { listener() } }
    }

    private suspend fun applyAuthTokenPayload(payload: JsonObject) {
        val access = payload["access_token"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val refresh = payload["refresh_token"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val userObj = payload["user"]?.jsonObject
        val uid = userObj?.get("id")?.jsonPrimitive?.contentOrNull.orEmpty()
        val factors = userObj?.get("factors")?.jsonArray.orEmpty()
        var verified = factors.firstOrNull {
            val f = it.jsonObject
            f["factor_type"]?.jsonPrimitive?.contentOrNull == "totp" &&
                f["status"]?.jsonPrimitive?.contentOrNull == "verified"
        }?.jsonObject?.get("id")?.jsonPrimitive?.contentOrNull

        if (verified == null && factors.isEmpty() && access.isNotBlank()) {
            verified = fetchVerifiedTotpFactorId(access)
        }

        // Sempre exigir AAL2 após login inicial (AAL1 nunca libera finanças)
        val nextGate = if (verified != null) {
            AuthGateState.MFA_CHALLENGE_REQUIRED
        } else {
            AuthGateState.MFA_ENROLL_REQUIRED
        }
        sessionStorage.saveSessionJson(
            json.encodeToString(
                PersistedSession.serializer(),
                PersistedSession(access, refresh, uid, aal2 = false, verifiedFactorId = verified),
            ),
        )
        _sessionState.value = _sessionState.value.copy(
            gate = nextGate,
            accessToken = access,
            refreshToken = refresh,
            userId = uid,
            verifiedFactorId = verified,
        )
    }

    private suspend fun fetchVerifiedTotpFactorId(accessToken: String): String? = runCatching {
        val res = httpClient.get("${baseUrl.trimEnd('/')}/auth/v1/user") {
            header("apikey", publishableKey)
            header(HttpHeaders.Authorization, "Bearer $accessToken")
        }
        if (res.status.value !in 200..299) return@runCatching null
        val user = json.parseToJsonElement(res.bodyAsText()).jsonObject
        user["factors"]?.jsonArray?.firstOrNull {
            val f = it.jsonObject
            f["factor_type"]?.jsonPrimitive?.contentOrNull == "totp" &&
                f["status"]?.jsonPrimitive?.contentOrNull == "verified"
        }?.jsonObject?.get("id")?.jsonPrimitive?.contentOrNull
    }.getOrNull()

    private fun generateRandomUrlSafe(byteCount: Int): String {
        val bytes = ByteArray(byteCount)
        SecureRandom().nextBytes(bytes)
        return base64UrlNoPadding(bytes)
    }

    private fun base64UrlNoPadding(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}
