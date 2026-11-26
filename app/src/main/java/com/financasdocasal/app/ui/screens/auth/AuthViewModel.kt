package com.financasdocasal.app.ui.screens.auth

import androidx.lifecycle.ViewModel
import com.financasdocasal.app.data.preferences.PreferencesRepository
import com.financasdocasal.app.data.repository.AuthRepository
import com.financasdocasal.app.data.repository.AuthSessionState
import com.financasdocasal.app.data.repository.HouseholdRepository
import com.financasdocasal.app.data.repository.TotpEnrollment
import com.financasdocasal.app.domain.model.CommandResult
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class AuthUiState(
    val isLoading: Boolean = false,
    val errorMessage: String? = null,
    val enrollment: TotpEnrollment? = null,
)

class AuthViewModel(
    private val authRepository: AuthRepository,
    private val preferences: PreferencesRepository,
    private val householdRepository: HouseholdRepository? = null,
    private val onClearCaches: () -> Unit = {},
) : ViewModel() {
    val sessionState: StateFlow<AuthSessionState> = authRepository.sessionState

    private val _uiState = MutableStateFlow(AuthUiState())
    val uiState: StateFlow<AuthUiState> = _uiState.asStateFlow()

    val isBackendConfigured: Boolean
        get() = authRepository.isBackendConfigured

    fun buildGoogleOAuthUrl(): String = authRepository.buildGoogleOAuthUrl()

    fun setErrorMessage(message: String?) {
        _uiState.value = _uiState.value.copy(errorMessage = message)
    }

    suspend fun exchangeOAuthCode(code: String, state: String?) {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null)
        when (val res = authRepository.exchangeOAuthCode(code, state)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(isLoading = false)
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(isLoading = false, errorMessage = res.message)
        }
    }

    suspend fun signInWithEmail(email: String, password: String) {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null)
        when (val res = authRepository.signInWithEmail(email, password)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(isLoading = false)
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(isLoading = false, errorMessage = res.message)
        }
    }

    suspend fun startTotpEnroll() {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null)
        when (val res = authRepository.enrollTotp()) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(isLoading = false, enrollment = res.data)
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(isLoading = false, errorMessage = res.message)
        }
    }

    suspend fun verifyTotp(code: String) {
        val factorId = _uiState.value.enrollment?.factorId
            ?: authRepository.sessionState.value.verifiedFactorId
        if (factorId.isNullOrBlank()) {
            _uiState.value = _uiState.value.copy(errorMessage = "Inicie o cadastro do autenticador antes de validar.")
            return
        }
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null)
        when (val res = authRepository.verifyTotp(factorId, code)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(isLoading = false, enrollment = null)
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(isLoading = false, errorMessage = res.message)
        }
    }

    suspend fun completeOnboarding(householdName: String, acceptedSharedVisibility: Boolean) {
        if (!acceptedSharedVisibility) {
            _uiState.value = _uiState.value.copy(errorMessage = "Aceite a política de visibilidade compartilhada para continuar.")
            return
        }
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null)
        val version = authRepository.sessionState.value.membershipVersion
        val repo = householdRepository
        if (repo != null) {
            val policyRes = repo.acceptSharedPolicy(version)
            if (policyRes is CommandResult.Failure) {
                _uiState.value = _uiState.value.copy(isLoading = false, errorMessage = policyRes.message)
                return
            }
            val saveRes = repo.saveOnboarding(householdName = householdName.ifBlank { "Finanças do Casal" })
            if (saveRes is CommandResult.Failure) {
                _uiState.value = _uiState.value.copy(isLoading = false, errorMessage = saveRes.message)
                return
            }
        }
        authRepository.markOnboardingComplete(householdName)
        _uiState.value = _uiState.value.copy(isLoading = false)
    }

    fun enterDemoMode() {
        _uiState.value = AuthUiState()
        authRepository.enterDemoMode()
    }

    fun unlockBiometric() {
        _uiState.value = _uiState.value.copy(errorMessage = null)
        authRepository.unlockBiometric()
    }

    suspend fun signOut() {
        preferences.resetSensitiveState()
        authRepository.signOut()
        onClearCaches()
        _uiState.value = AuthUiState()
    }
}
