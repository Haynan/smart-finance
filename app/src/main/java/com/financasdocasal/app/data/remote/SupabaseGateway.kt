package com.financasdocasal.app.data.remote

import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsBytes
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.serializer
import java.io.IOException
import java.util.UUID

interface RemoteGateway {
    suspend fun <T> rpcRaw(
        name: String,
        params: JsonObject,
        deserializer: KSerializer<T>,
    ): CommandResult<T>

    suspend fun <T> selectViewRaw(
        viewName: String,
        queryParams: Map<String, String> = emptyMap(),
        limit: Int = 50,
        offset: Int = 0,
        deserializer: KSerializer<List<T>>,
    ): CommandResult<List<T>>

    suspend fun <T> invokeFunctionRaw(
        functionName: String,
        body: JsonObject,
        deserializer: KSerializer<T>,
    ): CommandResult<T>

    suspend fun invokeFunctionBytes(
        functionName: String,
        body: JsonObject,
    ): CommandResult<ByteArray>

    suspend fun uploadBinaryPut(
        uploadUrl: String,
        mimeType: String,
        bytes: ByteArray,
    ): CommandResult<Unit>
}

suspend inline fun <reified T> RemoteGateway.rpc(
    name: String,
    params: JsonObject,
): CommandResult<T> = rpcRaw(name, params, SupabaseClientFactory.strictJson.serializersModule.serializer())

suspend inline fun <reified T> RemoteGateway.selectView(
    viewName: String,
    queryParams: Map<String, String> = emptyMap(),
    limit: Int = 50,
    offset: Int = 0,
): CommandResult<List<T>> = selectViewRaw(
    viewName = viewName,
    queryParams = queryParams,
    limit = limit,
    offset = offset,
    deserializer = SupabaseClientFactory.strictJson.serializersModule.serializer(),
)

suspend inline fun <reified T> RemoteGateway.invokeFunction(
    functionName: String,
    body: JsonObject,
): CommandResult<T> = invokeFunctionRaw(
    functionName = functionName,
    body = body,
    deserializer = SupabaseClientFactory.strictJson.serializersModule.serializer(),
)

