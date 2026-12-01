package com.financasdocasal.app.ui.screens.transactions

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.domain.model.AccountDto
import com.financasdocasal.app.domain.model.DuplicateCandidateDto
import com.financasdocasal.app.domain.model.ImportBatchDto
import com.financasdocasal.app.domain.model.ReviewTransactionDto
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.domain.money.MoneyParser
import com.financasdocasal.app.domain.money.ResponsibilityMode
import com.financasdocasal.app.ui.components.*
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun TransactionsScreen(
    state: TransactionsUiState,
    privacyHidden: Boolean,
    onSelectTab: (TransactionsTab) -> Unit,
    onSearchChange: (String) -> Unit,
    onToggleOnlyPending: () -> Unit,
    onToggleSelect: (String) -> Unit,
    onRequestBatchPreview: (ResponsibilityMode, String?) -> Unit = { _, _ -> },
    onClassifyBatch: (ResponsibilityMode, String?, String, () -> Unit) -> Unit,
    onUpdateRuleName: (String) -> Unit,
    onUpdateRuleMode: (String) -> Unit,
    onSaveRule: (String) -> Unit,
    onMarkDistinct: (DuplicateCandidateDto, String) -> Unit,
    onPickStatementFile: () -> Unit,
    onPreviewStatement: (String, Int) -> Unit = { _, _ -> },
    onCommitStatement: (String, Int, String) -> Unit,
    onUndoImportBatch: (ImportBatchDto, String) -> Unit = { _, _ -> },
    onRefresh: () -> Unit,
) {
    var showBatchSheet by remember { mutableStateOf(false) }
    var batchMode by remember { mutableStateOf(ResponsibilityMode.INCOME_RATIO) }
    var batchReason by remember { mutableStateOf("") }
    var selectedDetail by remember { mutableStateOf<ReviewTransactionDto?>(null) }
    var ruleReason by remember { mutableStateOf("") }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            TransactionsTab.entries.forEach { tab ->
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
                color = FinancasColors.Success,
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
                ErrorStateView(state.errorMessage, isOffline = state.isOffline, onRetry = onRefresh)
            }
            state.activeTab == TransactionsTab.QUEUE -> {
                Column(modifier = Modifier.fillMaxSize()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = state.searchQuery,
                            onValueChange = onSearchChange,
                            modifier = Modifier.weight(1f),
                            placeholder = { Text("Buscar descrição ou conta") },
                            leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
                            singleLine = true,
                        )
                        FilterChip(
                            selected = state.onlyPendingReview,
                            onClick = onToggleOnlyPending,
                            label = { Text("Pendentes") },
                        )
                    }

                    if (state.selectedIds.isNotEmpty()) {
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 6.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.SelectionContainer),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text("${state.selectedIds.size} selecionado(s) na página", color = FinancasColors.Accent)
                                Button(
                                    onClick = {
                                        onRequestBatchPreview(batchMode, state.categories.firstOrNull()?.id)
                                        showBatchSheet = true
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                ) {
                                    Text("Classificar lote")
                                }
                            }
                        }
                    }

                    LazyColumn(
                        contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (state.filteredTransactions.isEmpty()) {
                            item {
                                EmptyStateView(
                                    title = "Nenhum lançamento encontrado",
                                    subtitle = "Ajuste os filtros ou adicione um novo lançamento no botão +.",
                                )
                            }
                        } else {
                            items(state.filteredTransactions, key = { it.id }) { tx ->
                                val selected = tx.id in state.selectedIds
                                Card(
                                    shape = RoundedCornerShape(12.dp),
                                    colors = CardDefaults.cardColors(
                                        containerColor = if (selected) FinancasColors.SelectionContainer else FinancasColors.Surface2,
                                    ),
                                    border = BorderStroke(
                                        1.dp,
                                        if (selected) FinancasColors.Primary else FinancasColors.BorderSubtle,
                                    ),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { selectedDetail = tx },
                                ) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Checkbox(
                                            checked = selected,
                                            onCheckedChange = { onToggleSelect(tx.id) },
                                        )
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                            Text(tx.description, style = MaterialTheme.typography.titleSmall)
                                            Text("${tx.accountName} · ${tx.civilDate}", style = MaterialTheme.typography.labelMedium)
                                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                StatusChip(tx.status, if (tx.status == "POSTED") StatusTone.SUCCESS else StatusTone.WARNING)
                                                StatusChip(
                                                    if (tx.reviewState == "REVIEWED") "Revisado" else "Revisar",
                                                    if (tx.reviewState == "REVIEWED") StatusTone.PRIMARY else StatusTone.WARNING,
                                                )
                                                if (!tx.originalCurrency.isNullOrBlank() && tx.cents == null) {
                                                    StatusChip("${tx.originalCurrency} pendente BRL", StatusTone.DANGER)
                                                }
                                            }
                                        }
                                        MoneyText(
                                            cents = MoneyParser.parseDtoCents(tx.cents),
                                            hidden = privacyHidden,
                                            style = MaterialTheme.typography.titleSmall,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            state.activeTab == TransactionsTab.RULES -> {
                LazyColumn(
                    contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    item {
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                        ) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Text("Nova regra local", style = MaterialTheme.typography.titleMedium)
                                if (!state.versionConflictMessage.isNullOrBlank()) {
                                    StatusChip(state.versionConflictMessage, StatusTone.WARNING)
                                }
                                OutlinedTextField(
                                    value = state.ruleDraftName,
                                    onValueChange = onUpdateRuleName,
                                    modifier = Modifier.fillMaxWidth(),
                                    label = { Text("Critério / nome da regra") },
                                    singleLine = true,
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FilterChip(
                                        selected = state.ruleDraftMode == "SUGGEST",
                                        onClick = { onUpdateRuleMode("SUGGEST") },
                                        label = { Text("Sugestão (padrão)") },
                                    )
                                    FilterChip(
                                        selected = state.ruleDraftMode == "AUTO",
                                        onClick = { onUpdateRuleMode("AUTO") },
                                        label = { Text("Automático opt-in") },
                                    )
                                }
                                OutlinedTextField(
                                    value = ruleReason,
                                    onValueChange = { ruleReason = it },
                                    modifier = Modifier.fillMaxWidth(),
                                    label = { Text("Motivo") },
                                    singleLine = true,
                                )
                                Button(
                                    onClick = { onSaveRule(ruleReason.ifBlank { "Regra de classificação" }) },
                                    enabled = !state.isSubmitting && state.ruleDraftName.trim().length >= 3,
                                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                ) {
                                    Text("Salvar regra")
                                }
                            }
                        }
                    }
                    items(state.rules, key = { it.id }) { rule ->
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(rule.name, style = MaterialTheme.typography.titleSmall)
                                    Text("Prioridade ${rule.priority} · ${rule.mode}", style = MaterialTheme.typography.labelMedium)
                                }
                                StatusChip(if (rule.active) "Ativa" else "Inativa", if (rule.active) StatusTone.SUCCESS else StatusTone.NEUTRAL)
                            }
                        }
                    }
                }
            }

            state.activeTab == TransactionsTab.TRANSFERS -> {
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(state.transfers, key = { it.id }) { tr ->
                        Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(tr.kind, style = MaterialTheme.typography.titleSmall)
                                    StatusChip(tr.state, if (tr.needsReview) StatusTone.WARNING else StatusTone.SUCCESS)
                                }
                                MoneyText(MoneyParser.parseDtoCents(tr.cents), hidden = privacyHidden)
                            }
                        }
                    }
                }
            }

            state.activeTab == TransactionsTab.DUPLICATES -> {
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (state.duplicates.isEmpty()) {
                        item { EmptyStateView("Sem duplicidades abertas", "Nenhuma coincidência aguardando revisão.") }
                    } else {
                        items(state.duplicates, key = { it.id }) { dup ->
                            Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text("Possível duplicidade (${dup.matchKind})", style = MaterialTheme.typography.titleSmall)
                                    Text("Registros: ${dup.firstTransactionId} ↔ ${dup.secondTransactionId}", style = MaterialTheme.typography.labelMedium)
                                    OutlinedButton(onClick = { onMarkDistinct(dup, "Compras legítimas distintas") }) {
                                        Text("Confirmar que são distintas")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            state.activeTab == TransactionsTab.IMPORT -> {
                LazyColumn(contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 88.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item {
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                        ) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Text("Importar extrato OFX ou CSV", style = MaterialTheme.typography.titleMedium)
                                Text("Limite de 2 MiB e 10.000 linhas por arquivo, com prévia antes de gravar.", style = MaterialTheme.typography.bodyMedium)
                                Button(
                                    onClick = onPickStatementFile,
                                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                ) {
                                    Icon(Icons.Outlined.UploadFile, contentDescription = null)
                                    Spacer(Modifier.width(8.dp))
                                    Text("Selecionar arquivo OFX/CSV")
                                }
                                state.parsedStatement?.let { parsed ->
                                    val firstAcc = state.accounts.firstOrNull()
                                    Text("${parsed.format}: ${parsed.rows.size} movimentos prontos (SHA-256 ${parsed.fileHash.take(12)}…)", color = FinancasColors.Accent)
                                    if (firstAcc != null) {
                                        if (state.statementServerPreview == null) {
                                            OutlinedButton(
                                                onClick = { onPreviewStatement(firstAcc.id, firstAcc.version) },
                                                enabled = !state.isSubmitting,
                                            ) {
                                                Text("Gerar prévia do servidor")
                                            }
                                        } else {
                                            Button(
                                                onClick = { onCommitStatement(firstAcc.id, firstAcc.version, "Importação extrato ${parsed.format}") },
                                                enabled = !state.isSubmitting,
                                                colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                                            ) {
                                                Text("Confirmar importação")
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    items(state.importBatches, key = { it.id }) { batch ->
                        Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("Lote ${batch.format} · ${batch.totalRows} linhas", style = MaterialTheme.typography.titleSmall)
                                Text("Inseridos: ${batch.inserted} · Inalterados: ${batch.unchanged} · Revisão: ${batch.review}", style = MaterialTheme.typography.labelMedium)
                                if (batch.undoneAt == null) {
                                    OutlinedButton(
                                        onClick = { onUndoImportBatch(batch, "Desfazer importação do extrato") },
                                        enabled = !state.isSubmitting,
                                    ) {
                                        Text("Desfazer lote")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showBatchSheet) {
        ConfirmFinancialSheet(
            title = "Classificar ${state.selectedIds.size} lançamento(s)",
            summary = state.batchPreviewSummary
                ?: "Política escolhida: ${batchMode.name}. Classificar não confirma pagamento nem altera renda.",
            reason = batchReason,
            onReasonChange = { batchReason = it },
            isSubmitting = state.isSubmitting,
            errorMessage = state.formError,
            versionConflictMessage = state.versionConflictMessage,
            onReloadPreservingDraft = onRefresh,
            onConfirm = {
                onClassifyBatch(batchMode, state.categories.firstOrNull()?.id, batchReason) {
                    showBatchSheet = false
                    batchReason = ""
                }
            },
            onDismiss = { showBatchSheet = false },
        )
    }

    selectedDetail?.let { tx ->
        AlertDialog(
            onDismissRequest = { selectedDetail = null },
            containerColor = FinancasColors.OverlaySurface,
            title = { Text(tx.description) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MoneyText(MoneyParser.parseDtoCents(tx.cents), hidden = privacyHidden)
                    Text("Conta: ${tx.accountName} (${tx.accountType})", style = MaterialTheme.typography.bodyMedium)
                    Text("Data civil: ${tx.civilDate} · Origem: ${tx.source}", style = MaterialTheme.typography.bodyMedium)
                    Text("Banco: ${tx.status} · Revisão: ${tx.reviewState}", style = MaterialTheme.typography.bodyMedium)
                    Text("Responsabilidade: ${tx.responsibility ?: "Não classificada"}", style = MaterialTheme.typography.bodyMedium)
                    if (!tx.originalCurrency.isNullOrBlank()) {
                        val origLabel = if (privacyHidden) "•••••" else (tx.originalCents ?: "")
                        Text("Moeda original preservada: ${tx.originalCurrency} $origLabel", color = FinancasColors.Warning)
                    }
                }
            },
            confirmButton = { TextButton(onClick = { selectedDetail = null }) { Text("Fechar") } },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ManualTransactionSheet(
    accounts: List<AccountDto>,
    isSubmitting: Boolean,
    errorMessage: String?,
    onSubmit: (ManualEntryDraft) -> Unit,
    onDismiss: () -> Unit,
) {
    var selectedAcc by remember { mutableStateOf(accounts.firstOrNull()) }
    var description by remember { mutableStateOf("") }
    var amountRaw by remember { mutableStateOf("") }
    var payerId by remember { mutableStateOf<String?>(null) }
    var responsibility by remember { mutableStateOf(ResponsibilityMode.INCOME_RATIO) }
    var reason by remember { mutableStateOf("") }

    ModalBottomSheet(
        onDismissRequest = { if (!isSubmitting) onDismiss() },
        containerColor = FinancasColors.OverlaySurface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Novo lançamento manual", style = MaterialTheme.typography.titleLarge)
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                accounts.forEach { acc ->
                    FilterChip(
                        selected = selectedAcc?.id == acc.id,
                        onClick = {
                            selectedAcc = acc
                            payerId = if (acc.ownership == "JOINT") null else acc.ownerId
                        },
                        label = { Text(acc.name) },
                    )
                }
            }
            OutlinedTextField(
                value = description,
                onValueChange = { description = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Descrição") },
                singleLine = true,
            )
            MoneyInputField(
                label = "Valor em BRL",
                value = amountRaw,
                onValueChange = { amountRaw = it },
            )
            if (selectedAcc?.ownership == "JOINT") {
                Text("Pagador obrigatório (conta conjunta):", style = MaterialTheme.typography.labelLarge, color = FinancasColors.Warning)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = payerId == "m-a", onClick = { payerId = "m-a" }, label = { Text("Integrante A") })
                    FilterChip(selected = payerId == "m-b", onClick = { payerId = "m-b" }, label = { Text("Integrante B") })
                }
            }
            AllocationModeSelector(selected = responsibility, onSelect = { responsibility = it })
            OutlinedTextField(
                value = reason,
                onValueChange = { reason = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Motivo / observação") },
                singleLine = true,
            )
            if (!errorMessage.isNullOrBlank()) {
                Text(errorMessage, color = FinancasColors.Danger, style = MaterialTheme.typography.bodyMedium)
            }
            Button(
                onClick = {
                    val acc = selectedAcc ?: return@Button
                    onSubmit(
                        ManualEntryDraft(
                            accountId = acc.id,
                            accountOwnership = acc.ownership,
                            description = description,
                            amountRaw = amountRaw,
                            payerId = payerId,
                            responsibility = responsibility,
                            reason = reason,
                        ),
                    )
                },
                enabled = !isSubmitting && selectedAcc != null,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
            ) {
                Text(if (isSubmitting) "Salvando..." else "Registrar lançamento")
            }
        }
    }
}
