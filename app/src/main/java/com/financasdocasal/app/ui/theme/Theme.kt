package com.financasdocasal.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable

private val FinancasDarkColorScheme = darkColorScheme(
    primary = FinancasColors.Primary,
    onPrimary = FinancasColors.OnPrimary,
    primaryContainer = FinancasColors.SelectionContainer,
    onPrimaryContainer = FinancasColors.Accent,
    secondary = FinancasColors.Accent,
    onSecondary = FinancasColors.Canvas,
    secondaryContainer = FinancasColors.Surface3,
    onSecondaryContainer = FinancasColors.TextPrimary,
    background = FinancasColors.Canvas,
    onBackground = FinancasColors.TextPrimary,
    surface = FinancasColors.Surface1,
    onSurface = FinancasColors.TextPrimary,
    surfaceVariant = FinancasColors.Surface2,
    onSurfaceVariant = FinancasColors.TextSecondary,
    outline = FinancasColors.BorderControl,
    outlineVariant = FinancasColors.BorderSubtle,
    error = FinancasColors.Danger,
    onError = FinancasColors.OnPrimary,
)

@Composable
fun FinancasTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = FinancasDarkColorScheme,
        typography = FinancasTypography,
        content = content,
    )
}
