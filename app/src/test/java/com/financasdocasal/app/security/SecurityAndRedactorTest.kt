package com.financasdocasal.app.security

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class SecurityAndRedactorTest {

    @Test
    fun logRedactorRemovesTokensSecretsAndEmails() {
        val raw = "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig email=casal@example.test totp=123456 secret=ABCDEF"
        val redacted = LogRedactor.redact(raw)
        assertFalse(redacted.contains("eyJhbGciOiJIUzI1NiJ9"))
        assertFalse(redacted.contains("casal@example.test"))
        assertFalse(redacted.contains("123456"))
        assertFalse(redacted.contains("ABCDEF"))
    }

    @Test
    fun inMemorySessionStorageRoundTripsAndClearsCompletelyOnLogout() {
        val storage = InMemorySessionStorage()
        storage.saveSessionJson("""{"access_token":"abc","refresh_token":"xyz"}""")
        assertEquals("""{"access_token":"abc","refresh_token":"xyz"}""", storage.loadSessionJson())
        storage.clear()
        assertNull(storage.loadSessionJson())
    }
}
