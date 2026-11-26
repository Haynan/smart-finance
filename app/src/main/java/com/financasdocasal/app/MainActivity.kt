package com.financasdocasal.app

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.financasdocasal.app.data.preferences.FinancialPerspective
import com.financasdocasal.app.data.preferences.UserPreferences
import com.financasdocasal.app.data.repository.AuthGateState
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.importexport.CsvParser
import com.financasdocasal.app.domain.importexport.EvidenceValidator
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream

class MainActivity : FragmentActivity() {

    private lateinit var authVm: AuthViewModel
    private lateinit var homeVm: HomeViewModel
    private lateinit var txVm: TransactionsViewModel
    private lateinit var accountsVm: AccountsViewModel
    private lateinit var commitmentsVm: CommitmentsViewModel
    private lateinit var settlementVm: SettlementReportsViewModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val container = (application as FinancasApplication).container
        val vmProvider = ViewModelProvider(this, container.viewModelFactory)
        authVm = vmProvider[AuthViewModel::class.java]
        homeVm = vmProvider[HomeViewModel::class.java]
        txVm = vmProvider[TransactionsViewModel::class.java]
        accountsVm = vmProvider[AccountsViewModel::class.java]
        commitmentsVm = vmProvider[CommitmentsViewModel::class.java]
        settlementVm = vmProvider[SettlementReportsViewModel::class.java]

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

            // Bloqueio biométrico ao ir para segundo plano (ON_STOP)
            val lifecycleOwner = LocalLifecycleOwner.current
            DisposableEffect(lifecycleOwner, preferences.biometricEnabled) {
                val observer = LifecycleEventObserver { _, event ->
                    if (event == Lifecycle.Event.ON_STOP && preferences.biometricEnabled) {
                        container.authRepository.lockForBiometric()
                    }
                }
                lifecycleOwner.lifecycle.addObserver(observer)
                onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
            }

            // Cold-start seguro: aguarda DataStore emitir preferências reais antes de restaurar sessão + revalida membership
            LaunchedEffect(Unit) {
                val realPrefs = container.preferences.preferences.first()
                val restored = container.authRepository.restorePersistedSession(
                    requireBiometricLock = realPrefs.biometricEnabled,
                )
                if (restored && container.authRepository.sessionState.value.gate == AuthGateState.READY_AAL2) {
                    container.authRepository.refreshMembershipGate()
                }
            }

            val session by authVm.sessionState.collectAsState()
            val authUi by authVm.uiState.collectAsState()
            var currentDestination by remember { mutableStateOf(AppDestination.HOME) }
            var showSettings by remember { mutableStateOf(false) }
            var showManualSheet by remember { mutableStateOf(false) }
            var pendingEvidenceObligationId by remember { mutableStateOf<String?>(null) }
            var pendingCsvBytes by remember { mutableStateOf<ByteArray?>(null) }

            // Limpeza integral de caches e estado transitório em qualquer signOut (manual ou HTTP 401)
            DisposableEffect(container.authRepository) {
                val wipeListener: () -> Unit = {
                    homeVm.clearInMemoryState()
                    txVm.clearInMemoryState()
                    accountsVm.clearInMemoryState()
                    commitmentsVm.clearInMemoryState()
                    settlementVm.clearInMemoryState()
                    pendingCsvBytes = null
                    pendingEvidenceObligationId = null
                    showManualSheet = false
                    showSettings = false
                    currentDestination = AppDestination.HOME
                    scope.launch { container.preferences.resetSensitiveState() }
                }
                container.authRepository.addOnSessionWipedListener(wipeListener)
                onDispose { }
            }

