package com.financasdocasal.app

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.fragment.app.FragmentActivity
import com.financasdocasal.app.data.preferences.FinancialPerspective
import com.financasdocasal.app.data.preferences.UserPreferences
import com.financasdocasal.app.data.repository.AuthGateState
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.ui.navigation.AppDestination
import com.financasdocasal.app.ui.navigation.FinancasAppShell
import com.financasdocasal.app.ui.screens.accounts.AccountsScreen
import com.financasdocasal.app.ui.screens.accounts.AccountsViewModel
import com.financasdocasal.app.ui.screens.auth.*
import com.financasdocasal.app.ui.screens.commitments.CommitmentsScreen
import com.financasdocasal.app.ui.screens.commitments.CommitmentsViewModel
import com.financasdocasal.app.ui.screens.home.HomeScreen
import com.financasdocasal.app.ui.screens.home.HomeViewModel
import com.financasdocasal.app.ui.screens.settings.SettingsScreen
import com.financasdocasal.app.ui.screens.settlement.SettlementAndReportsScreen
import com.financasdocasal.app.ui.screens.settlement.SettlementReportsViewModel
import com.financasdocasal.app.ui.screens.transactions.ManualTransactionSheet
import com.financasdocasal.app.ui.screens.transactions.TransactionsScreen
import com.financasdocasal.app.ui.screens.transactions.TransactionsViewModel
import com.financasdocasal.app.ui.theme.FinancasTheme
import kotlinx.coroutines.launch

