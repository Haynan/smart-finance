package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.boolVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.intVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.longVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.str
import com.financasdocasal.app.data.remote.invokeFunction
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.importexport.ValidatedEvidence
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.model.EvidenceItemDto
import com.financasdocasal.app.domain.model.PaymentCandidateDto
import com.financasdocasal.app.domain.model.ReconciliationTargetDto
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class ReconciliationRepository(private val gateway: RemoteGateway) {

    suspend fun listTargets(period: YearMonth, page: Int = 1): CommandResult<List<ReconciliationTargetDto>> {
        val periodIso = CivilDateMath.periodToIsoDate(period)
        val res = gateway.rpc<JsonElement>(
            "list_reconciliation_targets",
            buildJsonObject {
                put("p_period", periodIso)
                put("p_page", page)
            },
        )
        return when (res) {
            is CommandResult.Ok -> runCatching {
                val rows: JsonArray = when (val el = res.data) {
                    is JsonArray -> el
                    is JsonObject -> (el["rows"] as? JsonArray) ?: JsonArray(emptyList())
                    else -> JsonArray(emptyList())
                }
                val parsed = rows.mapNotNull { item ->
                    val o = item as? JsonObject ?: return@mapNotNull null
                    val open = o.longVal("remainingCents", "openCents") ?: 0L
                    val orig = o.longVal("originalExpectedCents", "totalCents") ?: open
                    val reg = o.longVal("regularExpectedCents") ?: orig
                    val adj = o.longVal("adjustedDueCents") ?: reg
                    val paid = o.longVal("paidCents") ?: 0L
                    ReconciliationTargetDto(
                        obligationId = o.str("obligationId", "id") ?: return@mapNotNull null,
                        description = o.str("description") ?: "",
                        period = o.str("period") ?: periodIso,
                        dueDate = o.str("dueDate", "due_date") ?: periodIso,
                        originalExpectedCents = orig,
                        regularExpectedCents = reg,
                        adjustedDueCents = adj,
                        paidCents = paid,
                        remainingCents = open,
                        explanationStatus = o.str("explanationStatus", "status") ?: "OPEN",
                        version = o.intVal("version") ?: 1,
                    )
                }
                CommandResult.Ok(parsed, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida ao listar conciliações.")
            }
            is CommandResult.Failure -> res
        }
    }

    suspend fun readCandidates(
        obligationId: String,
        mode: String = "INITIAL",
        term: String? = null,
    ): CommandResult<List<PaymentCandidateDto>> {
        val res = gateway.rpc<JsonElement>(
            "read_payment_candidates",
            buildJsonObject {
                put("p_obligation_id", obligationId)
                put("p_mode", mode)
                term?.takeIf { it.isNotBlank() }?.let { put("p_term", it) }
            },
        )
        return when (res) {
            is CommandResult.Ok -> runCatching {
                val rows: JsonArray = when (val el = res.data) {
                    is JsonArray -> el
                    is JsonObject -> (el["rows"] as? JsonArray) ?: JsonArray(emptyList())
                    else -> JsonArray(emptyList())
                }
                val parsed = rows.mapNotNull { item ->
                    val o = item as? JsonObject ?: return@mapNotNull null
                    val reasonsArr = o["reasons"] as? JsonArray
                    PaymentCandidateDto(
                        transactionId = o.str("transactionId", "id") ?: return@mapNotNull null,
                        accountName = o.str("accountName", "account_name") ?: "",
                        civilDate = o.str("civilDate", "date", "civil_date") ?: "",
                        description = o.str("description") ?: "",
                        cents = o.longVal("cents", "availableCents") ?: 0L,
                        status = o.str("status") ?: "POSTED",
                        score = o.intVal("score") ?: 0,
                        label = o.str("label") ?: "Conferir correspondência",
                        reasons = reasonsArr?.mapNotNull { it.jsonPrimitive.contentOrNull } ?: emptyList(),
                        eligible = o.boolVal("eligible") ?: true,
                    )
                }
                CommandResult.Ok(parsed, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida ao listar candidatos.")
            }
            is CommandResult.Failure -> res
        }
    }

    suspend fun previewReconciliation(payload: JsonObject): CommandResult<JsonObject> =
        gateway.rpc("preview_bank_reconciliation", buildJsonObject { put("p_payload", payload) })

    suspend fun recordReconciliation(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_bank_reconciliation",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun recordDifference(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_bank_difference",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun reverseReconciliation(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_bank_reconciliation_reversal",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun listEvidence(targetKind: String, targetId: String): CommandResult<List<EvidenceItemDto>> {
        val res = gateway.rpc<JsonElement>(
            "list_financial_evidence",
            buildJsonObject {
                put("p_target_kind", targetKind)
                put("p_target_id", targetId)
            },
        )
        return when (res) {
            is CommandResult.Ok -> runCatching {
                CommandResult.Ok(SupabaseJsonHelpers.decodeRowsOrArray(res.data, EvidenceItemDto.serializer()), res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida ao listar comprovantes.")
            }
            is CommandResult.Failure -> res
        }
    }

    /**
     * Fluxo completo em 3 etapas da Edge Function evidence-gateway:
     * 1) PREPARE (reserva + URL assinada), 2) HTTP PUT dos bytes, 3) CONFIRM (finalize_financial_evidence).
     */
    suspend fun uploadEvidence(
        targetKind: String,
        targetId: String,
        evidence: ValidatedEvidence,
        bytes: ByteArray,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> {
        val prep = prepareEvidenceUpload(targetKind, targetId, evidence, key)
        if (prep is CommandResult.Failure) return prep
        val prepData = (prep as CommandResult.Ok).data
        val uploadUrl = prepData["uploadUrl"]?.jsonPrimitive?.contentOrNull
            ?: prepData["signedUrl"]?.jsonPrimitive?.contentOrNull
        val evidenceId = prepData["id"]?.jsonPrimitive?.contentOrNull
            ?: prepData["evidenceId"]?.jsonPrimitive?.contentOrNull

        if (!uploadUrl.isNullOrBlank()) {
            val putRes = gateway.uploadBinaryPut(uploadUrl, evidence.mimeType, bytes)
            if (putRes is CommandResult.Failure) return putRes
        }
        return gateway.invokeFunction(
            functionName = "evidence-gateway",
            body = buildJsonObject {
                put("action", "CONFIRM")
                evidenceId?.let { put("id", it) }
                put("sha256", evidence.sha256Hex)
                put("size", evidence.sizeBytes)
                put("version", prep.version)
                put("key", key)
            },
        )
    }

    suspend fun prepareEvidenceUpload(
        targetKind: String,
        targetId: String,
        evidence: ValidatedEvidence,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.invokeFunction(
        functionName = "evidence-gateway",
        body = buildJsonObject {
            put("action", "PREPARE")
            put("target", buildJsonObject {
                put("kind", targetKind)
                put("id", targetId)
            })
            put("name", evidence.fileName)
            put("type", evidence.mimeType)
            put("size", evidence.sizeBytes)
            put("key", key)
        },
    )

    suspend fun downloadEvidenceBytes(evidenceId: String): CommandResult<ByteArray> =
        gateway.invokeFunctionBytes(
            functionName = "evidence-gateway",
            body = buildJsonObject {
                put("action", "DOWNLOAD_TICKET")
                put("id", evidenceId)
            },
        )

    suspend fun deleteEvidence(
        evidenceId: String,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.invokeFunction(
        functionName = "evidence-gateway",
        body = buildJsonObject {
            put("action", "DELETE")
            put("id", evidenceId)
            put("version", version)
            put("key", key)
            put("confirmed", true)
            put("reason", reason.trim())
        },
    )
}
