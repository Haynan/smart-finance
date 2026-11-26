package com.financasdocasal.app.ui.screens

import androidx.compose.runtime.collectAsState
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.financasdocasal.app.data.fixtures.DemoGateway
import com.financasdocasal.app.data.remote.SupabaseGateway
import com.financasdocasal.app.data.repository.CardsRepository
import com.financasdocasal.app.data.repository.HouseholdRepository
import com.financasdocasal.app.data.repository.TransactionsRepository
import com.financasdocasal.app.ui.screens.accounts.AccountsScreen
import com.financasdocasal.app.ui.screens.accounts.AccountsViewModel
import com.financasdocasal.app.ui.screens.transactions.ManualEntryDraft
import com.financasdocasal.app.ui.screens.transactions.TransactionsViewModel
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.YearMonth

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp-xhdpi")
class TransactionsAndAccountsFlowTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun jointAccountManualEntryRequiresExplicitPayerAndVersionConflictPreservesRuleDraft() = runTest {
        val engine = MockEngine { request ->
            val jsonHeaders = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            when {
                request.url.encodedPath.endsWith("/rpc/save_classification_rule") -> respond(
                    content = """{"ok":false,"code":"VERSION_CONFLICT","message":"Outro integrante editou esta regra.","correlationId":"11111111-1111-4111-8111-111111111111"}""",
                    status = HttpStatusCode.OK,
                    headers = jsonHeaders,
                )
                else -> respond("[]", HttpStatusCode.OK, jsonHeaders)
            }
        }
        val gateway = SupabaseGateway(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_pub",
            httpClient = HttpClient(engine),
            accessTokenProvider = { "jwt-aal2" },
        )
        val vm = TransactionsViewModel(TransactionsRepository(gateway), HouseholdRepository(gateway))

        // Conta conjunta sem pagador explícito deve ser bloqueada na validação (FIN-23)
        val jointDraft = ManualEntryDraft(
            accountId = "acc-joint",
            accountOwnership = "JOINT",
            civilDate = "2026-11-26",
            description = "Supermercado",
            amountRaw = "150,00",
            payerId = null,
            reason = "Compra semanal",
        )
        vm.submitManualEntry(jointDraft)
        assertNotNull(vm.uiState.value.formError)
        assertTrue(vm.uiState.value.formError!!.contains("pagador", ignoreCase = true))

        // Conflito CAS na regra deve preservar o texto digitado no rascunho (Review Focus #3)
        vm.updateRuleDraftName("Mercado 70/30 atualizado")
        vm.saveRuleDraft(ruleId = "rule-1", version = 1, reason = "Ajuste de prioridade")
        assertEquals("Mercado 70/30 atualizado", vm.uiState.value.ruleDraftName)
        assertNotNull(vm.uiState.value.versionConflictMessage)
    }

    @Test
    fun accountsScreenShowsUnknownBillTotalAsNaoInformadoAndInstallmentMonthlyValue() = runTest {
        val demo = DemoGateway()
        val vm = AccountsViewModel(HouseholdRepository(demo), CardsRepository(demo))
        vm.load()

        composeRule.setContent {
            val uiState = vm.uiState.collectAsState().value
            FinancasTheme {
                AccountsScreen(
                    state = uiState,
                    privacyHidden = false,
                    onSelectTab = { vm.selectTab(it) },
                    onRefresh = {},
                    onCreateAccount = { _, _, _, _, _, _ -> },
                    onPayBillPreview = { _, _, _, _ -> },
                )
            }
        }
        composeRule.onNodeWithText("Conta Corrente A").assertIsDisplayed()
        composeRule.onNodeWithText("Cartão Azul A").assertIsDisplayed()

        composeRule.onNodeWithText("Faturas").performClick()
        composeRule.onAllNodesWithText("Não informado").onFirst().assertIsDisplayed()

        composeRule.onNodeWithText("Parcelamentos").performClick()
        composeRule.onNodeWithText("Notebook Trabalho (6x R$ 200,00)").assertIsDisplayed()
    }
}
