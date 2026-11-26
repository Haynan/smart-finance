package com.financasdocasal.app.security

object LogRedactor {
    private val jwtRegex = Regex("""eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+""")
    private val bearerRegex = Regex("""(?i)Bearer\s+[A-Za-z0-9._-]+""")
    private val emailRegex = Regex("""[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}""")
    private val secretPairRegex = Regex("""(?i)(totp|secret|password|apikey|token|key)\s*[:=]\s*[^\s,;"]+""")

    fun redact(input: String): String = input
        .replace(jwtRegex, "[REDACTED_JWT]")
        .replace(bearerRegex, "Bearer [REDACTED]")
        .replace(emailRegex, "[REDACTED_EMAIL]")
        .replace(secretPairRegex) { match ->
            val key = match.groupValues[1]
            "$key=[REDACTED]"
        }
}
