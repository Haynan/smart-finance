package com.financasdocasal.app.ui.screens.settlement

import androidx.lifecycle.ViewModel
import com.financasdocasal.app.data.preferences.PreferencesRepository
import com.financasdocasal.app.data.repository.HouseholdRepository
import com.financasdocasal.app.data.repository.SettlementReportsRepository
import com.financasdocasal.app.domain.model.*
import com.financasdocasal.app.domain.money.MoneyParser
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.buildJsonObject
import java.math.BigInteger
import java.time.YearMonth
import java.util.UUID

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
    val formError: String? = null,
    val versionConflictMessage: String? = null,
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
    val currentIdempotencyKey: String = UUID.randomUUID().toString(),
)

class SettlementReportsViewModel(
    private val settlementRepo: SettlementReportsRepository,
    private val householdRepo: HouseholdRepository,
    private val preferences: PreferencesRepository,
) : ViewModel() {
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

        val secondaryFailure = listOf(openRes, reimbRes, closeRes, repRes, incRes, catRes, audRes, opRes)
            .filterIsInstance<CommandResult.Failure>()
            .firstOrNull()

        _uiState.value = _uiState.value.copy(
            isLoading = false,
            formError = secondaryFailure?.message ?: _uiState.value.formError,
            settlement = (setRes as CommandResult.Ok).data,
            openingBalances = (openRes as? CommandResult.Ok)?.data ?: _uiState.value.openingBalances,
            reimbursements = (reimbRes as? CommandResult.Ok)?.data ?: _uiState.value.reimbursements,
            closure = (closeRes as? CommandResult.Ok)?.data ?: _uiState.value.closure,
            report = (repRes as? CommandResult.Ok)?.data ?: _uiState.value.report,
            incomes = (incRes as? CommandResult.Ok)?.data ?: _uiState.value.incomes,
            categories = (catRes as? CommandResult.Ok)?.data ?: _uiState.value.categories,
            auditEvents = (audRes as? CommandResult.Ok)?.data ?: _uiState.value.auditEvents,
            operationalStatus = (opRes as? CommandResult.Ok)?.data ?: _uiState.value.operationalStatus,
        )
    }

    fun selectTab(tab: SettlementTab) {
        _uiState.value = _uiState.value.copy(activeTab = tab, formError = null)
    }

    fun clearConflictAndErrors() {
        _uiState.value = _uiState.value.copy(formError = null, versionConflictMessage = null)
    }

    suspend fun closePeriod(period: YearMonth, reason: String): Boolean {
        val closure = _uiState.value.closure ?: return false
        if (closure.blockingIntegrityErrors.isNotEmpty()) {
            _uiState.value = _uiState.value.copy(formError = "Fechamento bloqueado por erro de integridade monetária.")
            return false
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null, feedbackMessage = null)
        return when (val res = settlementRepo.closePeriod(
            period = period,
            acceptances = buildJsonObject {},
            stamp = closure.stamp,
            version = closure.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = "Competência fechada com snapshot preservado.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    suspend fun updateIncome(
        income: IncomePeriodDto,
        period: YearMonth,
        amountRaw: String,
        confirmed: Boolean,
        reason: String,
    ): Boolean {
        val cents = MoneyParser.parseBrlToCents(amountRaw).getOrElse {
            _uiState.value = _uiState.value.copy(formError = it.message ?: "Valor de renda inválido.")
            return false
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        return when (val res = householdRepo.setIncomePeriod(
            memberId = income.memberId,
            period = period,
            cents = cents,
            confirmed = confirmed,
            version = income.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = "Renda do período atualizada.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                load(period)
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    suspend fun createCategory(name: String, kind: String, reason: String, period: YearMonth): Boolean {
        if (name.trim().length < 2) {
            _uiState.value = _uiState.value.copy(formError = "Informe um nome de categoria válido.")
            return false
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        return when (val res = householdRepo.createCategory(name, kind, reason, _uiState.value.currentIdempotencyKey)) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = "Categoria criada.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                load(period)
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    suspend fun toggleCategoryArchived(category: CategoryDto, reason: String, period: YearMonth): Boolean {
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        return when (val res = householdRepo.setCategoryArchived(
            categoryId = category.id,
            archived = !category.archived,
            version = category.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = if (category.archived) "Categoria reativada." else "Categoria arquivada.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                load(period)
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    suspend fun exportCsv(dataset: String, period: YearMonth): ByteArray? {
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, feedbackMessage = null)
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
                _uiState.value = _uiState.value.copy(isSubmitting = false, formError = res.message)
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

    private fun handleWriteFailure(failure: CommandResult.Failure) {
        if (failure.code == CommandErrorCode.VERSION_CONFLICT) {
            _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                versionConflictMessage = failure.message,
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
        } else {
            _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                formError = failure.message,
            )
        }
    }

    companion object {
        /**
         * FIN-57: Percentual de renda com aritmética exata BigInteger (sem overflow de Long),
         * exigindo denominador confirmado e positivo; nunca NaN, Infinito ou 0% enganoso.
         */
        fun formatIncomeCommitment(report: FinancialReportSummary?, hidden: Boolean): String {
            if (hidden) return "••%"
            val income = report?.confirmedIncomeCents
            if (report == null || income == null || income <= 0L) return "Não calculável"
            val tenths = BigInteger.valueOf(report.consumptionCents.coerceAtLeast(0L))
                .multiply(BigInteger.valueOf(1_000L))
                .divide(BigInteger.valueOf(income))
            val whole = tenths.divide(BigInteger.TEN)
            val frac = tenths.remainder(BigInteger.TEN)
            return "$whole,$frac%"
        }
    }
}
