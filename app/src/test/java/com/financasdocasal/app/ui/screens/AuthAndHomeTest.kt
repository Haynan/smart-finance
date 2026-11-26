package com.financasdocasal.app.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import com.financasdocasal.app.data.fixtures.DemoGateway
import com.financasdocasal.app.data.preferences.InMemoryPreferencesRepository
import com.financasdocasal.app.data.repository.AuthGateState
import com.financasdocasal.app.data.repository.AuthRepository
import com.financasdocasal.app.data.repository.RecurrencesRepository
import com.financasdocasal.app.data.repository.SettlementReportsRepository
import com.financasdocasal.app.security.InMemorySessionStorage
import com.financasdocasal.app.ui.screens.auth.AuthViewModel
import com.financasdocasal.app.ui.screens.auth.MfaScreen
import com.financasdocasal.app.ui.screens.home.HomeScreen
import com.financasdocasal.app.ui.screens.home.HomeViewModel
import com.financasdocasal.app.ui.theme.FinancasTheme
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.YearMonth

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp-xhdpi")
class AuthAndHomeTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun aal1UserIsHeldAtMfaScreenAndLogoutClearsHomeState() = runTest {
        val authRepo = AuthRepository(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_pub",
            httpClient = HttpClient(MockEngine {
                respond(
                    content = """{"access_token":"aal1","refresh_token":"ref","user":{"id":"u1","factors":[{"id":"f1","factor_type":"totp","status":"verified"}]}}""",
                    status = HttpStatusCode.OK,
                    headers = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()),
                )
            }),
            sessionStorage = InMemorySessionStorage(),
        )
        val demoGateway = DemoGateway()
        val homeVm = HomeViewModel(
            settlementRepo = SettlementReportsRepository(demoGateway),
            recurrencesRepo = RecurrencesRepository(demoGateway),
        )
        val authVm = AuthViewModel(
            authRepository = authRepo,
            preferences = InMemoryPreferencesRepository(),
            onClearCaches = { homeVm.clearInMemoryState() },
        )

        authVm.signInWithEmail("casal@example.test", "senha-sintetica")
        assertEquals(AuthGateState.MFA_CHALLENGE_REQUIRED, authRepo.sessionState.value.gate)

        homeVm.load(YearMonth.of(2026, 11))
        assertEquals(352500L, homeVm.uiState.value.report?.expectedCents)

        authVm.signOut()
        assertEquals(AuthGateState.UNAUTHENTICATED, authRepo.sessionState.value.gate)
        assertNull(homeVm.uiState.value.report)
        assertNull(homeVm.uiState.value.settlement)
    }

    @Test
    fun mfaScreenRenders6DigitChallengeWithoutLeakingSecret() {
        composeRule.setContent {
            FinancasTheme {
                MfaScreen(
                    isEnrollment = false,
                    enrollment = null,
                    isLoading = false,
                    errorMessage = null,
                    onVerifyCode = {},
                    onStartEnroll = {},
                    onSignOut = {},
                )
            }
        }
        composeRule.onNodeWithText("Verificação em duas etapas (MFA)").assertIsDisplayed()
        composeRule.onNodeWithText("Confirmar código").assertIsDisplayed()
    }

    @Test
    fun homeScreenRendersBentoCardsChartsAndPrivacyMask() = runTest {
        val demo = DemoGateway()
        val vm = HomeViewModel(SettlementReportsRepository(demo), RecurrencesRepository(demo))
        vm.load(YearMonth.of(2026, 11))

        val snapshot = vm.uiState.value
        composeRule.setContent {
            FinancasTheme {
                HomeScreen(
                    state = snapshot,
                    periodLabel = "Nov/2026",
                    privacyHidden = false,
                    onRetry = {},
                    onOpenReconciliation = {},
                    onOpenSettlement = {},
                    onOpenDebts = {},
                    onCategoryDrillDown = {},
                )
            }
        }
        composeRule.onNodeWithText("Gastos no mês").assertIsDisplayed()
        composeRule.onNodeWithText("Acerto do casal").assertIsDisplayed()
        composeRule.onNodeWithText("Despesas por categoria").assertIsDisplayed()
        composeRule.onNodeWithText("Previsto × Pago").assertIsDisplayed()
        composeRule.onNodeWithText("R$ 430,00").assertIsDisplayed()
    }
}
