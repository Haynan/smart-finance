package com.financasdocasal.app.data.preferences

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import java.time.YearMonth

enum class FinancialPerspective(val label: String) {
    COUPLE("Casal"),
    MEMBER_A("Integrante A"),
    MEMBER_B("Integrante B"),
}

data class UserPreferences(
    val privacyHidden: Boolean = false,
    val selectedPeriod: YearMonth = YearMonth.now(),
    val perspective: FinancialPerspective = FinancialPerspective.COUPLE,
    val biometricEnabled: Boolean = false,
    val flagSecureEnabled: Boolean = true,
)

interface PreferencesRepository {
    val preferences: Flow<UserPreferences>
    suspend fun setPrivacyHidden(hidden: Boolean)
    suspend fun setSelectedPeriod(period: YearMonth)
    suspend fun setPerspective(perspective: FinancialPerspective)
    suspend fun setBiometricEnabled(enabled: Boolean)
    suspend fun setFlagSecureEnabled(enabled: Boolean)
    suspend fun resetSensitiveState()
}

private val Context.financasDataStore: DataStore<Preferences> by preferencesDataStore(name = "financas_ui_prefs")

class UserPreferencesStore(private val context: Context) : PreferencesRepository {
    private val keyPrivacy = booleanPreferencesKey("privacy_hidden")
    private val keyPeriod = stringPreferencesKey("selected_period")
    private val keyPerspective = stringPreferencesKey("perspective")
    private val keyBiometric = booleanPreferencesKey("biometric_enabled")
    private val keyFlagSecure = booleanPreferencesKey("flag_secure_enabled")

    override val preferences: Flow<UserPreferences> = context.financasDataStore.data.map { prefs ->
        UserPreferences(
            privacyHidden = prefs[keyPrivacy] ?: false,
            selectedPeriod = prefs[keyPeriod]?.let { runCatching { YearMonth.parse(it) }.getOrNull() } ?: YearMonth.now(),
            perspective = prefs[keyPerspective]?.let { name ->
                FinancialPerspective.entries.firstOrNull { it.name == name }
            } ?: FinancialPerspective.COUPLE,
            biometricEnabled = prefs[keyBiometric] ?: false,
            flagSecureEnabled = prefs[keyFlagSecure] ?: true,
        )
    }

    override suspend fun setPrivacyHidden(hidden: Boolean) {
        context.financasDataStore.edit { it[keyPrivacy] = hidden }
    }

    override suspend fun setSelectedPeriod(period: YearMonth) {
        context.financasDataStore.edit { it[keyPeriod] = period.toString() }
    }

    override suspend fun setPerspective(perspective: FinancialPerspective) {
        context.financasDataStore.edit { it[keyPerspective] = perspective.name }
    }

    override suspend fun setBiometricEnabled(enabled: Boolean) {
        context.financasDataStore.edit { it[keyBiometric] = enabled }
    }

    override suspend fun setFlagSecureEnabled(enabled: Boolean) {
        context.financasDataStore.edit { it[keyFlagSecure] = enabled }
    }

    override suspend fun resetSensitiveState() {
        context.financasDataStore.edit {
            it[keyPerspective] = FinancialPerspective.COUPLE.name
        }
    }
}

class InMemoryPreferencesRepository(initial: UserPreferences = UserPreferences()) : PreferencesRepository {
    private val state = MutableStateFlow(initial)
    override val preferences: Flow<UserPreferences> = state

    override suspend fun setPrivacyHidden(hidden: Boolean) {
        state.value = state.value.copy(privacyHidden = hidden)
    }

    override suspend fun setSelectedPeriod(period: YearMonth) {
        state.value = state.value.copy(selectedPeriod = period)
    }

    override suspend fun setPerspective(perspective: FinancialPerspective) {
        state.value = state.value.copy(perspective = perspective)
    }

    override suspend fun setBiometricEnabled(enabled: Boolean) {
        state.value = state.value.copy(biometricEnabled = enabled)
    }

    override suspend fun setFlagSecureEnabled(enabled: Boolean) {
        state.value = state.value.copy(flagSecureEnabled = enabled)
    }

    override suspend fun resetSensitiveState() {
        state.value = state.value.copy(perspective = FinancialPerspective.COUPLE)
    }
}