class SupabaseGateway(
    private val baseUrl: String,
    private val publishableKey: String,
    private val httpClient: HttpClient,
    private val accessTokenProvider: () -> String?,
    private val onMfaRequired: () -> Unit = {},
    private val onAuthRequired: () -> Unit = {},
    private val json: Json = SupabaseClientFactory.strictJson,
) : RemoteGateway {

    override suspend fun <T> rpcRaw(
        name: String,
        params: JsonObject,
        deserializer: KSerializer<T>,
    ): CommandResult<T> {
        if (baseUrl.isBlank()) {
            return CommandResult.Failure(CommandErrorCode.OFFLINE, "Configure SUPABASE_URL em local.properties.")
        }
        return try {
            val response = httpClient.post("${baseUrl.trimEnd('/')}/rest/v1/rpc/$name") {
                applySupabaseHeaders()
                contentType(ContentType.Application.Json)
                setBody(params.toString())
            }
            parseCommandEnvelope(response.status.value, response.bodyAsText(), deserializer)
        } catch (_: IOException) {
            CommandResult.Failure(
                code = CommandErrorCode.OFFLINE,
                message = "Sem conexão com o servidor. Nenhum dado foi gravado.",
            )
        } catch (_: Exception) {
            CommandResult.Failure(
                code = CommandErrorCode.PROVIDER_UNAVAILABLE,
                message = "Não foi possível concluir a operação. Tente novamente.",
            )
        }
    }

    override suspend fun <T> selectViewRaw(
        viewName: String,
        queryParams: Map<String, String>,
        limit: Int,
        offset: Int,
        deserializer: KSerializer<List<T>>,
    ): CommandResult<List<T>> {
        if (baseUrl.isBlank()) {
            return CommandResult.Failure(CommandErrorCode.OFFLINE, "Configure SUPABASE_URL em local.properties.")
        }
        return try {
            val response = httpClient.get("${baseUrl.trimEnd('/')}/rest/v1/$viewName") {
                applySupabaseHeaders()
                parameter("select", "*")
                parameter("limit", limit)
                parameter("offset", offset)
                queryParams.forEach { (k, v) -> parameter(k, v) }
            }
            val text = response.bodyAsText()
            when (response.status.value) {
                in 200..299 -> {
                    val items = json.decodeFromString(deserializer, text)
                    CommandResult.Ok(items)
                }
                401 -> {
                    onAuthRequired()
                    CommandResult.Failure(CommandErrorCode.AUTH_REQUIRED, "Sessão expirada. Entre novamente.")
                }
                403 -> parseCommandEnvelope(response.status.value, text, deserializer)
                else -> parseCommandEnvelope(response.status.value, text, deserializer)
            }
        } catch (_: IOException) {
            CommandResult.Failure(
                code = CommandErrorCode.OFFLINE,
                message = "Sem conexão com o servidor. Verifique sua internet.",
            )
        } catch (_: Exception) {
            CommandResult.Failure(
                code = CommandErrorCode.PROVIDER_UNAVAILABLE,
                message = "Não foi possível carregar os dados agora.",
            )
        }
    }

    override suspend fun <T> invokeFunctionRaw(
        functionName: String,
        body: JsonObject,
        deserializer: KSerializer<T>,
    ): CommandResult<T> {
        if (baseUrl.isBlank()) {
            return CommandResult.Failure(CommandErrorCode.OFFLINE, "Configure SUPABASE_URL em local.properties.")
        }
        return try {
            val response = httpClient.post("${baseUrl.trimEnd('/')}/functions/v1/$functionName") {
                applySupabaseHeaders()
                contentType(ContentType.Application.Json)
                setBody(body.toString())
            }
            parseCommandEnvelope(response.status.value, response.bodyAsText(), deserializer)
        } catch (_: IOException) {
            CommandResult.Failure(
                code = CommandErrorCode.OFFLINE,
                message = "Sem conexão com o serviço de backend.",
            )
        } catch (_: Exception) {
            CommandResult.Failure(
                code = CommandErrorCode.PROVIDER_UNAVAILABLE,
                message = "Serviço temporariamente indisponível.",
            )
        }
    }

    override suspend fun invokeFunctionBytes(
        functionName: String,
        body: JsonObject,
    ): CommandResult<ByteArray> {
        if (baseUrl.isBlank()) {
            return CommandResult.Failure(CommandErrorCode.OFFLINE, "Configure SUPABASE_URL em local.properties.")
        }
        return try {
            val response = httpClient.post("${baseUrl.trimEnd('/')}/functions/v1/$functionName") {
                applySupabaseHeaders()
                contentType(ContentType.Application.Json)
                setBody(body.toString())
            }
            if (response.status.value in 200..299) {
                CommandResult.Ok(response.bodyAsBytes())
            } else {
                parseCommandEnvelope(response.status.value, response.bodyAsText(), serializer<JsonElement>())
                    .let { res ->
                        if (res is CommandResult.Failure) res
                        else CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Falha ao baixar arquivo.")
                    }
            }
        } catch (_: IOException) {
            CommandResult.Failure(CommandErrorCode.OFFLINE, "Sem conexão para baixar o comprovante.")
        } catch (_: Exception) {
            CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Não foi possível baixar o comprovante.")
        }
    }

    override suspend fun uploadBinaryPut(
        uploadUrl: String,
        mimeType: String,
        bytes: ByteArray,
    ): CommandResult<Unit> {
        if (uploadUrl.isBlank()) {
            return CommandResult.Failure(CommandErrorCode.VALIDATION_ERROR, "URL de envio ausente.")
        }
        return try {
            val response = httpClient.put(uploadUrl) {
                header(HttpHeaders.ContentType, mimeType)
                setBody(bytes)
            }
            if (response.status.value in 200..299) {
                CommandResult.Ok(Unit)
            } else {
                CommandResult.Failure(
                    CommandErrorCode.PROVIDER_UNAVAILABLE,
                    "Falha ao enviar arquivo ao armazenamento (HTTP ${response.status.value}).",
                )
            }
        } catch (_: IOException) {
            CommandResult.Failure(CommandErrorCode.OFFLINE, "Sem conexão para enviar o comprovante.")
        } catch (_: Exception) {
            CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Não foi possível enviar o comprovante.")
        }
    }

    private fun io.ktor.client.request.HttpRequestBuilder.applySupabaseHeaders() {
        header("apikey", publishableKey)
        accessTokenProvider()?.takeIf { it.isNotBlank() }?.let { token ->
            header(HttpHeaders.Authorization, "Bearer $token")
        }
    }

    private fun <T> parseCommandEnvelope(
        httpStatus: Int,
        bodyText: String,
        deserializer: KSerializer<T>,
    ): CommandResult<T> {
        // HTTP 204 / resposta 2xx vazia (ex.: RPC void accept_shared_policy)
        if (httpStatus in 200..299 && bodyText.isBlank()) {
            return runCatching {
                CommandResult.Ok(json.decodeFromJsonElement(deserializer, JsonObject(emptyMap())))
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta vazia inesperada do servidor.")
            }
        }

        val element = runCatching { json.parseToJsonElement(bodyText) }.getOrNull()
        val obj = element as? JsonObject
        val okFlag = obj?.get("ok")?.jsonPrimitive?.booleanOrNull

        if (okFlag == true) {
            val dataEl = obj["data"] ?: JsonObject(emptyMap())
            val parsedData = json.decodeFromJsonElement(deserializer, dataEl)
            val version = obj["version"]?.jsonPrimitive?.intOrNull ?: 1
            val corrId = obj["correlationId"]?.jsonPrimitive?.contentOrNull ?: UUID.randomUUID().toString()
            return CommandResult.Ok(parsedData, version, corrId)
        }

        if (okFlag == false) {
            val rawCode = obj["code"]?.jsonPrimitive?.contentOrNull ?: "PROVIDER_UNAVAILABLE"
            val errorCode = CommandErrorCode.entries.firstOrNull { it.name == rawCode }
                ?: CommandErrorCode.PROVIDER_UNAVAILABLE
            if (errorCode == CommandErrorCode.MFA_REQUIRED) onMfaRequired()
            if (errorCode == CommandErrorCode.AUTH_REQUIRED) onAuthRequired()
            val message = obj["message"]?.jsonPrimitive?.contentOrNull ?: "Não foi possível concluir a operação."
            val corrId = obj["correlationId"]?.jsonPrimitive?.contentOrNull ?: UUID.randomUUID().toString()
            val retry = obj["retryAfterSeconds"]?.jsonPrimitive?.intOrNull
            return CommandResult.Failure(errorCode, message, corrId, retry)
        }

        if (httpStatus in 200..299 && element != null) {
            return runCatching {
                CommandResult.Ok(json.decodeFromJsonElement(deserializer, element))
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inesperada do servidor.")
            }
        }

        val postgrestMsg = obj?.get("message")?.jsonPrimitive?.contentOrNull.orEmpty()
        val postgrestCode = obj?.get("code")?.jsonPrimitive?.contentOrNull.orEmpty()
        val fallbackCode = when (httpStatus) {
            401 -> {
                onAuthRequired()
                CommandErrorCode.AUTH_REQUIRED
            }
            403 -> {
                val isExplicitMfa = postgrestCode == "MFA_REQUIRED" ||
                    postgrestMsg.contains("MFA_REQUIRED", ignoreCase = true) ||
                    postgrestMsg.contains("aal2", ignoreCase = true)
                if (isExplicitMfa) {
                    onMfaRequired()
                    CommandErrorCode.MFA_REQUIRED
                } else {
                    CommandErrorCode.FORBIDDEN
                }
            }
            409 -> CommandErrorCode.VERSION_CONFLICT
            429 -> CommandErrorCode.RATE_LIMITED
            else -> CommandErrorCode.PROVIDER_UNAVAILABLE
        }
        val msg = postgrestMsg.ifBlank { "Não foi possível concluir (HTTP $httpStatus)." }
        return CommandResult.Failure(fallbackCode, msg)
    }
}
