package com.financasdocasal.app.di

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import com.financasdocasal.app.BuildConfig
import com.financasdocasal.app.data.fixtures.DemoGateway
import com.financasdocasal.app.data.preferences.PreferencesRepository
import com.financasdocasal.app.data.preferences.UserPreferencesStore
import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.SupabaseClientFactory
import com.financasdocasal.app.data.remote.SupabaseGateway
import com.financasdocasal.app.data.repository.*
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.security.BiometricLockManager
import com.financasdocasal.app.security.KeystoreSessionStorage
import com.financasdocasal.app.ui.screens.accounts.AccountsViewModel
import com.financasdocasal.app.ui.screens.auth.AuthViewModel
import com.financasdocasal.app.ui.screens.commitments.CommitmentsViewModel
import com.financasdocasal.app.ui.screens.home.HomeViewModel
import com.financasdocasal.app.ui.screens.settlement.SettlementReportsViewModel
import com.financasdocasal.app.ui.screens.transactions.TransactionsViewModel
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonObject

/**
 * Injeção de dependência manual (Ponytail full: sem Hilt/Dagger/Koin).
 */
class AppContainer(context: Context) {
    private val appContext = context.applicationContext
    private val httpClient = SupabaseClientFactory.createHttpClient()
    private val sessionStorage = KeystoreSessionStorage(appContext)
    private val demoGateway = DemoGateway()

    val preferences: PreferencesRepository = UserPreferencesStore(appContext)
    val biometricLockManager = BiometricLockManager(appContext)

    val authRepository = AuthRepository(
        baseUrl = BuildConfig.SUPABASE_URL,
        publishableKey = BuildConfig.SUPABASE_PUBLISHABLE_KEY,
        httpClient = httpClient,
        sessionStorage = sessionStorage,
    )

    private val supabaseGateway = SupabaseGateway(
        baseUrl = BuildConfig.SUPABASE_URL,
        publishableKey = BuildConfig.SUPABASE_PUBLISHABLE_KEY,
        httpClient = httpClient,
        accessTokenProvider = { authRepository.currentAccessToken() },
        onMfaRequired = { authRepository.requireMfaChallenge() },
        onAuthRequired = { authRepository.signOut() },
    )

    /**
     * Roteia transparentemente entre o Supabase real (AAL2) e o DemoGateway somente leitura.
     */
    val gateway: RemoteGateway = object : RemoteGateway {
        private fun active(): RemoteGateway =
            if (authRepository.sessionState.value.gate == AuthGateState.DEMO_MODE) demoGateway else supabaseGateway

        override suspend fun <T> rpcRaw(name: String, params: JsonObject, deserializer: KSerializer<T>): CommandResult<T> =
            active().rpcRaw(name, params, deserializer)

        override suspend fun <T> selectViewRaw(
            viewName: String,
            queryParams: Map<String, String>,
            limit: Int,
            offset: Int,
            deserializer: KSerializer<List<T>>,
        ): CommandResult<List<T>> = active().selectViewRaw(viewName, queryParams, limit, offset, deserializer)

        override suspend fun <T> invokeFunctionRaw(
            functionName: String,
            body: JsonObject,
            deserializer: KSerializer<T>,
        ): CommandResult<T> = active().invokeFunctionRaw(functionName, body, deserializer)

        override suspend fun invokeFunctionBytes(functionName: String, body: JsonObject): CommandResult<ByteArray> =
            active().invokeFunctionBytes(functionName, body)

        override suspend fun uploadBinaryPut(uploadUrl: String, mimeType: String, bytes: ByteArray): CommandResult<Unit> =
            active().uploadBinaryPut(uploadUrl, mimeType, bytes)
    }

    val householdRepository = HouseholdRepository(gateway)
    val transactionsRepository = TransactionsRepository(gateway)
    val cardsRepository = CardsRepository(gateway)
    val recurrencesRepository = RecurrencesRepository(gateway)
    val reconciliationRepository = ReconciliationRepository(gateway)
    val debtsRepository = DebtsRepository(gateway)
    val settlementReportsRepository = SettlementReportsRepository(gateway)

    val viewModelFactory: ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = when {
            modelClass.isAssignableFrom(AuthViewModel::class.java) -> AuthViewModel(
                authRepository = authRepository,
                preferences = preferences,
                householdRepository = householdRepository,
            )
            modelClass.isAssignableFrom(HomeViewModel::class.java) -> HomeViewModel(
                settlementRepo = settlementReportsRepository,
                recurrencesRepo = recurrencesRepository,
            )
            modelClass.isAssignableFrom(TransactionsViewModel::class.java) -> TransactionsViewModel(
                transactionsRepo = transactionsRepository,
                householdRepo = householdRepository,
            )
            modelClass.isAssignableFrom(AccountsViewModel::class.java) -> AccountsViewModel(
                householdRepo = householdRepository,
                cardsRepo = cardsRepository,
                currentMemberIdProvider = { authRepository.sessionState.value.memberId },
            )
            modelClass.isAssignableFrom(CommitmentsViewModel::class.java) -> CommitmentsViewModel(
                recurrencesRepo = recurrencesRepository,
                reconciliationRepo = reconciliationRepository,
                debtsRepo = debtsRepository,
            )
            modelClass.isAssignableFrom(SettlementReportsViewModel::class.java) -> SettlementReportsViewModel(
                settlementRepo = settlementReportsRepository,
                householdRepo = householdRepository,
                preferences = preferences,
            )
            else -> throw IllegalArgumentException("ViewModel desconhecido: ${modelClass.name}")
        } as T
    }
}
