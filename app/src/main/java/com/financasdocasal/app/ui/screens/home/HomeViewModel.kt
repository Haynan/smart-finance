package com.financasdocasal.app.ui.screens.home

import androidx.lifecycle.ViewModel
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
    val partialErrorMessage: String? = null,
    val report: FinancialReportSummary? = null,
    val settlement: MonthlySettlementSummary? = null,
    val notices: List<CalendarNoticeDto> = emptyList(),
)

class HomeViewModel(
    private val settlementRepo: SettlementReportsRepository,
    private val recurrencesRepo: RecurrencesRepository,
) : ViewModel() {
    private val _uiState = MutableStateFlow(HomeUiState())
    val uiState: StateFlow<HomeUiState> = _uiState.asStateFlow()

    suspend fun load(period: YearMonth) {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null, partialErrorMessage = null, isOffline = false)
        val reportRes = settlementRepo.readFinancialReport(period)
        val settlementRes = settlementRepo.readMonthlySettlement(period)
        val noticesRes = recurrencesRepo.listNotices()

        if (reportRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isOffline = reportRes.code == CommandErrorCode.OFFLINE,
                errorMessage = reportRes.message,
            )
            return
        }

        val secondaryFailure = listOf(settlementRes, noticesRes)
            .filterIsInstance<CommandResult.Failure>()
            .firstOrNull()

        _uiState.value = HomeUiState(
            isLoading = false,
            partialErrorMessage = secondaryFailure?.message,
            report = (reportRes as CommandResult.Ok).data,
            settlement = (settlementRes as? CommandResult.Ok)?.data,
            notices = (noticesRes as? CommandResult.Ok)?.data ?: emptyList(),
        )
    }

    fun clearInMemoryState() {
        _uiState.value = HomeUiState()
    }
}
