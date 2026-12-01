package com.financasdocasal.app.ui.screens.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.domain.model.CategoryExpenseItem
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.ui.components.*
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun HomeScreen(
    state: HomeUiState,
    periodLabel: String,
    privacyHidden: Boolean,
    onRetry: () -> Unit,
    onOpenReconciliation: () -> Unit,
    onOpenSettlement: () -> Unit,
    onOpenDebts: () -> Unit,
    onCategoryDrillDown: (CategoryExpenseItem) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        when {
            state.isLoading -> item { LoadingView() }
            state.errorMessage != null -> item {
                ErrorStateView(
                    message = state.errorMessage,
                    isOffline = state.isOffline,
                    onRetry = onRetry,
                )
            }
            else -> {
                val report = state.report
                val settlement = state.settlement

                item {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            BentoKpiCard(
                                title = "Gastos no mês",
                                cents = report?.let { Cents(it.consumptionCents) },
                                hidden = privacyHidden,
                                subtitle = "Competência $periodLabel",
                                accentColor = FinancasColors.TextPrimary,
                                modifier = Modifier.weight(1f),
                            )
                            BentoKpiCard(
                                title = "Acerto do casal",
                                cents = settlement?.let { Cents(kotlin.math.abs(it.netCreditACents)) },
                                hidden = privacyHidden,
                                subtitle = when {
                                    settlement == null -> null
                                    settlement.netCreditACents > 0L -> "${settlement.memberBName} → ${settlement.memberAName}"
                                    settlement.netCreditACents < 0L -> "${settlement.memberAName} → ${settlement.memberBName}"
                                    else -> "Quitado"
                                },
                                accentColor = FinancasColors.Accent,
                                modifier = Modifier.weight(1f),
                                onClick = onOpenSettlement,
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            BentoKpiCard(
                                title = "Sem pagamento",
                                cents = report?.let { Cents(it.unmatchedExpectedCents) },
                                hidden = privacyHidden,
                                subtitle = "A conciliar (não é economia)",
                                accentColor = FinancasColors.Warning,
                                modifier = Modifier.weight(1f),
                                onClick = onOpenReconciliation,
                            )
                            BentoKpiCard(
                                title = "Dívida externa",
                                cents = report?.let { Cents(it.externalDebtCents) },
                                hidden = privacyHidden,
                                subtitle = "Terceiros e empréstimos",
                                accentColor = FinancasColors.TextPrimary,
                                modifier = Modifier.weight(1f),
                                onClick = onOpenDebts,
                            )
                        }
                    }
                }

                if (state.notices.isNotEmpty()) {
                    item {
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Icon(Icons.Outlined.NotificationsActive, contentDescription = null, tint = FinancasColors.Warning)
                                    Text("Pendências prioritárias", style = MaterialTheme.typography.titleMedium)
                                }
                                state.notices.forEach { notice ->
                                    Card(
                                        shape = RoundedCornerShape(10.dp),
                                        colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
                                    ) {
                                        Text(
                                            text = notice.label,
                                            modifier = Modifier.padding(12.dp),
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = FinancasColors.TextPrimary,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // Máximo de 2 gráficos simultâneos (UX-04/18), cada um com tabela equivalente e drill-down
                if (report != null) {
                    item {
                        CategoryBreakdownChart(
                            periodLabel = periodLabel,
                            items = report.byCategory,
                            hidden = privacyHidden,
                            onCategoryClick = onCategoryDrillDown,
                        )
                    }
                    item {
                        PlannedVsPaidChart(
                            periodLabel = periodLabel,
                            expectedCents = report.expectedCents,
                            paidCents = report.paidCents,
                            unmatchedCents = report.unmatchedExpectedCents,
                            avoidableCents = report.avoidableCents,
                            hidden = privacyHidden,
                        )
                    }
                }
            }
        }
    }
}
