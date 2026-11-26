package com.financasdocasal.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun LoadingView(label: String = "Carregando dados financeiros...") {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(32.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            CircularProgressIndicator(color = FinancasColors.Primary)
            Text(label, style = MaterialTheme.typography.bodyMedium, color = FinancasColors.TextSecondary)
        }
    }
}

@Composable
fun EmptyStateView(
    title: String,
    subtitle: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
        border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            Text(subtitle, style = MaterialTheme.typography.bodyMedium)
            if (actionLabel != null && onAction != null) {
                Spacer(Modifier.height(4.dp))
                Button(
                    onClick = onAction,
                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                ) {
                    Text(actionLabel)
                }
            }
        }
    }
}

@Composable
fun ErrorStateView(
    message: String,
    isOffline: Boolean = false,
    onRetry: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
        border = BorderStroke(1.dp, if (isOffline) FinancasColors.Warning else FinancasColors.Danger),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = if (isOffline) Icons.Outlined.CloudOff else Icons.Outlined.WarningAmber,
                    contentDescription = null,
                    tint = if (isOffline) FinancasColors.Warning else FinancasColors.Danger,
                )
                Text(
                    text = if (isOffline) "Sem conexão com o backend" else "Não foi possível concluir",
                    style = MaterialTheme.typography.titleSmall,
                )
            }
            Text(message, style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(onClick = onRetry) {
                Text("Tentar novamente")
            }
        }
    }
}

@Composable
fun DemoModeBanner(modifier: Modifier = Modifier) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        colors = CardDefaults.cardColors(containerColor = FinancasColors.SelectionContainer),
        border = BorderStroke(1.dp, FinancasColors.Primary),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(Icons.Outlined.Info, contentDescription = null, tint = FinancasColors.Accent)
            Text(
                text = "Modo demonstração (dados sintéticos E01–E06) · somente leitura e prévia",
                style = MaterialTheme.typography.labelMedium,
                color = FinancasColors.Accent,
            )
        }
    }
}
