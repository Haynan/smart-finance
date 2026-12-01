package com.financasdocasal.app.ui.screens.settlement

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.ui.components.*
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun SettlementAndReportsScreen(
    state: SettlementReportsUiState,
    periodLabel: String,
    privacyHidden: Boolean,
    onSelectTab: (SettlementTab) -> Unit,
    onExportCsv: (String) -> Unit,
    onClosePeriod: (String, () -> Unit) -> Unit = { _, _ -> },
    onRefresh: () -> Unit,
) {
    var showCloseSheet by remember { mutableStateOf(false) }
    var closeReason by remember { mutableStateOf("") }
    var selectedDataset by remember { mutableStateOf("transactions") }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SettlementTab.entries.forEach { tab ->
                FilterChip(
                    selected = tab == state.activeTab,
                    onClick = { onSelectTab(tab) },
                    label = { Text(tab.label) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = FinancasColors.SelectionContainer,
                        selectedLabelColor = FinancasColors.Accent,
                        containerColor = FinancasColors.Surface2,
                        labelColor = FinancasColors.TextSecondary,
                    ),
                )
            }
        }

        if (!state.feedbackMessage.isNullOrBlank()) {
            Text(
                text = state.feedbackMessage,
                color = FinancasColors.Accent,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
        if (!state.formError.isNullOrBlank()) {
            Text(
                text = state.formError,
                color = FinancasColors.Danger,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }

        when {
            state.isLoading -> LoadingView()
            state.errorMessage != null -> Box(Modifier.padding(16.dp)) {
                ErrorStateView(state.errorMessage, state.isOffline, onRefresh)
            }

            state.activeTab == SettlementTab.SETTLEMENT -> {
                val s = state.settlement
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (s != null) {
                        item {
                            BentoKpiCard(
                                title = "Saldo líquido do acerto (soma zero)",
                                cents = Cents(kotlin.math.abs(s.netCreditACents)),
                                hidden = privacyHidden,
                                subtitle = when {
                                    s.netCreditACents > 0L -> "${s.memberBName} deve reembolsar ${s.memberAName}"
                                    s.netCreditACents < 0L -> "${s.memberAName} deve reembolsar ${s.memberBName}"
                                    else -> "Sem adiantamentos pendentes"
                                },
                                accentColor = FinancasColors.Accent,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                BentoKpiCard("Provisório", Cents(s.provisionalCreditACents), privacyHidden, modifier = Modifier.weight(1f))
                                BentoKpiCard("Previsão aberta", Cents(s.forecastedPendingCents), privacyHidden, modifier = Modifier.weight(1f))
                            }
                        }
                        item { Text("Memória de cálculo até a origem", style = MaterialTheme.typography.titleMedium) }
                        items(s.lines, key = { it.id }) { line ->
                            Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(line.description, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                        MoneyText(Cents(line.totalCents), hidden = privacyHidden, style = MaterialTheme.typography.labelLarge)
                                    }
                                    Text("${line.postingDate} · ${line.payerLabel}", style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                    }
                }
            }

            state.activeTab == SettlementTab.CLOSURE -> {
                val c = state.closure
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (c != null) {
                        item {
                            Card(
                                shape = RoundedCornerShape(14.dp),
                                colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                                border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                            ) {
                                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("Fechamento $periodLabel", style = MaterialTheme.typography.titleLarge)
                                        StatusChip(if (c.closed) "Fechado" else "Aberto", if (c.closed) StatusTone.SUCCESS else StatusTone.WARNING)
                                    }
                                    Text("• Sem classificação: ${c.unclassifiedCount}", style = MaterialTheme.typography.bodyMedium)
                                    Text("• Diferenças sem explicação: ${c.unexplainedDiffCount}", style = MaterialTheme.typography.bodyMedium)
                                    Text("• Origens financiadas pendentes: ${c.unlinkedFundingCount}", style = MaterialTheme.typography.bodyMedium)
                                    Text("• Renda confirmada: ${if (c.incomeConfirmed) "Sim" else "Pendente"}", style = MaterialTheme.typography.bodyMedium)
                                    Button(
                                        onClick = { showCloseSheet = true },
                                        enabled = !c.closed && c.blockingIntegrityErrors.isEmpty(),
                                        colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                    ) {
                                        Text("Revisar e fechar competência")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            state.activeTab == SettlementTab.REPORTS -> {
                val r = state.report
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (r != null) {
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                BentoKpiCard("Previsto (competência)", Cents(r.expectedCents), privacyHidden, modifier = Modifier.weight(1f))
                                BentoKpiCard("Pago conciliado (caixa)", Cents(r.paidCents), privacyHidden, modifier = Modifier.weight(1f))
                            }
                        }
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                BentoKpiCard("Encargos evitáveis", Cents(r.avoidableCents), privacyHidden, subtitle = "Bruto (sem abater desconto)", accentColor = FinancasColors.Danger, modifier = Modifier.weight(1f))
                                BentoKpiCard("Descontos", Cents(r.discountCents), privacyHidden, accentColor = FinancasColors.Success, modifier = Modifier.weight(1f))
                            }
                        }
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                BentoKpiCard("Sem pagamento", Cents(r.unmatchedExpectedCents), privacyHidden, subtitle = "Não é economia", accentColor = FinancasColors.Warning, modifier = Modifier.weight(1f))
                                Card(
                                    modifier = Modifier.weight(1f),
                                    shape = RoundedCornerShape(14.dp),
                                    colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                                    border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                                ) {
                                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text("% da renda", style = MaterialTheme.typography.labelMedium)
                                        Text(
                                            SettlementReportsViewModel.formatIncomeCommitment(r, privacyHidden),
                                            style = MaterialTheme.typography.titleLarge,
                                            color = FinancasColors.Accent,
                                        )
                                    }
                                }
                            }
                        }
                        item {
                            CategoryBreakdownChart(
                                periodLabel = periodLabel,
                                items = r.byCategory,
                                hidden = privacyHidden,
                                onCategoryClick = {},
                            )
                        }
                    }
                }
            }

            state.activeTab == SettlementTab.EXPORT -> {
                val datasets = listOf(
                    "transactions" to "Lançamentos",
                    "obligations" to "Obrigações",
                    "shares" to "Rateios",
                    "debts" to "Dívidas",
                    "reconciliations" to "Conciliações",
                )
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item {
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                        ) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                Text("Exportação CSV reproduzível (US-10-05)", style = MaterialTheme.typography.titleMedium)
                                Text("UTF-8 BOM, ponto e vírgula, verificação SHA-256 e proteção contra CSV Injection (OWASP).", style = MaterialTheme.typography.bodyMedium)
                                Row(
                                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    datasets.forEach { (key, label) ->
                                        FilterChip(
                                            selected = selectedDataset == key,
                                            onClick = { selectedDataset = key },
                                            label = { Text(label) },
                                        )
                                    }
                                }
                                Button(
                                    onClick = { onExportCsv(selectedDataset) },
                                    enabled = !state.isSubmitting,
                                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                ) {
                                    Text(if (state.isSubmitting) "Exportando..." else "Gerar e salvar CSV")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showCloseSheet) {
        ConfirmFinancialSheet(
            title = "Fechar competência $periodLabel",
            summary = "Congela snapshot dos totais e preserva as exceções listadas na auditoria. Compromissos em aberto permanecem abertos.",
            reason = closeReason,
            onReasonChange = { closeReason = it },
            isSubmitting = state.isSubmitting,
            errorMessage = state.formError,
            versionConflictMessage = state.versionConflictMessage,
            onReloadPreservingDraft = onRefresh,
            onConfirm = {
                onClosePeriod(closeReason) {
                    showCloseSheet = false
                    closeReason = ""
                }
            },
            onDismiss = { showCloseSheet = false },
        )
    }
}
