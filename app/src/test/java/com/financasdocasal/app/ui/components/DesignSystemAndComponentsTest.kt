package com.financasdocasal.app.ui.components

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.financasdocasal.app.data.preferences.UserPreferences
import com.financasdocasal.app.domain.model.CategoryExpenseItem
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.ui.navigation.AppDestination
import com.financasdocasal.app.ui.navigation.FinancasAppShell
import com.financasdocasal.app.ui.theme.FinancasTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp-xhdpi")
class DesignSystemAndComponentsTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun moneyTextMasksFixedWidthInPrivacyAndLabelsNullAsUnknown() {
        composeRule.setContent {
            FinancasTheme {
                MoneyText(cents = Cents(123456L), hidden = true)
            }
        }
        composeRule.onNodeWithText("R$ •••••").assertIsDisplayed()
    }

    @Test
    fun moneyTextShowsUnknownForNullNeverZero() {
        composeRule.setContent {
            FinancasTheme {
                MoneyText(cents = null, hidden = false)
            }
        }
        composeRule.onNodeWithText("Não informado").assertIsDisplayed()
    }

    @Test
    fun confirmFinancialContentDisablesConfirmWhileSubmitting() {
        composeRule.setContent {
            FinancasTheme {
                ConfirmFinancialContent(
                    title = "Confirmar pagamento",
                    summary = "Impacto de R$ 430,00 no acerto bilateral.",
                    reason = "Quitação mensal",
                    onReasonChange = {},
                    isSubmitting = true,
                    onConfirm = {},
                    onCancel = {},
                )
            }
        }
        composeRule.onNodeWithText("Salvando...").assertIsNotEnabled()
    }

    @Test
    fun categoryChartRendersEquivalentTableAndTriggersDrillDown() {
        var clickedCategory = ""
        composeRule.setContent {
            FinancasTheme {
                CategoryBreakdownChart(
                    periodLabel = "Nov/2026",
                    items = listOf(
                        CategoryExpenseItem("cat-1", "Moradia", 322500L),
                        CategoryExpenseItem("cat-2", "Seguros", 18000L),
                    ),
                    hidden = false,
                    onCategoryClick = { clickedCategory = it.categoryId },
                )
            }
        }
        composeRule.onNodeWithText("Moradia").assertIsDisplayed()
        composeRule.onNodeWithText("R$ 3.225,00").assertIsDisplayed()
        composeRule.onNodeWithText("Moradia").performClick()
        assertEquals("cat-1", clickedCategory)
    }

    @Test
    fun appShellRendersFiveTabsAndPrivacyToggle() {
        var privacyToggled = false
        composeRule.setContent {
            FinancasTheme {
                FinancasAppShell(
                    currentDestination = AppDestination.HOME,
                    preferences = UserPreferences(),
                    isDemoMode = true,
                    onSelectDestination = {},
                    onPreviousMonth = {},
                    onNextMonth = {},
                    onTogglePrivacy = { privacyToggled = true },
                    onCyclePerspective = {},
                    onOpenSettings = {},
                    onQuickAdd = {},
                ) {}
            }
        }
        composeRule.onNodeWithText("Início").assertIsDisplayed()
        composeRule.onNodeWithText("Lançamentos").assertIsDisplayed()
        composeRule.onNodeWithText("Contas").assertIsDisplayed()
        composeRule.onNodeWithText("Compromissos").assertIsDisplayed()
        composeRule.onNodeWithText("Acerto").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Ocultar ou mostrar valores").performClick()
        assertEquals(true, privacyToggled)
    }
}
