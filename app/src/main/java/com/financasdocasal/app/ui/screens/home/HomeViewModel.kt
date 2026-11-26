package com.financasdocasal.app.ui.screens.home

import com.financasdocasal.app.data.repository.RecurrencesRepository
import com.financasdocasal.app.data.repository.SettlementReportsRepository
import com.financasdocasal.app.domain.model.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.YearMonth

data class HomeUiState(
    val isLoading: Boolean = false,
    val isOffline: Boolean = false,
    val errorMessage: String? = null,
    val report: FinancialReportSummary? = null,
    val settlement: MonthlySettlementSummary? = null,
    val notices: List<CalendarNoticeDto> = emptyList(),
)

class HomeViewModel(
    private val settlementRepo: SettlementReportsRepository,
    private val recurrencesRepo: RecurrencesRepository,
) {
    private val _uiState = MutableStateFlow(HomeUiState())
    val uiState: StateFlow<HomeUiState> = _uiState.asStateFlow()

    suspend fun load(period: YearMonth) {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null, isOffline = false)
        val reportRes = settlementRepo.readFinancialReport(period)
        val settlementRes = settlementRepo.readMonthlySettlement(period)
        val noticesRes = recurrencesRepo.listNotices()

        val firstFailure = listOf(reportRes, settlementRes, noticesRes)
            .filterIsInstance<CommandResult.Failure>()
            .firstOrNull()

        if (firstFailure != null && reportRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isOffline = firstFailure.code == CommandErrorCode.OFFLINE,
                errorMessage = firstFailure.message,
            )
            return
        }

        _uiState.value = HomeUiState(
            isLoading = false,
            report = (reportRes as? CommandResult.Ok)?.data,
            settlement = (settlementRes as? CommandResult.Ok)?.data,
            notices = (noticesRes as? CommandResult.Ok)?.data ?: emptyList(),
        )
    }

    fun clearInMemoryState() {
        _uiState.value = HomeUiState()
    }
}
