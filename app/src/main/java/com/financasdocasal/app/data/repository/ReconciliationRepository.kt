package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.invokeFunction
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.importexport.ValidatedEvidence
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.model.EvidenceItemDto
import com.financasdocasal.app.domain.model.PaymentCandidateDto
import com.financasdocasal.app.domain.model.ReconciliationTargetDto
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class ReconciliationRepository(private val gateway: RemoteGateway) {

    suspend fun listTargets(period: YearMonth, page: Int = 1): CommandResult<List<ReconciliationTargetDto>> =
        gateway.rpc(
            "list_reconciliation_targets",
            buildJsonObject {
                put("p_period", CivilDateMath.periodToIsoDate(period))
                put("p_page", page)
            },
        )

    suspend fun readCandidates(
        obligationId: String,
        mode: String = "INITIAL",
        term: String? = null,
    ): CommandResult<List<PaymentCandidateDto>> = gateway.rpc(
        "read_payment_candidates",
        buildJsonObject {
            put("p_obligation_id", obligationId)
            put("p_mode", mode)
            term?.takeIf { it.isNotBlank() }?.let { put("p_term", it) }
        },
    )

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

    suspend fun listEvidence(targetKind: String, targetId: String): CommandResult<List<EvidenceItemDto>> =
        gateway.rpc(
            "list_financial_evidence",
            buildJsonObject {
                put("p_target_kind", targetKind)
                put("p_target_id", targetId)
            },
        )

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
