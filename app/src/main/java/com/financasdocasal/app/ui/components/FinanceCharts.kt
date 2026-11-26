package com.financasdocasal.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.domain.model.CategoryExpenseItem
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.ui.theme.FinancasColors

/**
 * Gráfico 1: Despesas por categoria em Compose Canvas + tabela equivalente clicável (drill-down).
 */
@Composable
fun CategoryBreakdownChart(
    periodLabel: String,
    items: List<CategoryExpenseItem>,
    hidden: Boolean,
    onCategoryClick: (CategoryExpenseItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    val totalBig = items.fold(java.math.BigInteger.ZERO) { acc, item ->
        acc.add(java.math.BigInteger.valueOf(item.cents.coerceAtLeast(0L)))
    }
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
        border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Despesas por categoria", style = MaterialTheme.typography.titleMedium)
                StatusChip("$periodLabel · BRL", StatusTone.PRIMARY)
            }

            if (items.isEmpty() || totalBig <= java.math.BigInteger.ZERO) {
                Text(
                    "Sem despesas categorizadas no período.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = FinancasColors.TextSecondary,
                )
            } else {
                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(22.dp),
                ) {
                    var startX = 0f
                    items.forEachIndexed { idx, item ->
                        val bps = java.math.BigInteger.valueOf(item.cents.coerceAtLeast(0L))
                            .multiply(java.math.BigInteger.valueOf(10_000L))
                            .divide(totalBig)
                            .toInt()
                        val ratio = bps / 10_000f
                        val segWidth = (size.width * ratio).coerceAtLeast(4f)
                        val color = FinancasColors.ChartPalette[idx % FinancasColors.ChartPalette.size]
                        drawRoundRect(
                            color = color,
                            topLeft = Offset(startX, 0f),
                            size = Size(segWidth.coerceAtMost(size.width - startX), size.height),
                            cornerRadius = CornerRadius(6f, 6f),
                        )
                        startX += segWidth + 2f
                    }
                }

                HorizontalDivider(color = FinancasColors.BorderSubtle)

                items.forEachIndexed { idx, item ->
                    val color = FinancasColors.ChartPalette[idx % FinancasColors.ChartPalette.size]
                    val tenths = java.math.BigInteger.valueOf(item.cents.coerceAtLeast(0L))
                        .multiply(java.math.BigInteger.valueOf(1_000L))
                        .divide(totalBig)
                        .toLong()
                    val whole = tenths / 10L
                    val frac = tenths % 10L
                    val pctLabel = "$whole,$frac%"
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onCategoryClick(item) }
                            .padding(vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(10.dp)
                                    .background(color, CircleShape),
                            )
                            Text(
                                text = item.categoryName,
                                style = MaterialTheme.typography.bodyLarge,
                                color = FinancasColors.TextPrimary,
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            MoneyText(
                                cents = Cents(item.cents),
                                hidden = hidden,
                                style = MaterialTheme.typography.labelLarge,
                            )
                            Text(
                                text = if (hidden) "••%" else pctLabel,
                                style = MaterialTheme.typography.labelMedium,
                                color = FinancasColors.TextSecondary,
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Gráfico 2: Comparativo Previsto × Pago × Pendente (E03 — sem chamar pendente de economia).
 */
@Composable
fun PlannedVsPaidChart(
    periodLabel: String,
    expectedCents: Long,
    paidCents: Long,
    unmatchedCents: Long,
    avoidableCents: Long,
    hidden: Boolean,
    modifier: Modifier = Modifier,
) {
    val maxVal = maxOf(expectedCents, paidCents, unmatchedCents, avoidableCents, 1L)
    val bars = listOf(
        Triple("Previsto", expectedCents, FinancasColors.Accent),
        Triple("Pago conciliado", paidCents, FinancasColors.Primary),
        Triple("Sem pagamento", unmatchedCents, FinancasColors.Warning),
        Triple("Encargos evitáveis", avoidableCents, FinancasColors.Danger),
    )

    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
        border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Previsto × Pago", style = MaterialTheme.typography.titleMedium)
                StatusChip("$periodLabel · BRL", StatusTone.NEUTRAL)
            }

            bars.forEach { (label, value, color) ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(label, style = MaterialTheme.typography.bodyMedium, color = FinancasColors.TextSecondary)
                        MoneyText(
                            cents = Cents(value),
                            hidden = hidden,
                            style = MaterialTheme.typography.labelLarge,
                            color = FinancasColors.TextPrimary,
                        )
                    }
                    Canvas(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp),
                    ) {
                        drawRoundRect(
                            color = FinancasColors.Surface3,
                            size = size,
                            cornerRadius = CornerRadius(6f, 6f),
                        )
                        val barW = (size.width * (value.coerceAtLeast(0L).toFloat() / maxVal.toFloat()))
                            .coerceAtLeast(if (value > 0L) 6f else 0f)
                        if (barW > 0f) {
                            drawRoundRect(
                                color = color,
                                size = Size(barW, size.height),
                                cornerRadius = CornerRadius(6f, 6f),
                            )
                        }
                    }
                }
            }
        }
    }
}
