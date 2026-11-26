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
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.IOException
import java.net.URLEncoder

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
private data class PersistedSession(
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

    val isBackendConfigured: Boolean
        get() = SupabaseClientFactory.isConfigured(baseUrl, publishableKey)

    fun currentAccessToken(): String? = _sessionState.value.accessToken

    fun restorePersistedSession(requireBiometricLock: Boolean = false) {
        val raw = sessionStorage.loadSessionJson() ?: return
        val saved = runCatching { json.decodeFromString<PersistedSession>(raw) }.getOrNull() ?: return
        val gate = if (saved.aal2) AuthGateState.READY_AAL2 else AuthGateState.MFA_CHALLENGE_REQUIRED
        _sessionState.value = _sessionState.value.copy(
            gate = gate,
            accessToken = saved.accessToken,
            refreshToken = saved.refreshToken,
            userId = saved.userId,
            verifiedFactorId = saved.verifiedFactorId,
            biometricLocked = requireBiometricLock && gate == AuthGateState.READY_AAL2,
        )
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
        val redirect = URLEncoder.encode("financasdocasal://auth/callback", "UTF-8")
        return "${baseUrl.trimEnd('/')}/auth/v1/authorize?provider=google&redirect_to=$redirect"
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

    fun handleOAuthCallback(accessToken: String, refreshToken: String, userId: String, hasVerifiedFactor: Boolean, factorId: String? = null) {
        val gate = if (hasVerifiedFactor) AuthGateState.MFA_CHALLENGE_REQUIRED else AuthGateState.MFA_ENROLL_REQUIRED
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
            val factorId = obj["id"]?.jsonPrimitive?.content.orEmpty()
            val totp = obj["totp"]?.jsonObject
            val uri = totp?.get("uri")?.jsonPrimitive?.content.orEmpty()
            val secret = totp?.get("secret")?.jsonPrimitive?.content.orEmpty()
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
            val challengeId = json.parseToJsonElement(challengeRes.bodyAsText()).jsonObject["id"]?.jsonPrimitive?.content.orEmpty()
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
            val newAccess = obj["access_token"]?.jsonPrimitive?.content ?: token
            val newRefresh = obj["refresh_token"]?.jsonPrimitive?.content ?: _sessionState.value.refreshToken.orEmpty()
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
            refreshMembershipGate()
            CommandResult.Ok(Unit)
        } catch (_: IOException) {
            CommandResult.Failure(CommandErrorCode.OFFLINE, "Sem conexão para validar o código MFA.")
        }
    }

    suspend fun refreshMembershipGate() {
        val token = currentAccessToken() ?: return
        val res = runCatching {
            httpClient.get("${baseUrl.trimEnd('/')}/rest/v1/my_membership?select=*") {
                header("apikey", publishableKey)
                header(HttpHeaders.Authorization, "Bearer $token")
            }
        }.getOrNull()
        if (res != null && res.status.value in 200..299) {
            val arr = runCatching { json.parseToJsonElement(res.bodyAsText()).jsonArray }.getOrNull()
            val row = arr?.firstOrNull()?.jsonObject
            if (row != null) {
                val acceptedAt = row["shared_policy_accepted_at"]?.jsonPrimitive?.content
                val acceptedVersion = row["accepted_policy_version"]?.jsonPrimitive?.content
                val sharedVersion = row["shared_policy_version"]?.jsonPrimitive?.content ?: "1"
                val accepted = !acceptedAt.isNullOrBlank() && acceptedVersion == sharedVersion
                _sessionState.value = _sessionState.value.copy(
                    gate = if (accepted) AuthGateState.READY_AAL2 else AuthGateState.ONBOARDING_REQUIRED,
                    householdId = row["household_id"]?.jsonPrimitive?.content,
                    memberId = row["member_id"]?.jsonPrimitive?.content,
                    displayName = row["display_name"]?.jsonPrimitive?.content ?: "",
                    policyAccepted = accepted,
                    sharedPolicyVersion = sharedVersion,
                    membershipVersion = row["version"]?.jsonPrimitive?.content?.toIntOrNull() ?: 1,
                )
                return
            }
        }
        _sessionState.value = _sessionState.value.copy(gate = AuthGateState.READY_AAL2)
    }

    fun requireMfaChallenge() {
        if (_sessionState.value.gate != AuthGateState.DEMO_MODE) {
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
        sessionStorage.clear()
        _sessionState.value = AuthSessionState(gate = AuthGateState.UNAUTHENTICATED)
    }

    private fun applyAuthTokenPayload(payload: JsonObject) {
        val access = payload["access_token"]?.jsonPrimitive?.content.orEmpty()
        val refresh = payload["refresh_token"]?.jsonPrimitive?.content.orEmpty()
        val userObj = payload["user"]?.jsonObject
        val uid = userObj?.get("id")?.jsonPrimitive?.content.orEmpty()
        val factors = userObj?.get("factors")?.jsonArray.orEmpty()
        val verified = factors.firstOrNull {
            val f = it.jsonObject
            f["factor_type"]?.jsonPrimitive?.content == "totp" &&
                f["status"]?.jsonPrimitive?.content == "verified"
        }?.jsonObject?.get("id")?.jsonPrimitive?.content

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
}
