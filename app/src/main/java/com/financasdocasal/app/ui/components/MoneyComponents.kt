package com.financasdocasal.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.domain.money.MoneyFormatter
import com.financasdocasal.app.domain.money.ResponsibilityMode
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun MoneyText(
    cents: Cents?,
    hidden: Boolean,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.titleMedium,
    color: Color = FinancasColors.TextPrimary,
) {
    Text(
        text = MoneyFormatter.formatBrl(cents, hidden = hidden),
        modifier = modifier,
        style = style.copy(fontFeatureSettings = "tnum"),
        color = if (cents == null && !hidden) FinancasColors.Warning else color,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
fun MoneyInputField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    errorText: String? = null,
    supportingText: String? = null,
) {
    OutlinedTextField(
        value = value,
        onValueChange = { raw ->
            val filtered = raw.filter { it.isDigit() || it == ',' || it == '.' || it == '-' }
            onValueChange(filtered)
        },
        modifier = modifier.fillMaxWidth(),
        label = { Text(label) },
        prefix = { Text("R$ ", color = FinancasColors.TextSecondary) },
        singleLine = true,
        isError = errorText != null,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
        supportingText = {
            when {
                errorText != null -> Text(errorText, color = FinancasColors.Danger)
                supportingText != null -> Text(supportingText, color = FinancasColors.TextSecondary)
            }
        },
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = FinancasColors.Accent,
            unfocusedBorderColor = FinancasColors.BorderControl,
            focusedContainerColor = FinancasColors.Surface2,
            unfocusedContainerColor = FinancasColors.Surface2,
            focusedTextColor = FinancasColors.TextPrimary,
            unfocusedTextColor = FinancasColors.TextPrimary,
        ),
        shape = RoundedCornerShape(8.dp),
    )
}

@Composable
fun BentoKpiCard(
    title: String,
    cents: Cents?,
    hidden: Boolean,
    subtitle: String? = null,
    accentColor: Color = FinancasColors.Accent,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
        border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
        onClick = { onClick?.invoke() },
        enabled = onClick != null,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.labelMedium,
                color = FinancasColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            MoneyText(
                cents = cents,
                hidden = hidden,
                style = MaterialTheme.typography.titleLarge.copy(fontSize = 20.sp, fontWeight = FontWeight.Bold),
                color = accentColor,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelMedium,
                    color = FinancasColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

enum class StatusTone {
    NEUTRAL,
    PRIMARY,
    SUCCESS,
    WARNING,
    DANGER,
}

@Composable
fun StatusChip(
    label: String,
    tone: StatusTone = StatusTone.NEUTRAL,
    modifier: Modifier = Modifier,
) {
    val (bg, fg, border) = when (tone) {
        StatusTone.NEUTRAL -> Triple(FinancasColors.Surface3, FinancasColors.TextSecondary, FinancasColors.BorderSubtle)
        StatusTone.PRIMARY -> Triple(FinancasColors.SelectionContainer, FinancasColors.Accent, FinancasColors.Primary)
        StatusTone.SUCCESS -> Triple(Color(0xFF052E16), FinancasColors.Success, Color(0xFF166534))
        StatusTone.WARNING -> Triple(Color(0xFF451A03), FinancasColors.Warning, Color(0xFF92400E))
        StatusTone.DANGER -> Triple(Color(0xFF450A0A), FinancasColors.Danger, Color(0xFF991B1B))
    }
    Box(
        modifier = modifier
            .background(bg, RoundedCornerShape(999.dp))
            .border(1.dp, border, RoundedCornerShape(999.dp))
            .padding(horizontal = 10.dp, vertical = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = fg,
            maxLines = 1,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AllocationModeSelector(
    selected: ResponsibilityMode,
    onSelect: (ResponsibilityMode) -> Unit,
    modifier: Modifier = Modifier,
) {
    val labels = mapOf(
        ResponsibilityMode.INCOME_RATIO to "Proporcional à renda",
        ResponsibilityMode.HALF to "50% / 50%",
        ResponsibilityMode.PERSONAL_A to "Pessoal A",
        ResponsibilityMode.PERSONAL_B to "Pessoal B",
        ResponsibilityMode.CUSTOM_PERCENT to "% personalizado",
        ResponsibilityMode.CUSTOM_AMOUNT to "Valor exato",
    )
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ResponsibilityMode.entries.forEach { mode ->
            FilterChip(
                selected = mode == selected,
                onClick = { onSelect(mode) },
                label = { Text(labels[mode] ?: mode.name) },
                colors = FilterChipDefaults.filterChipColors(
                    selectedContainerColor = FinancasColors.SelectionContainer,
                    selectedLabelColor = FinancasColors.Accent,
                    containerColor = FinancasColors.Surface2,
                    labelColor = FinancasColors.TextSecondary,
                ),
            )
        }
    }
}
