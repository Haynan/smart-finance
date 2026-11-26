package com.financasdocasal.app.ui.screens.commitments

import com.financasdocasal.app.data.repository.DebtsRepository
import com.financasdocasal.app.data.repository.ReconciliationRepository
import com.financasdocasal.app.data.repository.RecurrencesRepository
import com.financasdocasal.app.domain.importexport.EvidenceValidator
import com.financasdocasal.app.domain.model.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.YearMonth

enum class CommitmentsTab(val label: String) {
    SCHEDULE("Vencimentos"),
    RECURRENCES("Recorrências"),
    RECONCILIATION("Conciliação"),
    BUDGET("Orçamento"),
    DEBTS("Terceiros"),
}

data class CommitmentsUiState(
    val isLoading: Boolean = false,
    val isOffline: Boolean = false,
    val errorMessage: String? = null,
    val feedbackMessage: String? = null,
    val activeTab: CommitmentsTab = CommitmentsTab.SCHEDULE,
    val calendarViewMode: Boolean = false, // Default mobile: Lista (US-07-03)
    val occurrences: List<CalendarOccurrenceDto> = emptyList(),
    val recurrences: List<RecurrenceDto> = emptyList(),
    val notices: List<CalendarNoticeDto> = emptyList(),
    val monthlyPlan: MonthlyPlanSummary? = null,
    val reconciliationTargets: List<ReconciliationTargetDto> = emptyList(),
    val selectedObligationId: String? = null,
    val paymentCandidates: List<PaymentCandidateDto> = emptyList(),
    val evidenceItems: List<EvidenceItemDto> = emptyList(),
    val thirdParties: List<ThirdPartyDto> = emptyList(),
    val cashLoans: List<CashLoanDto> = emptyList(),
    val thirdPartyCards: List<ThirdPartyCardDto> = emptyList(),
    val fundingPending: List<FundingPendingDto> = emptyList(),
)

class CommitmentsViewModel(
    private val recurrencesRepo: RecurrencesRepository,
    private val reconciliationRepo: ReconciliationRepository,
    private val debtsRepo: DebtsRepository,
) {
    private val _uiState = MutableStateFlow(CommitmentsUiState())
    val uiState: StateFlow<CommitmentsUiState> = _uiState.asStateFlow()

    suspend fun load(period: YearMonth) {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null, isOffline = false)
        val occRes = recurrencesRepo.listCalendarOccurrences(period)
        if (occRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isOffline = occRes.code == CommandErrorCode.OFFLINE,
                errorMessage = occRes.message,
            )
            return
        }
        val recRes = recurrencesRepo.listRecurrences()
        val noticesRes = recurrencesRepo.listNotices()
        val planRes = recurrencesRepo.readMonthlyPlan(period)
        val targetsRes = reconciliationRepo.listTargets(period)
        val tpRes = debtsRepo.listThirdParties()
        val loansRes = debtsRepo.listCashLoans()
        val cardsRes = debtsRepo.listThirdPartyCards()
        val fundingRes = debtsRepo.listFundingPending(period)

        val targets = (targetsRes as? CommandResult.Ok)?.data ?: emptyList()
        val firstTarget = targets.firstOrNull()?.obligationId
        val candidates = if (firstTarget != null) {
            (reconciliationRepo.readCandidates(firstTarget) as? CommandResult.Ok)?.data?.take(5) ?: emptyList()
        } else {
            emptyList()
        }
        val evidence = if (firstTarget != null) {
            (reconciliationRepo.listEvidence("OBLIGATION", firstTarget) as? CommandResult.Ok)?.data ?: emptyList()
        } else {
            emptyList()
        }

        _uiState.value = _uiState.value.copy(
            isLoading = false,
            occurrences = (occRes as CommandResult.Ok).data,
            recurrences = (recRes as? CommandResult.Ok)?.data ?: emptyList(),
            notices = (noticesRes as? CommandResult.Ok)?.data ?: emptyList(),
            monthlyPlan = (planRes as? CommandResult.Ok)?.data,
            reconciliationTargets = targets,
            selectedObligationId = firstTarget,
            paymentCandidates = candidates,
            evidenceItems = evidence,
            thirdParties = (tpRes as? CommandResult.Ok)?.data ?: emptyList(),
            cashLoans = (loansRes as? CommandResult.Ok)?.data ?: emptyList(),
            thirdPartyCards = (cardsRes as? CommandResult.Ok)?.data ?: emptyList(),
            fundingPending = (fundingRes as? CommandResult.Ok)?.data ?: emptyList(),
        )
    }

    fun selectTab(tab: CommitmentsTab) {
        _uiState.value = _uiState.value.copy(activeTab = tab)
    }

    fun toggleCalendarView() {
        _uiState.value = _uiState.value.copy(calendarViewMode = !_uiState.value.calendarViewMode)
    }

    suspend fun loadCandidates(obligationId: String) {
        val candRes = reconciliationRepo.readCandidates(obligationId)
        val evRes = reconciliationRepo.listEvidence("OBLIGATION", obligationId)
        _uiState.value = _uiState.value.copy(
            selectedObligationId = obligationId,
            paymentCandidates = (candRes as? CommandResult.Ok)?.data?.take(5) ?: emptyList(),
            evidenceItems = (evRes as? CommandResult.Ok)?.data ?: emptyList(),
        )
    }

    suspend fun validateAndUploadEvidence(
        targetKind: String,
        targetId: String,
        fileName: String,
        bytes: ByteArray,
    ) {
        val validated = EvidenceValidator.validate(fileName, bytes).getOrElse {
            _uiState.value = _uiState.value.copy(feedbackMessage = it.message ?: "Comprovante inválido.")
            return
        }
        when (val res = reconciliationRepo.prepareEvidenceUpload(targetKind, targetId, validated)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                feedbackMessage = "Comprovante validado (SHA-256 ${validated.sha256Hex.take(10)}…) e enviado.",
            )
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(feedbackMessage = res.message)
        }
    }

    fun clearInMemoryState() {
        _uiState.value = CommitmentsUiState()
    }
}
