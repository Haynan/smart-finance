package com.financasdocasal.app.ui.screens.commitments

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.domain.model.PaymentCandidateDto
import com.financasdocasal.app.domain.model.ReconciliationTargetDto
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.domain.money.MoneyParser
import com.financasdocasal.app.ui.components.*
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun CommitmentsScreen(
    state: CommitmentsUiState,
    privacyHidden: Boolean,
    onSelectTab: (CommitmentsTab) -> Unit,
    onToggleCalendarView: () -> Unit,
    onLoadCandidates: (String) -> Unit,
    onPickEvidenceFile: (String) -> Unit,
    onPreviewReconciliation: (ReconciliationTargetDto, PaymentCandidateDto) -> Unit = { _, _ -> },
    onConfirmReconciliation: (ReconciliationTargetDto, PaymentCandidateDto, String, () -> Unit) -> Unit = { _, _, _, _ -> },
    onRefresh: () -> Unit,
) {
    var pendingRecPair by remember { mutableStateOf<Pair<ReconciliationTargetDto, PaymentCandidateDto>?>(null) }
    var recReason by remember { mutableStateOf("") }
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            CommitmentsTab.entries.forEach { tab ->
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
                color = FinancasColors.Warning,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }

        when {
            state.isLoading -> LoadingView()
            state.errorMessage != null -> Box(Modifier.padding(16.dp)) {
                ErrorStateView(state.errorMessage, state.isOffline, onRefresh)
            }

            state.activeTab == CommitmentsTab.SCHEDULE -> {
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("Calendário de vencimentos", style = MaterialTheme.typography.titleLarge)
                            OutlinedButton(onClick = onToggleCalendarView) {
                                Text(if (state.calendarViewMode) "Ver Lista" else "Ver Grade")
                            }
                        }
                    }
                    items(state.occurrences, key = { it.id }) { occ ->
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
                            border = BorderStroke(1.dp, if (occ.overdue) FinancasColors.Warning else FinancasColors.BorderSubtle),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(occ.description, style = MaterialTheme.typography.titleSmall)
                                    Text("Venc. ${occ.dueDate} · ${occ.kind}", style = MaterialTheme.typography.labelMedium)
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        StatusChip(
                                            label = when {
                                                occ.paymentStatus == "SETTLED" -> "Quitada"
                                                occ.overdue -> "Sem pagamento localizado"
                                                else -> "Aberta"
                                            },
                                            tone = when {
                                                occ.paymentStatus == "SETTLED" -> StatusTone.SUCCESS
                                                occ.overdue -> StatusTone.WARNING
                                                else -> StatusTone.PRIMARY
                                            },
                                        )
                                    }
                                }
                                MoneyText(MoneyParser.parseDtoCents(occ.expectedCents), hidden = privacyHidden)
                            }
                        }
                    }
                }
            }

            state.activeTab == CommitmentsTab.RECURRENCES -> {
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(state.recurrences, key = { it.id }) { rec ->
                        Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(rec.description, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                    StatusChip(rec.kind, StatusTone.PRIMARY)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Regular / Estimado:", style = MaterialTheme.typography.bodyMedium)
                                    MoneyText(MoneyParser.parseDtoCents(rec.regularCents ?: rec.estimatedCents), hidden = privacyHidden)
                                }
                                rec.adjustmentIndex?.let {
                                    Text("Índice informativo: $it (revisão mês ${rec.reviewMonth ?: "-"})", style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                    }
                }
            }

            state.activeTab == CommitmentsTab.RECONCILIATION -> {
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item { Text("Conciliação e diferenças (§12.1)", style = MaterialTheme.typography.titleLarge) }
                    items(state.reconciliationTargets, key = { it.obligationId }) { target ->
                        val selected = target.obligationId == state.selectedObligationId
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(
                                containerColor = if (selected) FinancasColors.SelectionContainer else FinancasColors.Surface2,
                            ),
                            border = BorderStroke(1.dp, if (selected) FinancasColors.Primary else FinancasColors.BorderSubtle),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onLoadCandidates(target.obligationId) },
                        ) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(target.description, style = MaterialTheme.typography.titleSmall)
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Original E0 / Regular E:", style = MaterialTheme.typography.labelMedium)
                                    MoneyText(Cents(target.regularExpectedCents), hidden = privacyHidden, style = MaterialTheme.typography.labelLarge)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Pago P / Restante R:", style = MaterialTheme.typography.labelMedium)
                                    MoneyText(Cents(target.remainingCents), hidden = privacyHidden, style = MaterialTheme.typography.labelLarge)
                                }
                                OutlinedButton(onClick = { onPickEvidenceFile(target.obligationId) }) {
                                    Icon(Icons.Outlined.AttachFile, contentDescription = null)
                                    Spacer(Modifier.width(6.dp))
                                    Text("Anexar comprovante (PDF/JPG/PNG ≤ 5 MiB)")
                                }
                            }
                        }
                    }
                    if (state.paymentCandidates.isNotEmpty()) {
                        item { Text("Candidatos sugeridos (máx. 5 · confirmação humana)", style = MaterialTheme.typography.titleMedium) }
                        items(state.paymentCandidates.take(5), key = { it.transactionId }) { cand ->
                            Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1)) {
                                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(cand.description, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                        StatusChip(cand.label, if (cand.score >= 80) StatusTone.SUCCESS else StatusTone.WARNING)
                                    }
                                    Text("${cand.accountName} · ${cand.civilDate} · Pontuação ${cand.score}/100", style = MaterialTheme.typography.labelMedium)
                                    Text(cand.reasons.joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = FinancasColors.Accent)
                                    val selectedTarget = state.reconciliationTargets.firstOrNull { it.obligationId == state.selectedObligationId }
                                        ?: state.reconciliationTargets.firstOrNull()
                                    Button(
                                        onClick = {
                                            selectedTarget?.let { target ->
                                                onPreviewReconciliation(target, cand)
                                                pendingRecPair = target to cand
                                            }
                                        },
                                        enabled = cand.eligible && cand.status == "POSTED" && selectedTarget != null,
                                        colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                    ) {
                                        Text(if (cand.eligible && cand.status == "POSTED") "Prévia de conciliação" else "Agendamento (bloqueado)")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            state.activeTab == CommitmentsTab.BUDGET -> {
                val plan = state.monthlyPlan
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (plan == null) {
                        item { EmptyStateView("Orçamento indisponível", "Cadastre limites por categoria e receitas previstas.") }
                    } else {
                        item {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                BentoKpiCard("Consumo previsto", Cents(plan.totalConsumptionCents), privacyHidden, modifier = Modifier.weight(1f))
                                BentoKpiCard("Principal financiado", Cents(plan.totalFinancingCents), privacyHidden, subtitle = "Separado do consumo", modifier = Modifier.weight(1f))
                            }
                        }
                        items(plan.categories, key = { it.categoryId }) { cat ->
                            Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                                Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(cat.categoryName, style = MaterialTheme.typography.titleSmall)
                                    Column(horizontalAlignment = Alignment.End) {
                                        MoneyText(Cents(cat.spentCents), hidden = privacyHidden, style = MaterialTheme.typography.labelLarge)
                                        Text(
                                            text = "Limite: ${if (privacyHidden) "R$ •••••" else cat.limitCents?.let { com.financasdocasal.app.domain.money.MoneyFormatter.formatBrl(Cents(it)) } ?: "Sem teto"}",
                                            style = MaterialTheme.typography.labelMedium,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            state.activeTab == CommitmentsTab.DEBTS -> {
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item { Text("Cartões de Terceiros (dois calendários)", style = MaterialTheme.typography.titleLarge) }
                    items(state.thirdPartyCards, key = { it.id }) { card ->
                        Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(card.description, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                    StatusChip(card.creditorName, StatusTone.PRIMARY)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Saldo externo aberto:", style = MaterialTheme.typography.bodyMedium)
                                    MoneyText(card.openCents?.let { Cents(it) }, hidden = privacyHidden)
                                }
                                Text(
                                    "Aquisição até ${card.acquisitionLastDueDate ?: "-"} · Reembolso até ${card.repaymentLastDueDate ?: "-"}",
                                    style = MaterialTheme.typography.labelMedium,
                                )
                            }
                        }
                    }

                    item { Text("Empréstimos em Dinheiro & Origem Financiada (E06)", style = MaterialTheme.typography.titleLarge) }
                    items(state.cashLoans, key = { it.id }) { loan ->
                        Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                            Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                Column(Modifier.weight(1f)) {
                                    Text(loan.description, style = MaterialTheme.typography.titleSmall)
                                    Text("${loan.creditorName} · Próx. venc. ${loan.nextDueDate ?: "-"}", style = MaterialTheme.typography.labelMedium)
                                }
                                MoneyText(loan.openCents?.let { Cents(it) }, hidden = privacyHidden)
                            }
                        }
                    }
                    items(state.fundingPending, key = { it.obligationId }) { fp ->
                        Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.SelectionContainer)) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("Origem financiada vinculada (sem acerto duplo)", style = MaterialTheme.typography.labelMedium, color = FinancasColors.Accent)
                                Text("${fp.description} ← ${fp.debtCreditor}", style = MaterialTheme.typography.titleSmall)
                                MoneyText(Cents(fp.linkedCents), hidden = privacyHidden, style = MaterialTheme.typography.labelLarge)
                            }
                        }
                    }
                }
            }
        }
    }

    pendingRecPair?.let { (target, candidate) ->
        ConfirmFinancialSheet(
            title = "Confirmar conciliação bancária",
            summary = state.reconciliationPreviewSummary
                ?: "Conciliar '${candidate.description}' com '${target.description}'. A confirmação exige revisão humana e gera trilha auditável.",
            reason = recReason,
            onReasonChange = { recReason = it },
            isSubmitting = state.isSubmitting,
            errorMessage = state.formError,
            versionConflictMessage = state.versionConflictMessage,
            onReloadPreservingDraft = onRefresh,
            onConfirm = {
                onConfirmReconciliation(target, candidate, recReason) {
                    pendingRecPair = null
                    recReason = ""
                }
            },
            onDismiss = { pendingRecPair = null },
        )
    }
}
