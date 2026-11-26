package com.financasdocasal.app.ui.screens

import androidx.compose.runtime.collectAsState
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.financasdocasal.app.data.fixtures.DemoGateway
import com.financasdocasal.app.data.preferences.InMemoryPreferencesRepository
import com.financasdocasal.app.data.repository.*
import com.financasdocasal.app.domain.model.FinancialReportSummary
import com.financasdocasal.app.ui.screens.commitments.CommitmentsScreen
import com.financasdocasal.app.ui.screens.commitments.CommitmentsViewModel
import com.financasdocasal.app.ui.screens.settlement.SettlementAndReportsScreen
import com.financasdocasal.app.ui.screens.settlement.SettlementReportsViewModel
import com.financasdocasal.app.ui.screens.settlement.SettlementTab
import com.financasdocasal.app.ui.theme.FinancasTheme
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.YearMonth

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp-xhdpi")
class CommitmentsDebtsAndSettlementTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun commitmentsReconciliationAndThirdPartyDebtsFollowNormativeRules() = runTest {
        val demo = DemoGateway()
        val vm = CommitmentsViewModel(
            recurrencesRepo = RecurrencesRepository(demo),
            reconciliationRepo = ReconciliationRepository(demo),
            debtsRepo = DebtsRepository(demo),
        )
        vm.load(YearMonth.of(2026, 11))

        // Comprovante malicioso é rejeitado antes de chamar evidence-gateway
        vm.validateAndUploadEvidence("OBLIGATION", "ob-fin", "falso.pdf", "EXE_BYTES".toByteArray())
        assertNotNull(vm.uiState.value.feedbackMessage)

        composeRule.setContent {
            val state = vm.uiState.collectAsState().value
            FinancasTheme {
                CommitmentsScreen(
                    state = state,
                    privacyHidden = false,
                    onSelectTab = { vm.selectTab(it) },
                    onToggleCalendarView = { vm.toggleCalendarView() },
                    onLoadCandidates = {},
                    onPickEvidenceFile = {},
                    onRefresh = {},
                )
            }
        }
        // Default mobile é Lista com ocorrências
        composeRule.onNodeWithText("Financiamento Moradia (E02)").assertIsDisplayed()

        // Aba Conciliação: candidato PENDING desabilitado, rótulo explicável (sem %)
        composeRule.onNodeWithText("Conciliação").performClick()
        vm.loadCandidates("ob-seg")
        composeRule.onNodeWithText("Correspondência forte").assertIsDisplayed()
        composeRule.onNodeWithText("Agendamento (bloqueado)").assertIsNotEnabled()

        // Aba Terceiros: E04/E05/E06
        composeRule.onNodeWithText("Terceiros").performClick()
        composeRule.onAllNodesWithText("Marina (Irmã)").onFirst().assertIsDisplayed()
        composeRule.onNodeWithText("R$ 1.600,00").assertIsDisplayed()
    }

    @Test
    fun settlementReportsAndNonCalculableIncomeRatioWorkCorrectly() = runTest {
        val demo = DemoGateway()
        val vm = SettlementReportsViewModel(
            settlementRepo = SettlementReportsRepository(demo),
            householdRepo = HouseholdRepository(demo),
            preferences = InMemoryPreferencesRepository(),
        )
        vm.load(YearMonth.of(2026, 11))

        composeRule.setContent {
            val state = vm.uiState.collectAsState().value
            FinancasTheme {
                SettlementAndReportsScreen(
                    state = state,
                    periodLabel = "Nov/2026",
                    privacyHidden = false,
                    onSelectTab = { vm.selectTab(it) },
                    onExportCsv = {},
                    onClosePeriod = { _, _ -> },
                    onRefresh = {},
                )
            }
        }
        composeRule.onNodeWithText("R$ 430,00").assertIsDisplayed()

        composeRule.onNodeWithText("Relatórios").performClick()
        composeRule.onNodeWithText("R$ 3.525,00").assertIsDisplayed()
        composeRule.onNodeWithText("R$ 55,00").assertIsDisplayed()
        composeRule.onAllNodesWithText("R$ 180,00").onFirst().assertIsDisplayed()
    }

    @Test
    fun incomeCommitmentPercentageReturnsNaoCalculavelWhenIncomeIsZeroOrNull() {
        val noIncome = FinancialReportSummary(period = "2026-11-01", consumptionCents = 100000L, confirmedIncomeCents = null)
        val zeroIncome = FinancialReportSummary(period = "2026-11-01", consumptionCents = 100000L, confirmedIncomeCents = 0L)
        org.junit.Assert.assertEquals("Não calculável", SettlementReportsViewModel.formatIncomeCommitment(noIncome, false))
        org.junit.Assert.assertEquals("Não calculável", SettlementReportsViewModel.formatIncomeCommitment(zeroIncome, false))
    }
}