            val statementPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
                uri?.let {
                    val name = resolveDisplayName(contentResolver, it, "extrato.csv")
                    val bytes = readBytesBounded(contentResolver, it, CsvParser.MAX_FILE_BYTES)
                    if (bytes == null) {
                        txVm.parseLocalStatement(name, ByteArray(CsvParser.MAX_FILE_BYTES + 1))
                    } else {
                        txVm.parseLocalStatement(name, bytes)
                    }
                }
            }

            val evidencePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
                val targetId = pendingEvidenceObligationId ?: return@rememberLauncherForActivityResult
                uri?.let {
                    val name = resolveDisplayName(contentResolver, it, "comprovante.pdf")
                    val bytes = readBytesBounded(contentResolver, it, EvidenceValidator.MAX_EVIDENCE_BYTES)
                    scope.launch {
                        if (bytes == null) {
                            commitmentsVm.validateAndUploadEvidence(
                                "OBLIGATION",
                                targetId,
                                name,
                                ByteArray(EvidenceValidator.MAX_EVIDENCE_BYTES + 1),
                            )
                        } else {
                            commitmentsVm.validateAndUploadEvidence("OBLIGATION", targetId, name, bytes)
                        }
                    }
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
                        errorMessage = authUi.errorMessage,
                        onRequestUnlock = {
                            if (container.biometricLockManager.canAuthenticate()) {
                                container.biometricLockManager.authenticate(
                                    activity = this@MainActivity,
                                    onSuccess = { authVm.unlockBiometric() },
                                    onError = { msg -> authVm.setErrorMessage(msg) },
                                )
                            } else {
                                // Fail closed: nunca desbloqueia sem autenticação do dispositivo
                                authVm.setErrorMessage(
                                    "Configure um PIN, senha ou biometria nas configurações do Android para desbloquear, ou encerre a sessão.",
                                )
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
                            onUpdateIncome = { inc, amountRaw, confirmed, reason, onSuccess ->
                                scope.launch {
                                    if (settlementVm.updateIncome(inc, preferences.selectedPeriod, amountRaw, confirmed, reason)) {
                                        onSuccess()
                                    }
                                }
                            },
                            onCreateCategory = { name, kind, reason, onSuccess ->
                                scope.launch {
                                    if (settlementVm.createCategory(name, kind, reason, preferences.selectedPeriod)) {
                                        onSuccess()
                                    }
                                }
                            },
                            onToggleCategoryArchived = { cat, reason ->
                                scope.launch { settlementVm.toggleCategoryArchived(cat, reason, preferences.selectedPeriod) }
                            },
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
                                            onRequestBatchPreview = { mode, catId ->
                                                scope.launch { txVm.loadBatchClassificationPreview(mode, catId) }
                                            },
                                            onClassifyBatch = { mode, catId, reason, onSuccess ->
                                                scope.launch {
                                                    if (txVm.classifySelectedBatch(mode, catId, reason)) {
                                                        onSuccess()
                                                        txVm.load(preferences.selectedPeriod)
                                                    }
                                                }
                                            },
                                            onUpdateRuleName = txVm::updateRuleDraftName,
                                            onUpdateRuleMode = txVm::updateRuleDraftMode,
                                            onSaveRule = { reason -> scope.launch { txVm.saveRuleDraft(null, 0, reason) } },
                                            onMarkDistinct = { dup, reason -> scope.launch { txVm.markDuplicateDistinct(dup, reason) } },
                                            onPickStatementFile = { statementPicker.launch(arrayOf("*/*")) },
                                            onPreviewStatement = { accId, ver ->
                                                scope.launch { txVm.requestStatementServerPreview(accId, ver) }
                                            },
                                            onCommitStatement = { accId, ver, reason ->
                                                scope.launch {
                                                    if (txVm.previewAndCommitStatement(accId, ver, reason)) {
                                                        txVm.load(preferences.selectedPeriod)
                                                    }
                                                }
                                            },
                                            onUndoImportBatch = { batch, reason ->
                                                scope.launch {
                                                    if (txVm.undoImportBatch(batch, reason)) {
                                                        txVm.load(preferences.selectedPeriod)
                                                    }
                                                }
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
                                            onCreateAccount = { name, type, own, bal, reason, onSuccess ->
                                                scope.launch {
                                                    if (accountsVm.createAccount(name, type, own, bal, reason)) {
                                                        onSuccess()
                                                    }
                                                }
                                            },
                                            onLoadBillPreview = { bill, dist ->
                                                scope.launch { accountsVm.loadBillPaymentPreview(bill, dist) }
                                            },
                                            onPayBillPreview = { bill, dist, reason, onSuccess ->
                                                scope.launch {
                                                    if (accountsVm.previewAndPayBill(bill, dist, reason)) {
                                                        onSuccess()
                                                        accountsVm.load()
                                                    }
                                                }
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
                                            onPreviewReconciliation = { target, cand ->
                                                scope.launch { commitmentsVm.loadReconciliationPreview(target, cand) }
                                            },
                                            onConfirmReconciliation = { target, cand, reason, onSuccess ->
                                                scope.launch {
                                                    if (commitmentsVm.confirmReconciliation(target, cand, reason)) {
                                                        onSuccess()
                                                        commitmentsVm.load(preferences.selectedPeriod)
                                                    }
                                                }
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
                                            onClosePeriod = { reason, onSuccess ->
                                                scope.launch {
                                                    if (settlementVm.closePeriod(preferences.selectedPeriod, reason)) {
                                                        onSuccess()
                                                        settlementVm.load(preferences.selectedPeriod)
                                                    }
                                                }
                                            },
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
                                errorMessage = txState.formError ?: txState.versionConflictMessage,
                                onSubmit = { draft ->
                                    scope.launch {
                                        if (txVm.submitManualEntry(draft)) {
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
            val code = data.getQueryParameter("code")
            val state = data.getQueryParameter("state")
            if (!code.isNullOrBlank()) {
                lifecycleScope.launch {
                    authVm.exchangeOAuthCode(code, state)
                }
                return
            }
            val fragment = data.fragment.orEmpty()
            val params = fragment.split("&").mapNotNull { part ->
                val idx = part.indexOf('=')
                if (idx > 0) part.substring(0, idx) to Uri.decode(part.substring(idx + 1)) else null
            }.toMap()
            val access = params["access_token"] ?: return
            val refresh = params["refresh_token"].orEmpty()
            lifecycleScope.launch {
                container.authRepository.resolveFactorsForCallback(
                    accessToken = access,
                    refreshToken = refresh,
                    userId = params["user_id"].orEmpty(),
                )
            }
        }
    }

    private fun resolveDisplayName(resolver: ContentResolver, uri: Uri, fallback: String): String {
        runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0 && cursor.moveToFirst()) {
                    val name = cursor.getString(idx)
                    if (!name.isNullOrBlank()) return name
                }
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { fallback } ?: fallback
    }

    /**
     * Leitura limitada para evitar OOM ao abrir arquivos grandes via SAF.
     * Retorna null se o fluxo exceder maxBytes.
     */
    private fun readBytesBounded(resolver: ContentResolver, uri: Uri, maxBytes: Int): ByteArray? {
        return resolver.openInputStream(uri)?.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                total += read
                if (total > maxBytes) return null
                out.write(buf, 0, read)
            }
            out.toByteArray()
        }
    }
}
