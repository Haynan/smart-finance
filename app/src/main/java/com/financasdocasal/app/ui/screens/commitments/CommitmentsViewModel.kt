package com.financasdocasal.app.ui.screens.commitments

import androidx.lifecycle.ViewModel
import com.financasdocasal.app.data.repository.DebtsRepository
import com.financasdocasal.app.data.repository.ReconciliationRepository
import com.financasdocasal.app.data.repository.RecurrencesRepository
import com.financasdocasal.app.domain.importexport.EvidenceValidator
import com.financasdocasal.app.domain.model.*
import com.financasdocasal.app.domain.money.MoneyParser
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

enum class CommitmentsTab(val label: String) {
    SCHEDULE("Vencimentos"),
    RECURRENCES("Recorrências"),
    RECONCILIATION("Conciliação"),
    BUDGET("Orçamento"),
    DEBTS("Terceiros"),
}

data class CommitmentsUiState(
    val isLoading: Boolean = false,
    val isSubmitting: Boolean = false,
    val isOffline: Boolean = false,
    val errorMessage: String? = null,
    val formError: String? = null,
    val versionConflictMessage: String? = null,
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
    val reconciliationPreview: JsonObject? = null,
    val reconciliationPreviewSummary: String? = null,
    val thirdParties: List<ThirdPartyDto> = emptyList(),
    val cashLoans: List<CashLoanDto> = emptyList(),
    val thirdPartyCards: List<ThirdPartyCardDto> = emptyList(),
    val fundingPending: List<FundingPendingDto> = emptyList(),
    val currentIdempotencyKey: String = UUID.randomUUID().toString(),
)