class MainActivity : FragmentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val container = (application as FinancasApplication).container
        handleAuthIntent(intent, container)

        setContent {
            val scope = rememberCoroutineScope()
            val preferences by container.preferences.preferences.collectAsState(initial = UserPreferences())

            // Aplica FLAG_SECURE dinamicamente contra captura em apps recentes
            LaunchedEffect(preferences.flagSecureEnabled) {
                if (preferences.flagSecureEnabled) {
                    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                }
            }

            val homeVm = remember { HomeViewModel(container.settlementReportsRepository, container.recurrencesRepository) }
            val txVm = remember { TransactionsViewModel(container.transactionsRepository, container.householdRepository) }
            val accountsVm = remember { AccountsViewModel(container.householdRepository, container.cardsRepository) }
            val commitmentsVm = remember {
                CommitmentsViewModel(
                    container.recurrencesRepository,
                    container.reconciliationRepository,
                    container.debtsRepository,
                )
            }
            val settlementVm = remember {
                SettlementReportsViewModel(
                    container.settlementReportsRepository,
                    container.householdRepository,
                    container.preferences,
                )
            }
            val authVm = remember {
                AuthViewModel(
                    authRepository = container.authRepository,
                    preferences = container.preferences,
                    householdRepository = container.householdRepository,
                    onClearCaches = {
                        homeVm.clearInMemoryState()
                        txVm.clearInMemoryState()
                        accountsVm.clearInMemoryState()
                        commitmentsVm.clearInMemoryState()
                        settlementVm.clearInMemoryState()
                    },
                )
            }

            LaunchedEffect(Unit) {
                container.authRepository.restorePersistedSession(requireBiometricLock = preferences.biometricEnabled)
            }

            val session by authVm.sessionState.collectAsState()
            val authUi by authVm.uiState.collectAsState()
            var currentDestination by remember { mutableStateOf(AppDestination.HOME) }
            var showSettings by remember { mutableStateOf(false) }
            var showManualSheet by remember { mutableStateOf(false) }
            var pendingEvidenceObligationId by remember { mutableStateOf<String?>(null) }
            var pendingCsvBytes by remember { mutableStateOf<ByteArray?>(null) }

            val statementPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
                uri?.let {
                    val bytes = contentResolver.openInputStream(it)?.use { s -> s.readBytes() } ?: return@let
                    val name = it.lastPathSegment ?: "extrato.csv"
                    txVm.parseLocalStatement(name, bytes)
                }
            }

            val evidencePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
                val targetId = pendingEvidenceObligationId ?: return@rememberLauncherForActivityResult
                uri?.let {
                    val bytes = contentResolver.openInputStream(it)?.use { s -> s.readBytes() } ?: return@let
                    val name = it.lastPathSegment ?: "comprovante.pdf"
                    scope.launch { commitmentsVm.validateAndUploadEvidence("OBLIGATION", targetId, name, bytes) }
                }
            }

            val csvSaver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri: Uri? ->
                val bytes = pendingCsvBytes ?: return@rememberLauncherForActivityResult
                uri?.let {
                    contentResolver.openOutputStream(it)?.use { out -> out.write(bytes) }
                }
                pendingCsvBytes = null
            }

            val isAuthenticated = session.gate == AuthGateState.READY_AAL2 || session.gate == AuthGateState.DEMO_MODE
            LaunchedEffect(isAuthenticated, preferences.selectedPeriod) {
                if (isAuthenticated) {
                    homeVm.load(preferences.selectedPeriod)
                    txVm.load(preferences.selectedPeriod)
                    accountsVm.load()
                    commitmentsVm.load(preferences.selectedPeriod)
                    settlementVm.load(preferences.selectedPeriod)
                }
            }

            FinancasTheme {
                when {
                    session.biometricLocked -> BiometricGateScreen(
                        onRequestUnlock = {
                            if (container.biometricLockManager.canAuthenticate()) {
                                container.biometricLockManager.authenticate(
                                    activity = this@MainActivity,
                                    onSuccess = { authVm.unlockBiometric() },
                                    onError = {},
                                )
                            } else {
                                authVm.unlockBiometric()
                            }
                        },
                        onSignOut = { scope.launch { authVm.signOut() } },
                    )

                    session.gate == AuthGateState.UNAUTHENTICATED -> LoginScreen(
                        isBackendConfigured = authVm.isBackendConfigured,
                        isLoading = authUi.isLoading,
                        errorMessage = authUi.errorMessage,
                        onGoogleSignIn = {
                            val url = authVm.buildGoogleOAuthUrl()
                            CustomTabsIntent.Builder().build().launchUrl(this@MainActivity, Uri.parse(url))
                        },
                        onEmailSignIn = { email, pass -> scope.launch { authVm.signInWithEmail(email, pass) } },
                        onEnterDemoMode = { authVm.enterDemoMode() },
                    )

                    session.gate == AuthGateState.MFA_ENROLL_REQUIRED ||
                        session.gate == AuthGateState.MFA_CHALLENGE_REQUIRED -> MfaScreen(
                        isEnrollment = session.gate == AuthGateState.MFA_ENROLL_REQUIRED,
                        enrollment = authUi.enrollment,
                        isLoading = authUi.isLoading,
                        errorMessage = authUi.errorMessage,
                        onVerifyCode = { code -> scope.launch { authVm.verifyTotp(code) } },
                        onStartEnroll = { scope.launch { authVm.startTotpEnroll() } },
                        onSignOut = { scope.launch { authVm.signOut() } },
                    )

                    session.gate == AuthGateState.ONBOARDING_REQUIRED -> OnboardingScreen(
                        initialHouseholdName = session.householdName,
                        isLoading = authUi.isLoading,
                        errorMessage = authUi.errorMessage,
                        onComplete = { name, accepted -> scope.launch { authVm.completeOnboarding(name, accepted) } },
                        onSignOut = { scope.launch { authVm.signOut() } },
                    )

                    showSettings -> {
                        val settingsState by settlementVm.uiState.collectAsState()
                        SettingsScreen(
                            householdName = session.householdName,
                            state = settingsState,
                            preferences = preferences,
                            onToggleBiometric = { scope.launch { settlementVm.setBiometricEnabled(it) } },
                            onToggleFlagSecure = { scope.launch { settlementVm.setFlagSecureEnabled(it) } },
                            onSignOut = {
                                showSettings = false
                                scope.launch { authVm.signOut() }
                            },
                            onBack = { showSettings = false },
                        )
                    }

                    else -> {
                        val periodLabel = CivilDateMath.formatPeriod(preferences.selectedPeriod)
                        FinancasAppShell(
                            currentDestination = currentDestination,
                            preferences = preferences,
                            isDemoMode = session.gate == AuthGateState.DEMO_MODE,
                            onSelectDestination = { currentDestination = it },
                            onPreviousMonth = { scope.launch { container.preferences.setSelectedPeriod(preferences.selectedPeriod.minusMonths(1)) } },
                            onNextMonth = { scope.launch { container.preferences.setSelectedPeriod(preferences.selectedPeriod.plusMonths(1)) } },
                            onTogglePrivacy = { scope.launch { container.preferences.setPrivacyHidden(!preferences.privacyHidden) } },
                            onCyclePerspective = {
                                val entries = FinancialPerspective.entries
                                val next = entries[(entries.indexOf(preferences.perspective) + 1) % entries.size]
                                scope.launch { container.preferences.setPerspective(next) }
                            },
                            onOpenSettings = { showSettings = true },
                            onQuickAdd = { showManualSheet = true },
                        ) { innerPadding ->
                            Box(modifier = Modifier.padding(innerPadding)) {
                                when (currentDestination) {
                                    AppDestination.HOME -> {
                                        val homeState by homeVm.uiState.collectAsState()
                                        HomeScreen(
                                            state = homeState,
                                            periodLabel = periodLabel,
                                            privacyHidden = preferences.privacyHidden,
                                            onRetry = { scope.launch { homeVm.load(preferences.selectedPeriod) } },
                                            onOpenReconciliation = { currentDestination = AppDestination.COMMITMENTS },
                                            onOpenSettlement = { currentDestination = AppDestination.SETTLEMENT },
                                            onOpenDebts = { currentDestination = AppDestination.COMMITMENTS },
                                            onCategoryDrillDown = { currentDestination = AppDestination.TRANSACTIONS },
                                        )
                                    }

                                    AppDestination.TRANSACTIONS -> {
                                        val txState by txVm.uiState.collectAsState()
                                        TransactionsScreen(
                                            state = txState,
                                            privacyHidden = preferences.privacyHidden,
                                            onSelectTab = txVm::selectTab,
                                            onSearchChange = txVm::updateSearch,
                                            onToggleOnlyPending = txVm::toggleOnlyPending,
                                            onToggleSelect = txVm::toggleSelection,
                                            onClassifyBatch = { mode, catId, reason ->
                                                scope.launch { txVm.classifySelectedBatch(mode, catId, reason) }
                                            },
                                            onUpdateRuleName = txVm::updateRuleDraftName,
                                            onUpdateRuleMode = txVm::updateRuleDraftMode,
                                            onSaveRule = { reason -> scope.launch { txVm.saveRuleDraft(null, 0, reason) } },
                                            onMarkDistinct = { dup, reason -> scope.launch { txVm.markDuplicateDistinct(dup, reason) } },
                                            onPickStatementFile = { statementPicker.launch(arrayOf("*/*")) },
                                            onCommitStatement = { accId, ver, reason ->
                                                scope.launch { txVm.previewAndCommitStatement(accId, ver, reason) }
                                            },
                                            onRefresh = { scope.launch { txVm.load(preferences.selectedPeriod) } },
                                        )
                                    }

                                    AppDestination.ACCOUNTS -> {
                                        val accState by accountsVm.uiState.collectAsState()
                                        AccountsScreen(
                                            state = accState,
                                            privacyHidden = preferences.privacyHidden,
                                            onSelectTab = accountsVm::selectTab,
                                            onRefresh = { scope.launch { accountsVm.load() } },
                                            onCreateAccount = { name, type, own, bal, reason ->
                                                scope.launch { accountsVm.createAccount(name, type, own, bal, reason) }
                                            },
                                            onPayBillPreview = { bill, dist, reason ->
                                                scope.launch { accountsVm.previewAndPayBill(bill, dist, reason) }
                                            },
                                        )
                                    }

                                    AppDestination.COMMITMENTS -> {
                                        val commState by commitmentsVm.uiState.collectAsState()
                                        CommitmentsScreen(
                                            state = commState,
                                            privacyHidden = preferences.privacyHidden,
                                            onSelectTab = commitmentsVm::selectTab,
                                            onToggleCalendarView = commitmentsVm::toggleCalendarView,
                                            onLoadCandidates = { id -> scope.launch { commitmentsVm.loadCandidates(id) } },
                                            onPickEvidenceFile = { id ->
                                                pendingEvidenceObligationId = id
                                                evidencePicker.launch(arrayOf("application/pdf", "image/jpeg", "image/png"))
                                            },
                                            onRefresh = { scope.launch { commitmentsVm.load(preferences.selectedPeriod) } },
                                        )
                                    }

                                    AppDestination.SETTLEMENT -> {
                                        val setState by settlementVm.uiState.collectAsState()
                                        SettlementAndReportsScreen(
                                            state = setState,
                                            periodLabel = periodLabel,
                                            privacyHidden = preferences.privacyHidden,
                                            onSelectTab = settlementVm::selectTab,
                                            onExportCsv = { dataset ->
                                                scope.launch {
                                                    val bytes = settlementVm.exportCsv(dataset, preferences.selectedPeriod)
                                                    if (bytes != null) {
                                                        pendingCsvBytes = bytes
                                                        csvSaver.launch("financas-${dataset}-${preferences.selectedPeriod}.csv")
                                                    }
                                                }
                                            },
                                            onClosePeriod = { reason -> scope.launch { settlementVm.closePeriod(preferences.selectedPeriod, reason) } },
                                            onRefresh = { scope.launch { settlementVm.load(preferences.selectedPeriod) } },
                                        )
                                    }
                                }
                            }
                        }

                        if (showManualSheet) {
                            val txState by txVm.uiState.collectAsState()
                            ManualTransactionSheet(
                                accounts = txState.accounts,
                                isSubmitting = txState.isSubmitting,
                                errorMessage = txState.formError,
                                onSubmit = { draft ->
                                    scope.launch {
                                        txVm.submitManualEntry(draft)
                                        if (txVm.uiState.value.formError == null) {
                                            showManualSheet = false
                                            txVm.load(preferences.selectedPeriod)
                                        }
                                    }
                                },
                                onDismiss = { showManualSheet = false },
                            )
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleAuthIntent(intent, (application as FinancasApplication).container)
    }

    private fun handleAuthIntent(intent: Intent?, container: com.financasdocasal.app.di.AppContainer) {
        val data = intent?.data ?: return
        if (data.scheme == "financasdocasal" && data.host == "auth") {
            val fragment = data.fragment.orEmpty()
            val params = fragment.split("&").mapNotNull { part ->
                val idx = part.indexOf('=')
                if (idx > 0) part.substring(0, idx) to Uri.decode(part.substring(idx + 1)) else null
            }.toMap()
            val access = params["access_token"] ?: return
            val refresh = params["refresh_token"].orEmpty()
            container.authRepository.handleOAuthCallback(
                accessToken = access,
                refreshToken = refresh,
                userId = params["user_id"].orEmpty(),
                hasVerifiedFactor = true,
            )
        }
    }
}
