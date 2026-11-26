package com.financasdocasal.app.domain.model

enum class CommandErrorCode {
    AUTH_REQUIRED,
    MFA_REQUIRED,
    FORBIDDEN,
    VALIDATION_ERROR,
    VERSION_CONFLICT,
    IDEMPOTENCY_CONFLICT,
    PERIOD_CLOSED,
    ALLOCATION_EXCEEDS_BALANCE,
    PROVIDER_UNAVAILABLE,
    CONSENT_EXPIRED,
    RATE_LIMITED,
    LEASE_LOST,
    RETRY_EXHAUSTED,
    MAPPING_REQUIRED,
    CREDENTIALS_REQUIRED,
    AUTHORIZATION_REQUIRED,
    PROVIDER_REJECTED,
    QUOTA_BLOCKED,
    OFFLINE,
}

sealed interface CommandResult<out T> {
    data class Ok<T>(
        val data: T,
        val version: Int = 1,
        val correlationId: String = "",
    ) : CommandResult<T>

    data class Failure(
        val code: CommandErrorCode,
        val message: String,
        val correlationId: String = "",
        val retryAfterSeconds: Int? = null,
    ) : CommandResult<Nothing>
}
