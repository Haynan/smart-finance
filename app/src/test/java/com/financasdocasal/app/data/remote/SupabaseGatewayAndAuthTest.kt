package com.financasdocasal.app.data.remote

import com.financasdocasal.app.data.repository.AuthGateState
import com.financasdocasal.app.data.repository.AuthRepository
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.security.InMemorySessionStorage
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class SupabaseGatewayAndAuthTest {

    @Test
    fun supabaseGatewayParsesCommandResultErrorsAndOfflineCleanly() = runTest {
        val engine = MockEngine { request ->
            when {
                request.url.encodedPath.endsWith("/rpc/update_household_name") -> respond(
                    content = """{"ok":false,"code":"VERSION_CONFLICT","message":"Versão antiga.","correlationId":"11111111-1111-4111-8111-111111111111"}""",
                    status = HttpStatusCode.OK,
                    headers = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()),
                )
                request.url.encodedPath.endsWith("/rpc/reserve_financial_export") -> respond(
                    content = """{"ok":false,"code":"RATE_LIMITED","message":"Aguarde.","correlationId":"22222222-2222-4222-8222-222222222222","retryAfterSeconds":45}""",
                    status = HttpStatusCode.TooManyRequests,
                    headers = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()),
                )
                request.url.encodedPath.endsWith("/rpc/forbidden_call") -> respond(
                    content = """{"ok":false,"code":"FORBIDDEN","message":"Sem permissão.","correlationId":"33333333-3333-4333-8333-333333333333"}""",
                    status = HttpStatusCode.Forbidden,
                    headers = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()),
                )
                else -> throw IOException("No network")
            }
        }
        val gateway = SupabaseGateway(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_publishable_test",
            httpClient = HttpClient(engine),
            accessTokenProvider = { "jwt-token" },
        )

        val conflict = gateway.rpc<JsonObject>("update_household_name", buildJsonObject { put("p_name", "Casa") })
        assertTrue(conflict is CommandResult.Failure && conflict.code == CommandErrorCode.VERSION_CONFLICT)

        val limited = gateway.rpc<JsonObject>("reserve_financial_export", buildJsonObject {})
        assertTrue(limited is CommandResult.Failure && limited.code == CommandErrorCode.RATE_LIMITED && limited.retryAfterSeconds == 45)

        val forbidden = gateway.rpc<JsonObject>("forbidden_call", buildJsonObject {})
        assertTrue(forbidden is CommandResult.Failure && forbidden.code == CommandErrorCode.FORBIDDEN)

        val offline = gateway.rpc<JsonObject>("offline_call", buildJsonObject {})
        assertTrue(offline is CommandResult.Failure && offline.code == CommandErrorCode.OFFLINE)
    }

    @Test
    fun authRepositoryGoesDirectToReadyOrOnboardingWithoutMfaAndClearsSessionOnLogout() = runTest {
        val storage = InMemorySessionStorage()
        val auth = AuthRepository(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_publishable_test",
            httpClient = HttpClient(MockEngine { req ->
                val h = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                when {
                    req.url.encodedPath.endsWith("/auth/v1/token") -> respond(
                        content = """{"access_token":"jwt-aal1","refresh_token":"ref-1","user":{"id":"u1","email":"a@example.test"}}""",
                        status = HttpStatusCode.OK,
                        headers = h,
                    )
                    req.url.encodedPath.endsWith("/rest/v1/my_membership") -> respond(
                        content = """[{"household_id":"hh1","member_id":"m1","display_name":"Integrante A","shared_policy_version":"1","accepted_policy_version":"1","shared_policy_accepted_at":"2026-12-01T10:00:00Z","version":2}]""",
                        status = HttpStatusCode.OK,
                        headers = h,
                    )
                    else -> respond("[]", HttpStatusCode.OK, h)
                }
            }),
            sessionStorage = storage,
        )

        val login = auth.signInWithEmail("a@example.test", "senha-sintetica")
        assertTrue(login is CommandResult.Ok<*>)
        // Sem MFA TOTP: usuário com política aceita entra direto em READY
        assertEquals(AuthGateState.READY, auth.sessionState.value.gate)

        auth.enterDemoMode()
        assertEquals(AuthGateState.DEMO_MODE, auth.sessionState.value.gate)

        auth.signOut()
        assertEquals(AuthGateState.UNAUTHENTICATED, auth.sessionState.value.gate)
        assertEquals(null, storage.loadSessionJson())
    }
}
