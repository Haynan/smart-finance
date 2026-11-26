package com.financasdocasal.app.ui.screens.accounts

import com.financasdocasal.app.data.repository.CardsRepository
import com.financasdocasal.app.data.repository.HouseholdRepository
import com.financasdocasal.app.domain.model.*
import com.financasdocasal.app.domain.money.MoneyParser
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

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
    val feedbackMessage: String? = null,
    val activeTab: AccountsTab = AccountsTab.ACCOUNTS,
    val accounts: List<AccountDto> = emptyList(),
    val bills: List<CardBillDto> = emptyList(),
    val billItems: Map<String, List<CardBillItemDto>> = emptyMap(),
    val purchasePlans: List<CardPurchasePlanDto> = emptyList(),
)

class AccountsViewModel(
    private val householdRepo: HouseholdRepository,
    private val cardsRepo: CardsRepository,
) {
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
        val itemsMap = buildMap {
            bills.forEach { bill ->
                val items = (cardsRepo.listBillItems(bill.id) as? CommandResult.Ok)?.data ?: emptyList()
                put(bill.id, items)
            }
        }
        _uiState.value = _uiState.value.copy(
            isLoading = false,
            accounts = (accRes as CommandResult.Ok).data,
            bills = bills,
            billItems = itemsMap,
            purchasePlans = (plansRes as? CommandResult.Ok)?.data ?: emptyList(),
        )
    }

    fun selectTab(tab: AccountsTab) {
        _uiState.value = _uiState.value.copy(activeTab = tab)
    }

    suspend fun createAccount(name: String, type: String, ownership: String, balanceRaw: String, reason: String) {
        val balance = if (balanceRaw.isBlank()) null else MoneyParser.parseBrlToCents(balanceRaw).getOrElse {
            _uiState.value = _uiState.value.copy(feedbackMessage = it.message)
            return
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, feedbackMessage = null)
        when (val res = householdRepo.createManualAccount(name, type, ownership, null, balance, reason)) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = "Conta cadastrada.")
                load()
            }
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = res.message)
        }
    }

    suspend fun previewAndPayBill(bill: CardBillDto, distributionMode: String, reason: String) {
        val payload = buildJsonObject {
            put("cardBillId", bill.id)
            put("distributionMode", distributionMode)
            put("operation", "RECORD")
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, feedbackMessage = null)
        val preview = cardsRepo.previewCardBillPayment(payload)
        if (preview is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = preview.message)
            return
        }
        when (val res = cardsRepo.recordCardBillPayment(payload, (preview as CommandResult.Ok).data, bill.version, reason)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = "Quitação de fatura registrada.")
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = res.message)
        }
    }

    fun clearInMemoryState() {
        _uiState.value = AccountsUiState()
    }
}
