package com.financasdocasal.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun ConfirmFinancialContent(
    title: String,
    summary: String,
    reason: String,
    onReasonChange: (String) -> Unit,
    isSubmitting: Boolean,
    onConfirm: () -> Unit,
    onCancel: () -> Unit,
    errorMessage: String? = null,
    requireReason: Boolean = true,
    confirmLabel: String = "Confirmar",
    versionConflictMessage: String? = null,
    onReloadPreservingDraft: (() -> Unit)? = null,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleLarge,
            color = FinancasColors.TextPrimary,
        )
        Card(
            shape = RoundedCornerShape(10.dp),
            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
        ) {
            Text(
                text = summary,
                modifier = Modifier.padding(14.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = FinancasColors.TextPrimary,
            )
        }

        if (!versionConflictMessage.isNullOrBlank()) {
            Card(
                shape = RoundedCornerShape(10.dp),
                colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface3),
                border = BorderStroke(1.dp, FinancasColors.Warning),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = versionConflictMessage,
                        style = MaterialTheme.typography.bodyMedium,
                        color = FinancasColors.Warning,
                    )
                    if (onReloadPreservingDraft != null) {
                        OutlinedButton(onClick = onReloadPreservingDraft) {
                            Text("Recarregar dados mantendo edição")
                        }
                    }
                }
            }
        }

        if (requireReason) {
            OutlinedTextField(
                value = reason,
                onValueChange = onReasonChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Motivo / justificativa (mín. 3 caracteres)") },
                singleLine = false,
                minLines = 2,
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = FinancasColors.Accent,
                    unfocusedBorderColor = FinancasColors.BorderControl,
                    focusedContainerColor = FinancasColors.Surface2,
                    unfocusedContainerColor = FinancasColors.Surface2,
                ),
            )
        }

        if (!errorMessage.isNullOrBlank()) {
            Text(
                text = errorMessage,
                style = MaterialTheme.typography.bodyMedium,
                color = FinancasColors.Danger,
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            OutlinedButton(
                onClick = onCancel,
                enabled = !isSubmitting,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp),
            ) {
                Text("Cancelar")
            }
            val canConfirm = !isSubmitting && (!requireReason || reason.trim().length >= 3)
            Button(
                onClick = onConfirm,
                enabled = canConfirm,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = FinancasColors.Primary,
                    contentColor = FinancasColors.OnPrimary,
                ),
            ) {
                Text(if (isSubmitting) "Salvando..." else confirmLabel)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConfirmFinancialSheet(
    title: String,
    summary: String,
    reason: String,
    onReasonChange: (String) -> Unit,
    isSubmitting: Boolean,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    errorMessage: String? = null,
    requireReason: Boolean = true,
    confirmLabel: String = "Confirmar",
    versionConflictMessage: String? = null,
    onReloadPreservingDraft: (() -> Unit)? = null,
) {
    ModalBottomSheet(
        onDismissRequest = { if (!isSubmitting) onDismiss() },
        containerColor = FinancasColors.OverlaySurface,
        contentColor = FinancasColors.TextPrimary,
    ) {
        ConfirmFinancialContent(
            title = title,
            summary = summary,
            reason = reason,
            onReasonChange = onReasonChange,
            isSubmitting = isSubmitting,
            onConfirm = onConfirm,
            onCancel = onDismiss,
            errorMessage = errorMessage,
            requireReason = requireReason,
            confirmLabel = confirmLabel,
            versionConflictMessage = versionConflictMessage,
            onReloadPreservingDraft = onReloadPreservingDraft,
        )
    }
}