class CommitmentsViewModel(
    private val recurrencesRepo: RecurrencesRepository,
    private val reconciliationRepo: ReconciliationRepository,
    private val debtsRepo: DebtsRepository,
) : ViewModel() {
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
        val candRes = firstTarget?.let { reconciliationRepo.readCandidates(it) }
        val evRes = firstTarget?.let { reconciliationRepo.listEvidence("OBLIGATION", it) }

        val secondaryFailure = listOfNotNull(
            recRes, noticesRes, planRes, targetsRes, tpRes, loansRes, cardsRes, fundingRes, candRes, evRes,
        ).filterIsInstance<CommandResult.Failure>().firstOrNull()

        _uiState.value = _uiState.value.copy(
            isLoading = false,
            formError = secondaryFailure?.message ?: _uiState.value.formError,
            occurrences = (occRes as CommandResult.Ok).data,
            recurrences = (recRes as? CommandResult.Ok)?.data ?: _uiState.value.recurrences,
            notices = (noticesRes as? CommandResult.Ok)?.data ?: _uiState.value.notices,
            monthlyPlan = (planRes as? CommandResult.Ok)?.data ?: _uiState.value.monthlyPlan,
            reconciliationTargets = targets,
            selectedObligationId = firstTarget,
            paymentCandidates = (candRes as? CommandResult.Ok)?.data?.take(5) ?: emptyList(),
            evidenceItems = (evRes as? CommandResult.Ok)?.data ?: emptyList(),
            thirdParties = (tpRes as? CommandResult.Ok)?.data ?: _uiState.value.thirdParties,
            cashLoans = (loansRes as? CommandResult.Ok)?.data ?: _uiState.value.cashLoans,
            thirdPartyCards = (cardsRes as? CommandResult.Ok)?.data ?: _uiState.value.thirdPartyCards,
            fundingPending = (fundingRes as? CommandResult.Ok)?.data ?: _uiState.value.fundingPending,
        )
    }

    fun selectTab(tab: CommitmentsTab) {
        _uiState.value = _uiState.value.copy(activeTab = tab, formError = null)
    }

    fun toggleCalendarView() {
        _uiState.value = _uiState.value.copy(calendarViewMode = !_uiState.value.calendarViewMode)
    }

    fun clearConflictAndPreview() {
        _uiState.value = _uiState.value.copy(
            formError = null,
            versionConflictMessage = null,
            reconciliationPreview = null,
            reconciliationPreviewSummary = null,
        )
    }

    suspend fun loadCandidates(obligationId: String) {
        val candRes = reconciliationRepo.readCandidates(obligationId)
        val evRes = reconciliationRepo.listEvidence("OBLIGATION", obligationId)
        val failure = listOf(candRes, evRes).filterIsInstance<CommandResult.Failure>().firstOrNull()
        _uiState.value = _uiState.value.copy(
            selectedObligationId = obligationId,
            formError = failure?.message,
            paymentCandidates = (candRes as? CommandResult.Ok)?.data?.take(5) ?: emptyList(),
            evidenceItems = (evRes as? CommandResult.Ok)?.data ?: emptyList(),
        )
    }

    suspend fun loadReconciliationPreview(target: ReconciliationTargetDto, candidate: PaymentCandidateDto) {
        val payload = buildJsonObject {
            put("obligationId", target.obligationId)
            put("transactionId", candidate.transactionId)
            put("amountCents", candidate.cents.toString())
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        when (val res = reconciliationRepo.previewReconciliation(payload)) {
            is CommandResult.Ok -> {
                val summary = res.data["summary"]?.jsonPrimitive?.contentOrNull
                    ?: "Conciliar '${candidate.description}' com '${target.description}'."
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    reconciliationPreview = res.data,
                    reconciliationPreviewSummary = summary,
                )
            }
            is CommandResult.Failure -> handleWriteFailure(res)
        }
    }

    suspend fun confirmReconciliation(
        target: ReconciliationTargetDto,
        candidate: PaymentCandidateDto,
        reason: String,
    ): Boolean {
        val payload = buildJsonObject {
            put("obligationId", target.obligationId)
            put("transactionId", candidate.transactionId)
            put("amountCents", candidate.cents.toString())
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        val preview = _uiState.value.reconciliationPreview ?: run {
            val previewRes = reconciliationRepo.previewReconciliation(payload)
            if (previewRes is CommandResult.Failure) {
                handleWriteFailure(previewRes)
                return false
            }
            (previewRes as CommandResult.Ok).data
        }
        return when (val res = reconciliationRepo.recordReconciliation(
            payload = payload,
            preview = preview,
            version = target.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    reconciliationPreview = null,
                    reconciliationPreviewSummary = null,
                    feedbackMessage = "Conciliação bancária registrada com sucesso.",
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

    suspend fun recordDifference(
        target: ReconciliationTargetDto,
        differenceKind: String,
        amountRaw: String,
        reason: String,
    ): Boolean {
        val cents = MoneyParser.parseBrlToCents(amountRaw).getOrElse {
            _uiState.value = _uiState.value.copy(formError = it.message ?: "Valor da diferença inválido.")
            return false
        }
        val payload = buildJsonObject {
            put("obligationId", target.obligationId)
            put("kind", differenceKind)
            put("cents", cents.toDtoString())
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        val previewRes = reconciliationRepo.previewReconciliation(payload)
        if (previewRes is CommandResult.Failure) {
            handleWriteFailure(previewRes)
            return false
        }
        return when (val res = reconciliationRepo.recordDifference(
            payload = payload,
            preview = (previewRes as CommandResult.Ok).data,
            version = target.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = "Diferença registrada ($differenceKind).",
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
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null)
        when (val res = reconciliationRepo.uploadEvidence(
            targetKind = targetKind,
            targetId = targetId,
            evidence = validated,
            bytes = bytes,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                feedbackMessage = "Comprovante validado (SHA-256 ${validated.sha256Hex.take(10)}…) e confirmado.",
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                feedbackMessage = res.message,
            )
        }
    }

    fun clearInMemoryState() {
        _uiState.value = CommitmentsUiState()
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
}
