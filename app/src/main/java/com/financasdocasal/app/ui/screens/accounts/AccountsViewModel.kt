package com.financasdocasal.app.ui.screens.accounts

import androidx.lifecycle.ViewModel
import com.financasdocasal.app.data.repository.CardsRepository
import com.financasdocasal.app.data.repository.HouseholdRepository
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
import java.util.UUID

enum class AccountsTab(val label: String) {
    ACCOUNTS("Contas"),
    BILLS("Faturas"),
    INSTALLMENTS("Parcelamentos"),
}

data class AccountsUiState(
    val isLoading: Boolean = false,
    val isSubmitting: Boolean = false,
    val isOffline: Boolean = false,
    val errorMessage: String? = null,
    val formError: String? = null,
    val versionConflictMessage: String? = null,
    val feedbackMessage: String? = null,
    val activeTab: AccountsTab = AccountsTab.ACCOUNTS,
    val accounts: List<AccountDto> = emptyList(),
    val bills: List<CardBillDto> = emptyList(),
    val billItems: Map<String, List<CardBillItemDto>> = emptyMap(),
    val purchasePlans: List<CardPurchasePlanDto> = emptyList(),
    val pendingBillPreview: JsonObject? = null,
    val pendingBillPreviewSummary: String? = null,
    val currentIdempotencyKey: String = UUID.randomUUID().toString(),
)

class AccountsViewModel(
    private val householdRepo: HouseholdRepository,
    private val cardsRepo: CardsRepository,
    private val currentMemberIdProvider: () -> String? = { null },
) : ViewModel() {
    private val _uiState = MutableStateFlow(AccountsUiState())
    val uiState: StateFlow<AccountsUiState> = _uiState.asStateFlow()

    suspend fun load() {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null, isOffline = false)
        val accRes = householdRepo.listAccounts()
        val billsRes = cardsRepo.listCardBills()
        val plansRes = cardsRepo.listPurchasePlans()
        if (accRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isOffline = accRes.code == CommandErrorCode.OFFLINE,
                errorMessage = accRes.message,
            )
            return
        }
        val bills = (billsRes as? CommandResult.Ok)?.data ?: emptyList()
        var itemFailure: String? = null
        val itemsMap = buildMap {
            bills.forEach { bill ->
                when (val itemsRes = cardsRepo.listBillItems(bill.id)) {
                    is CommandResult.Ok -> put(bill.id, itemsRes.data)
                    is CommandResult.Failure -> {
                        if (itemFailure == null) itemFailure = itemsRes.message
                    }
                }
            }
        }
        val secondaryFailure = listOf(billsRes, plansRes)
            .filterIsInstance<CommandResult.Failure>()
            .firstOrNull()?.message ?: itemFailure

        _uiState.value = _uiState.value.copy(
            isLoading = false,
            formError = secondaryFailure ?: _uiState.value.formError,
            accounts = (accRes as CommandResult.Ok).data,
            bills = bills,
            billItems = itemsMap,
            purchasePlans = (plansRes as? CommandResult.Ok)?.data ?: _uiState.value.purchasePlans,
        )
    }

    fun selectTab(tab: AccountsTab) {
        _uiState.value = _uiState.value.copy(activeTab = tab, formError = null)
    }

    fun clearConflictAndErrors() {
        _uiState.value = _uiState.value.copy(formError = null, versionConflictMessage = null)
    }

    suspend fun createAccount(name: String, type: String, ownership: String, balanceRaw: String, reason: String): Boolean {
        val balance = if (balanceRaw.isBlank()) null else MoneyParser.parseBrlToCents(balanceRaw).getOrElse {
            _uiState.value = _uiState.value.copy(formError = it.message ?: "Saldo inválido.")
            return false
        }
        // Contas INDIVIDUAL exigem owner_id; apenas JOINT aceita ownerId = null
        val ownerId = if (ownership == "JOINT") {
            null
        } else {
            currentMemberIdProvider() ?: _uiState.value.accounts.firstOrNull { it.ownership == "INDIVIDUAL" }?.ownerId
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null, feedbackMessage = null)
        return when (val res = householdRepo.createManualAccount(
            name = name,
            type = type,
            ownership = ownership,
            ownerId = ownerId,
            balanceCents = balance,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = "Conta cadastrada.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                load()
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    suspend fun loadBillPaymentPreview(bill: CardBillDto, distributionMode: String) {
        val payload = buildJsonObject {
            put("cardBillId", bill.id)
            put("distributionMode", distributionMode)
            put("operation", "RECORD")
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        when (val preview = cardsRepo.previewCardBillPayment(payload)) {
            is CommandResult.Ok -> {
                val summary = preview.data["summary"]?.jsonPrimitive?.contentOrNull
                    ?: "Prévia validada para fatura ${bill.accountName} (modo $distributionMode)."
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    pendingBillPreview = preview.data,
                    pendingBillPreviewSummary = summary,
                )
            }
            is CommandResult.Failure -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    pendingBillPreview = null,
                    formError = preview.message,
                )
            }
        }
    }

    suspend fun previewAndPayBill(bill: CardBillDto, distributionMode: String, reason: String): Boolean {
        val payload = buildJsonObject {
            put("cardBillId", bill.id)
            put("distributionMode", distributionMode)
            put("operation", "RECORD")
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null, feedbackMessage = null)
        val preview = _uiState.value.pendingBillPreview ?: run {
            val previewRes = cardsRepo.previewCardBillPayment(payload)
            if (previewRes is CommandResult.Failure) {
                handleWriteFailure(previewRes)
                return false
            }
            (previewRes as CommandResult.Ok).data
        }
        return when (val res = cardsRepo.recordCardBillPayment(
            payload = payload,
            preview = preview,
            version = bill.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    pendingBillPreview = null,
                    pendingBillPreviewSummary = null,
                    feedbackMessage = "Quitação de fatura registrada.",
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

    fun clearInMemoryState() {
        _uiState.value = AccountsUiState()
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
