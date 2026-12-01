package com.financasdocasal.app.ui.screens.accounts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.domain.model.CardBillDto
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.domain.money.MoneyParser
import com.financasdocasal.app.ui.components.*
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun AccountsScreen(
    state: AccountsUiState,
    privacyHidden: Boolean,
    onSelectTab: (AccountsTab) -> Unit = {},
    onRefresh: () -> Unit,
    onCreateAccount: (String, String, String, String, String, () -> Unit) -> Unit = { _, _, _, _, _, _ -> },
    onLoadBillPreview: (CardBillDto, String) -> Unit = { _, _ -> },
    onPayBillPreview: (CardBillDto, String, String, () -> Unit) -> Unit = { _, _, _, _ -> },
) {
    var payBillTarget by remember { mutableStateOf<CardBillDto?>(null) }
    var payReason by remember { mutableStateOf("") }
    var showNewAccount by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AccountsTab.entries.forEach { tab ->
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

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!state.feedbackMessage.isNullOrBlank()) {
                item { Text(state.feedbackMessage, color = FinancasColors.Accent, style = MaterialTheme.typography.bodyMedium) }
            }
            when {
                state.isLoading -> item { LoadingView() }
                state.errorMessage != null -> item { ErrorStateView(state.errorMessage, state.isOffline, onRefresh) }
                state.activeTab == AccountsTab.ACCOUNTS -> {
                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("Contas e Cartões", style = MaterialTheme.typography.titleLarge)
                            OutlinedButton(onClick = { showNewAccount = true }) { Text("+ Conta") }
                        }
                    }
                    items(state.accounts, key = { it.id }) { acc ->
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
                            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(acc.name, style = MaterialTheme.typography.titleSmall)
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        StatusChip(acc.type, StatusTone.PRIMARY)
                                        StatusChip(if (acc.ownership == "JOINT") "Conjunta" else "Individual", StatusTone.NEUTRAL)
                                    }
                                }
                                MoneyText(MoneyParser.parseDtoCents(acc.balanceCents), hidden = privacyHidden)
                            }
                        }
                    }
                }
                state.activeTab == AccountsTab.BILLS -> {
                    item { Text("Faturas de Cartão Próprio", style = MaterialTheme.typography.titleLarge) }
                    items(state.bills, key = { it.id }) { bill ->
                        val items = state.billItems[bill.id].orEmpty()
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                        ) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text("${bill.accountName} · Venc. ${bill.dueDate ?: "Não informado"}", style = MaterialTheme.typography.titleSmall)
                                    StatusChip(
                                        label = when (bill.coverageState) {
                                            "COMPLETE" -> "Completa"
                                            "INCOMPLETE" -> "Incompleta"
                                            else -> "Desconhecida"
                                        },
                                        tone = when (bill.coverageState) {
                                            "COMPLETE" -> StatusTone.SUCCESS
                                            "INCOMPLETE" -> StatusTone.WARNING
                                            else -> StatusTone.DANGER
                                        },
                                    )
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Total da fatura:", style = MaterialTheme.typography.bodyMedium)
                                    MoneyText(MoneyParser.parseDtoCents(bill.totalCents), hidden = privacyHidden)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Soma conhecida (${bill.itemCount} itens):", style = MaterialTheme.typography.bodyMedium)
                                    MoneyText(MoneyParser.parseDtoCents(bill.knownItemsCents), hidden = privacyHidden, style = MaterialTheme.typography.bodyLarge)
                                }
                                if (bill.unexplainedCents != null && bill.unexplainedCents != "0") {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("Diferença de cobertura:", color = FinancasColors.Warning, style = MaterialTheme.typography.bodyMedium)
                                        MoneyText(MoneyParser.parseDtoCents(bill.unexplainedCents), hidden = privacyHidden, color = FinancasColors.Warning)
                                    }
                                }
                                items.forEach { item ->
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("• ${item.description}", style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(1f))
                                        MoneyText(MoneyParser.parseDtoCents(item.cents), hidden = privacyHidden, style = MaterialTheme.typography.labelMedium)
                                    }
                                }
                                Button(
                                    onClick = {
                                        onLoadBillPreview(bill, "PROPORTIONAL")
                                        payBillTarget = bill
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                ) {
                                    Text("Quitar / Alocar fatura")
                                }
                            }
                        }
                    }
                }
                state.activeTab == AccountsTab.INSTALLMENTS -> {
                    item { Text("Planos de Compras Parceladas", style = MaterialTheme.typography.titleLarge) }
                    items(state.purchasePlans, key = { it.id }) { plan ->
                        val total = MoneyParser.parseDtoCents(plan.totalCents)
                        val monthly = total?.let { Cents(it.value / plan.installmentCount.coerceAtLeast(1)) }
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
                        ) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(plan.description, style = MaterialTheme.typography.titleSmall)
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Parcela mensal (${plan.installmentCount}x):", style = MaterialTheme.typography.bodyMedium)
                                    MoneyText(monthly, hidden = privacyHidden, style = MaterialTheme.typography.labelLarge)
                                }
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Total contratado (informativo):", style = MaterialTheme.typography.labelMedium)
                                    MoneyText(total, hidden = privacyHidden, style = MaterialTheme.typography.labelMedium, color = FinancasColors.TextSecondary)
                                }
                                Text("Fim previsto: ${plan.lastDueDate ?: "Não informado"}", style = MaterialTheme.typography.labelMedium)
                            }
                        }
                    }
                }
            }
        }
    }

    payBillTarget?.let { bill ->
        ConfirmFinancialSheet(
            title = "Quitar fatura ${bill.accountName}",
            summary = state.pendingBillPreviewSummary
                ?: "Distribuição proporcional cumulativa aos itens conhecidos (protegida contra paradoxo do Alabama). Itens sem classificação permanecem como pendência de acerto.",
            reason = payReason,
            onReasonChange = { payReason = it },
            isSubmitting = state.isSubmitting,
            errorMessage = state.formError,
            versionConflictMessage = state.versionConflictMessage,
            onReloadPreservingDraft = onRefresh,
            onConfirm = {
                onPayBillPreview(bill, "PROPORTIONAL", payReason) {
                    payBillTarget = null
                    payReason = ""
                }
            },
            onDismiss = { payBillTarget = null },
        )
    }

    if (showNewAccount) {
        var name by remember { mutableStateOf("") }
        var type by remember { mutableStateOf("BANK") }
        var ownership by remember { mutableStateOf("INDIVIDUAL") }
        var balance by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { if (!state.isSubmitting) showNewAccount = false },
            containerColor = FinancasColors.OverlaySurface,
            title = { Text("Nova conta ou cartão") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Nome") }, singleLine = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("BANK" to "Banco", "CASH" to "Espécie", "CREDIT_CARD" to "Cartão").forEach { (k, lbl) ->
                            FilterChip(selected = type == k, onClick = { type = k }, label = { Text(lbl) })
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(selected = ownership == "INDIVIDUAL", onClick = { ownership = "INDIVIDUAL" }, label = { Text("Individual") })
                        FilterChip(selected = ownership == "JOINT", onClick = { ownership = "JOINT" }, label = { Text("Conjunta") })
                    }
                    MoneyInputField("Saldo conhecido (opcional)", balance, { balance = it })
                    if (!state.formError.isNullOrBlank()) {
                        Text(state.formError, color = FinancasColors.Danger, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        onCreateAccount(name, type, ownership, balance, "Cadastro de conta") {
                            showNewAccount = false
                        }
                    },
                    enabled = !state.isSubmitting && name.isNotBlank(),
                ) { Text(if (state.isSubmitting) "Salvando..." else "Salvar") }
            },
            dismissButton = { TextButton(enabled = !state.isSubmitting, onClick = { showNewAccount = false }) { Text("Cancelar") } },
        )
    }
}
