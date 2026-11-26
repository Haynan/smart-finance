package com.financasdocasal.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BuildConfigContractTest {

    @Test
    fun buildConfigMustNeverExposePrivilegedSecrets() {
        val fieldNames = BuildConfig::class.java.declaredFields.map { it.name.uppercase() }
        val forbidden = listOf("SERVICE_ROLE", "PLUGGY", "SECRET", "PASSWORD", "TOTP")
        forbidden.forEach { keyword ->
            assertFalse(
                "BuildConfig expôs campo proibido contendo '$keyword': $fieldNames",
                fieldNames.any { it.contains(keyword) },
            )
        }
    }

    @Test
    fun buildConfigDeclaresPublicSupabaseFields() {
        val fieldNames = BuildConfig::class.java.declaredFields.map { it.name }
        assertTrue(fieldNames.contains("SUPABASE_URL"))
        assertTrue(fieldNames.contains("SUPABASE_PUBLISHABLE_KEY"))
        assertTrue(fieldNames.contains("DEMO_ALLOWED"))
    }
}
