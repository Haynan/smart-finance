package com.financasdocasal.app.ui.navigation

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.financasdocasal.app.data.preferences.UserPreferences
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.ui.components.DemoModeBanner
import com.financasdocasal.app.ui.theme.FinancasColors

enum class AppDestination(
    val route: String,
    val label: String,
    val icon: ImageVector,
) {
    HOME("home", "Início", Icons.Outlined.SpaceDashboard),
    TRANSACTIONS("transactions", "Lançamentos", Icons.AutoMirrored.Outlined.ReceiptLong),
    ACCOUNTS("accounts", "Contas", Icons.Outlined.CreditCard),
    COMMITMENTS("commitments", "Compromissos", Icons.Outlined.CalendarMonth),
    SETTLEMENT("settlement", "Acerto", Icons.Outlined.Balance),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FinancasAppShell(
    currentDestination: AppDestination,
    preferences: UserPreferences,
    isDemoMode: Boolean,
    onSelectDestination: (AppDestination) -> Unit,
    onPreviousMonth: () -> Unit,
    onNextMonth: () -> Unit,
    onTogglePrivacy: () -> Unit,
    onCyclePerspective: () -> Unit,
    onOpenSettings: () -> Unit,
    onQuickAdd: () -> Unit,
    showQuickAddFab: Boolean = true,
    content: @Composable (PaddingValues) -> Unit,
) {
    Scaffold(
        containerColor = FinancasColors.Canvas,
        topBar = {
            Column(modifier = Modifier.background(FinancasColors.Surface1)) {
                TopAppBar(
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = FinancasColors.Surface1,
                        titleContentColor = FinancasColors.TextPrimary,
                    ),
                    title = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            IconButton(onClick = onPreviousMonth) {
                                Icon(
                                    Icons.Outlined.ChevronLeft,
                                    contentDescription = "Mês anterior",
                                    tint = FinancasColors.TextSecondary,
                                )
                            }
                            Text(
                                text = CivilDateMath.formatPeriod(preferences.selectedPeriod),
                                style = MaterialTheme.typography.titleSmall,
                                color = FinancasColors.TextPrimary,
                            )
                            IconButton(onClick = onNextMonth) {
                                Icon(
                                    Icons.Outlined.ChevronRight,
                                    contentDescription = "Próximo mês",
                                    tint = FinancasColors.TextSecondary,
                                )
                            }
                        }
                    },
                    actions = {
                        Box(
                            modifier = Modifier
                                .background(FinancasColors.Surface2, RoundedCornerShape(999.dp))
                                .clickable { onCyclePerspective() }
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                        ) {
                            Text(
                                text = preferences.perspective.label,
                                style = MaterialTheme.typography.labelMedium,
                                color = FinancasColors.Accent,
                            )
                        }
                        IconButton(onClick = onTogglePrivacy) {
                            Icon(
                                imageVector = if (preferences.privacyHidden) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                                contentDescription = "Ocultar ou mostrar valores",
                                tint = if (preferences.privacyHidden) FinancasColors.Accent else FinancasColors.TextSecondary,
                            )
                        }
                        IconButton(onClick = onOpenSettings) {
                            Icon(
                                imageVector = Icons.Outlined.Settings,
                                contentDescription = "Configurações",
                                tint = FinancasColors.TextSecondary,
                            )
                        }
                    },
                )
                if (isDemoMode) {
                    DemoModeBanner(modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
                }
                HorizontalDivider(color = FinancasColors.BorderSubtle)
            }
        },
        bottomBar = {
            Column {
                HorizontalDivider(color = FinancasColors.BorderSubtle)
                NavigationBar(
                    containerColor = FinancasColors.Surface1,
                    tonalElevation = 0.dp,
                ) {
                    AppDestination.entries.forEach { dest ->
                        val selected = dest == currentDestination
                        NavigationBarItem(
                            selected = selected,
                            onClick = { onSelectDestination(dest) },
                            icon = { Icon(dest.icon, contentDescription = dest.label) },
                            label = {
                                Text(
                                    text = dest.label,
                                    maxLines = 1,
                                    softWrap = false,
                                    overflow = TextOverflow.Ellipsis,
                                    fontSize = 10.5.sp,
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = FinancasColors.Accent,
                                selectedTextColor = FinancasColors.Accent,
                                unselectedIconColor = FinancasColors.TextSecondary,
                                unselectedTextColor = FinancasColors.TextSecondary,
                                indicatorColor = FinancasColors.SelectionContainer,
                            ),
                        )
                    }
                }
            }
        },
        floatingActionButton = {
            if (showQuickAddFab) {
                FloatingActionButton(
                    onClick = onQuickAdd,
                    containerColor = FinancasColors.Primary,
                    contentColor = FinancasColors.OnPrimary,
                    shape = RoundedCornerShape(16.dp),
                ) {
                    Icon(Icons.Outlined.Add, contentDescription = "Novo lançamento")
                }
            }
        },
        content = content,
    )
}
