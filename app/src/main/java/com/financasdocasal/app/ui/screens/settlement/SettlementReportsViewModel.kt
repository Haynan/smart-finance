package com.financasdocasal.app.ui.screens.settlement

import com.financasdocasal.app.data.preferences.PreferencesRepository
import com.financasdocasal.app.data.repository.HouseholdRepository
import com.financasdocasal.app.data.repository.SettlementReportsRepository
import com.financasdocasal.app.domain.model.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.buildJsonObject
import java.time.YearMonth
import java.util.Locale

enum class SettlementTab(val label: String) {
    SETTLEMENT("Acerto"),
    CLOSURE("Fechamento"),
    REPORTS("Relatórios"),
    EXPORT("Exportar CSV"),
}

data class SettlementReportsUiState(
    val isLoading: Boolean = false,
    val isSubmitting: Boolean = false,
    val isOffline: Boolean = false,
    val errorMessage: String? = null,
    val feedbackMessage: String? = null,
    val activeTab: SettlementTab = SettlementTab.SETTLEMENT,
    val settlement: MonthlySettlementSummary? = null,
    val openingBalances: List<OpeningBalanceDto> = emptyList(),
    val reimbursements: List<ReimbursementLinkDto> = emptyList(),
    val closure: PeriodClosureSummary? = null,
    val report: FinancialReportSummary? = null,
    val incomes: List<IncomePeriodDto> = emptyList(),
    val categories: List<CategoryDto> = emptyList(),
    val auditEvents: List<AuditEventDto> = emptyList(),
    val operationalStatus: OperationalStatusSummary? = null,
    val lastExportedCsvBytes: ByteArray? = null,
)

class SettlementReportsViewModel(
    private val settlementRepo: SettlementReportsRepository,
    private val householdRepo: HouseholdRepository,
    private val preferences: PreferencesRepository,
) {
    private val _uiState = MutableStateFlow(SettlementReportsUiState())
    val uiState: StateFlow<SettlementReportsUiState> = _uiState.asStateFlow()

    suspend fun load(period: YearMonth) {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null, isOffline = false)
        val setRes = settlementRepo.readMonthlySettlement(period)
        if (setRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isOffline = setRes.code == CommandErrorCode.OFFLINE,
                errorMessage = setRes.message,
            )
            return
        }
        val openRes = settlementRepo.listOpeningBalances()
        val reimbRes = settlementRepo.listReimbursementLinks()
        val closeRes = settlementRepo.readPeriodClosure(period)
        val repRes = settlementRepo.readFinancialReport(period)
        val incRes = householdRepo.listIncomes(period)
        val catRes = householdRepo.listCategories()
        val audRes = settlementRepo.listAuditEvents()
        val opRes = settlementRepo.readOperationalStatus()

        _uiState.value = _uiState.value.copy(
            isLoading = false,
            settlement = (setRes as CommandResult.Ok).data,
            openingBalances = (openRes as? CommandResult.Ok)?.data ?: emptyList(),
            reimbursements = (reimbRes as? CommandResult.Ok)?.data ?: emptyList(),
            closure = (closeRes as? CommandResult.Ok)?.data,
            report = (repRes as? CommandResult.Ok)?.data,
            incomes = (incRes as? CommandResult.Ok)?.data ?: emptyList(),
            categories = (catRes as? CommandResult.Ok)?.data ?: emptyList(),
            auditEvents = (audRes as? CommandResult.Ok)?.data ?: emptyList(),
            operationalStatus = (opRes as? CommandResult.Ok)?.data,
        )
    }

    fun selectTab(tab: SettlementTab) {
        _uiState.value = _uiState.value.copy(activeTab = tab)
    }

    suspend fun closePeriod(period: YearMonth, reason: String) {
        val closure = _uiState.value.closure ?: return
        if (closure.blockingIntegrityErrors.isNotEmpty()) {
            _uiState.value = _uiState.value.copy(feedbackMessage = "Fechamento bloqueado por erro de integridade monetária.")
            return
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, feedbackMessage = null)
        when (val res = settlementRepo.closePeriod(period, buildJsonObject {}, closure.stamp, closure.version, reason)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = "Competência fechada com snapshot preservado.")
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = res.message)
        }
    }

    suspend fun exportCsv(dataset: String, period: YearMonth): ByteArray? {
        _uiState.value = _uiState.value.copy(isSubmitting = true, feedbackMessage = null)
        return when (val res = settlementRepo.exportCsv(dataset, period, period)) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    lastExportedCsvBytes = res.data,
                    feedbackMessage = "CSV gerado com SHA-256 verificado e proteção OWASP (${res.data.size} bytes).",
                )
                res.data
            }
            is CommandResult.Failure -> {
                _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = res.message)
                null
            }
        }
    }

    suspend fun setBiometricEnabled(enabled: Boolean) {
        preferences.setBiometricEnabled(enabled)
    }

    suspend fun setFlagSecureEnabled(enabled: Boolean) {
        preferences.setFlagSecureEnabled(enabled)
    }

    fun clearInMemoryState() {
        _uiState.value = SettlementReportsUiState()
    }

    companion object {
        /**
         * FIN-57: Percentual de renda exige denominador confirmado e positivo; nunca NaN, Infinito ou 0% enganoso.
         */
        fun formatIncomeCommitment(report: FinancialReportSummary?, hidden: Boolean): String {
            if (hidden) return "••%"
            val income = report?.confirmedIncomeCents
            if (report == null || income == null || income <= 0L) return "Não calculável"
            val pct = (report.consumptionCents * 10000L / income) / 100.0
            return String.format(Locale("pt", "BR"), "%.1f%%", pct)
        }
    }
}
