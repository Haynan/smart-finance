package com.financasdocasal.app.ui.screens.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.data.preferences.UserPreferences
import com.financasdocasal.app.domain.model.CategoryDto
import com.financasdocasal.app.domain.model.IncomePeriodDto
import com.financasdocasal.app.domain.money.MoneyParser
import com.financasdocasal.app.ui.components.MoneyInputField
import com.financasdocasal.app.ui.components.MoneyText
import com.financasdocasal.app.ui.components.StatusChip
import com.financasdocasal.app.ui.components.StatusTone
import com.financasdocasal.app.ui.screens.settlement.SettlementReportsUiState
import com.financasdocasal.app.ui.theme.FinancasColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    householdName: String,
    state: SettlementReportsUiState,
    preferences: UserPreferences,
    onToggleBiometric: (Boolean) -> Unit,
    onToggleFlagSecure: (Boolean) -> Unit,
    onUpdateIncome: (IncomePeriodDto, String, Boolean, String, () -> Unit) -> Unit = { _, _, _, _, _ -> },
    onCreateCategory: (String, String, String, () -> Unit) -> Unit = { _, _, _, _ -> },
    onToggleCategoryArchived: (CategoryDto, String) -> Unit = { _, _ -> },
    onSignOut: () -> Unit,
    onBack: () -> Unit,
) {
    var editingIncome by remember { mutableStateOf<IncomePeriodDto?>(null) }
    var showNewCategory by remember { mutableStateOf(false) }
    Scaffold(
        containerColor = FinancasColors.Canvas,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = FinancasColors.Surface1),
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Voltar", tint = FinancasColors.TextPrimary)
                    }
                },
                title = { Text("Configurações · $householdName", style = MaterialTheme.typography.titleMedium) },
            )
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .background(FinancasColors.Canvas)
                .padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item {
                Card(
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
                    border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Segurança no aparelho", style = MaterialTheme.typography.titleMedium)
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text("Desbloqueio biométrico / PIN", style = MaterialTheme.typography.bodyLarge)
                                Text("Exige biometria ao abrir o app", style = MaterialTheme.typography.labelMedium)
                            }
                            Switch(checked = preferences.biometricEnabled, onCheckedChange = onToggleBiometric)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text("Bloquear captura (FLAG_SECURE)", style = MaterialTheme.typography.bodyLarge)
                                Text("Oculta tela em apps recentes e screenshots", style = MaterialTheme.typography.labelMedium)
                            }
                            Switch(checked = preferences.flagSecureEnabled, onCheckedChange = onToggleFlagSecure)
                        }
                    }
                }
            }

            item { Text("Rendas confirmadas do período", style = MaterialTheme.typography.titleMedium) }
            items(state.incomes, key = { it.id }) { inc ->
                Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                    Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("Integrante ${inc.memberId.takeLast(1).uppercase()}", style = MaterialTheme.typography.titleSmall)
                            StatusChip(if (inc.confirmed) "Confirmada" else "Projeção", if (inc.confirmed) StatusTone.SUCCESS else StatusTone.WARNING)
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            MoneyText(MoneyParser.parseDtoCents(inc.cents), hidden = preferences.privacyHidden)
                            TextButton(onClick = { editingIncome = inc }) { Text("Editar") }
                        }
                    }
                }
            }

            item {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Categorias (${state.categories.size})", style = MaterialTheme.typography.titleMedium)
                    OutlinedButton(onClick = { showNewCategory = true }) { Text("+ Categoria") }
                }
            }
            items(state.categories, key = { it.id }) { cat ->
                Card(shape = RoundedCornerShape(10.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(cat.name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            StatusChip(if (cat.archived) "Arquivada" else "Ativa", if (cat.archived) StatusTone.NEUTRAL else StatusTone.PRIMARY)
                            TextButton(onClick = { onToggleCategoryArchived(cat, "Atualização de categoria") }) {
                                Text(if (cat.archived) "Ativar" else "Arquivar")
                            }
                        }
                    }
                }
            }

            state.operationalStatus?.let { op ->
                item {
                    Card(shape = RoundedCornerShape(14.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1)) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("Operação e Backend Supabase", style = MaterialTheme.typography.titleMedium)
                            Text(op.lastSyncLabel, style = MaterialTheme.typography.bodyMedium)
                            Text("Conexões: ${op.activeConnections} · Jobs pendentes: ${op.pendingJobs} · Falhas: ${op.failedJobs}", style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
            }

            item { Text("Trilha de auditoria (append-only)", style = MaterialTheme.typography.titleMedium) }
            items(state.auditEvents, key = { it.id }) { ev ->
                Card(shape = RoundedCornerShape(10.dp), colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2)) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(ev.action, style = MaterialTheme.typography.titleSmall, color = FinancasColors.Accent)
                        Text(ev.reason, style = MaterialTheme.typography.bodyMedium)
                        Text(ev.createdAt, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }

            item {
                Button(
                    onClick = onSignOut,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Danger),
                ) {
                    Text("Encerrar sessão (limpar tokens e cache)")
                }
            }
        }
    }

    editingIncome?.let { inc ->
        var amountRaw by remember(inc.id) { mutableStateOf("") }
        var confirmed by remember(inc.id) { mutableStateOf(inc.confirmed) }
        AlertDialog(
            onDismissRequest = { if (!state.isSubmitting) editingIncome = null },
            containerColor = FinancasColors.OverlaySurface,
            title = { Text("Atualizar renda do período") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    MoneyInputField("Renda em BRL", amountRaw, { amountRaw = it })
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = confirmed, onCheckedChange = { confirmed = it })
                        Text("Renda confirmada")
                    }
                    if (!state.formError.isNullOrBlank()) {
                        Text(state.formError, color = FinancasColors.Danger, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !state.isSubmitting && amountRaw.isNotBlank(),
                    onClick = {
                        onUpdateIncome(inc, amountRaw, confirmed, "Atualização de renda do período") {
                            editingIncome = null
                        }
                    },
                ) { Text("Salvar") }
            },
            dismissButton = { TextButton(onClick = { editingIncome = null }) { Text("Cancelar") } },
        )
    }

    if (showNewCategory) {
        var name by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { if (!state.isSubmitting) showNewCategory = false },
            containerColor = FinancasColors.OverlaySurface,
            title = { Text("Nova categoria") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Nome da categoria") }, singleLine = true)
                    if (!state.formError.isNullOrBlank()) {
                        Text(state.formError, color = FinancasColors.Danger, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !state.isSubmitting && name.trim().length >= 2,
                    onClick = {
                        onCreateCategory(name, "CONSUMPTION", "Nova categoria") {
                            showNewCategory = false
                        }
                    },
                ) { Text("Criar") }
            },
            dismissButton = { TextButton(onClick = { showNewCategory = false }) { Text("Cancelar") } },
        )
    }
}
