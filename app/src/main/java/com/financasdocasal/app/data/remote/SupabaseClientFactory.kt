package com.financasdocasal.app.data.remote

import com.financasdocasal.app.BuildConfig
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.functions.Functions
import io.github.jan.supabase.postgrest.Postgrest
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.serialization.json.Json

object SupabaseClientFactory {
    val strictJson: Json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    fun isConfigured(
        url: String = BuildConfig.SUPABASE_URL,
        publishableKey: String = BuildConfig.SUPABASE_PUBLISHABLE_KEY,
    ): Boolean = url.isNotBlank() && publishableKey.isNotBlank()

    fun createHttpClient(): HttpClient = HttpClient(OkHttp) {
        install(HttpTimeout) {
            requestTimeoutMillis = 20_000
            connectTimeoutMillis = 10_000
            socketTimeoutMillis = 20_000
        }
        install(ContentNegotiation) {
            json(strictJson)
        }
    }

    /**
     * Cliente oficial supabase-kt configurado exclusivamente com URL e chave pública (anon/publishable).
     */
    fun createSupabaseClientOrNull(
        url: String = BuildConfig.SUPABASE_URL,
        publishableKey: String = BuildConfig.SUPABASE_PUBLISHABLE_KEY,
    ): SupabaseClient? {
        if (!isConfigured(url, publishableKey)) return null
        return createSupabaseClient(
            supabaseUrl = url,
            supabaseKey = publishableKey,
        ) {
            install(Auth) {
                scheme = "financasdocasal"
                host = "auth"
            }
            install(Postgrest)
            install(Functions)
        }
    }
}
