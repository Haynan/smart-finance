package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.invokeFunction
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.importexport.ParsedStatement
import com.financasdocasal.app.domain.model.*
import com.financasdocasal.app.domain.money.Cents
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class TransactionsRepository(private val gateway: RemoteGateway) {

    suspend fun listReviewTransactions(
        period: YearMonth,
        offset: Int = 0,
        limit: Int = 50,
    ): CommandResult<List<ReviewTransactionDto>> = gateway.selectView(
        viewName = "review_transactions_read",
        queryParams = mapOf(
            "period" to "eq.${CivilDateMath.periodToIsoDate(period)}",
            "order" to "civil_date.desc,id.asc",
        ),
        limit = limit,
        offset = offset,
    )

    suspend fun recordManualEntry(
        accountId: String,
        civilDate: String,
        description: String,
        cents: Cents,
        direction: String,
        economicType: String,
        categoryId: String?,
        payerId: String?,
        operatorId: String? = payerId,
        obligationId: String? = null,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> {
        val canonicalDirection = when (direction.uppercase()) {
            "DEBIT", "OUT" -> "OUT"
            "CREDIT", "IN" -> "IN"
            else -> direction.uppercase()
        }
        return gateway.rpc(
            "record_manual_entry",
            buildJsonObject {
                put("p_payload", buildJsonObject {
                    put("accountId", accountId)
                    put("date", civilDate)
                    put("description", description.trim())
                    put("cents", cents.toDtoString())
                    put("direction", canonicalDirection)
                    put("economicType", economicType)
                    put("categoryId", categoryId?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull)
                    put("payerId", payerId?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull)
                    put("operatorId", operatorId?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull)
                    put("obligationId", obligationId?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull)
                })
                put("p_version", 0)
                put("p_key", key)
                put("p_reason", reason.trim())
            },
        )
    }

    suspend fun previewClassification(payload: JsonObject): CommandResult<JsonObject> =
        gateway.rpc("preview_transaction_classification", buildJsonObject { put("p_payload", payload) })

    suspend fun classifyTransactions(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "classify_transactions",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun listRules(): CommandResult<List<ClassificationRuleDto>> =
        gateway.selectView("classification_rules_read", mapOf("order" to "priority.desc,id.asc"))

    suspend fun saveRule(
        ruleId: String?,
        name: String,
        mode: String,
        priority: Int,
        criteria: JsonObject,
        classification: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "save_classification_rule",
        buildJsonObject {
            ruleId?.let { put("p_id", it) }
            put("p_payload", buildJsonObject {
                put("name", name.trim())
                put("mode", mode)
                put("priority", priority)
                put("criteria", criteria)
                put("classification", classification)
            })
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun setRuleActive(
        ruleId: String,
        active: Boolean,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "set_classification_rule_active",
        buildJsonObject {
            put("p_id", ruleId)
            put("p_active", active)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun listTransfers(): CommandResult<List<TransferLinkDto>> =
        gateway.selectView("transfer_links_read", mapOf("order" to "created_at.desc"))

    suspend fun saveTransferLink(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "save_transfer_link",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun listDuplicates(): CommandResult<List<DuplicateCandidateDto>> =
        gateway.selectView("duplicate_candidates_read", mapOf("order" to "created_at.desc"))

    suspend fun markDuplicateDistinct(
        candidateId: String,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "mark_duplicate_distinct",
        buildJsonObject {
            put("p_payload", buildJsonObject { put("candidateId", candidateId) })
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun listImportBatches(): CommandResult<List<ImportBatchDto>> =
        gateway.selectView("import_batches_read", mapOf("order" to "created_at.desc"))

    private fun buildImportChunkBody(
        action: String,
        accountId: String,
        accountVersion: Int,
        statement: ParsedStatement,
        chunk: List<com.financasdocasal.app.domain.importexport.ParsedStatementRow>,
        extra: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit = {},
    ): JsonObject = buildJsonObject {
        put("action", action)
        put("accountId", accountId)
        put("accountVersion", accountVersion)
        put("format", statement.format)
        put("fileHash", statement.fileHash)
        put("fileBytes", statement.fileBytes)
        put("totalRows", statement.rows.size)
        put("startOrdinal", chunk.first().ordinal)
        put("currency", statement.currency)
        put(
            "sourceAccountReference",
            statement.sourceAccountReference?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull,
        )
        put(
            "sourceAccountType",
            if (statement.format == "CSV") JsonNull
            else statement.sourceAccountType?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull,
        )
        put("rows", JsonArray(chunk.map { row ->
            val canonicalDir = when (row.direction.uppercase()) {
                "DEBIT", "OUT" -> "OUT"
                else -> "IN"
            }
            val signedOrig = if (canonicalDir == "OUT") "-${row.amountCents}" else "${row.amountCents}"
            buildJsonObject {
                put("ordinal", row.ordinal)
                put("civilDate", row.civilDate)
                put("sourceDateRaw", row.civilDate)
                put("dateSemantic", "CIVIL")
                put("description", row.description)
                put("amountCents", row.amountCents.toString())
                put("originalCents", signedOrig)
                put("originalCurrency", row.currency)
                put("cents", if (row.currency == "BRL") kotlinx.serialization.json.JsonPrimitive(row.amountCents.toString()) else JsonNull)
                put("direction", canonicalDir)
                put("currency", row.currency)
                put("status", "POSTED")
                put("instant", JsonNull)
                put(
                    "externalId",
                    if (statement.format == "CSV") JsonNull
                    else row.externalId?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull,
                )
            }
        }))
        extra()
    }

    suspend fun previewStatementImport(
        accountId: String,
        accountVersion: Int,
        statement: ParsedStatement,
    ): CommandResult<JsonObject> {
        val chunks = statement.rows.chunked(STATEMENT_BATCH_SIZE)
        var lastResult: CommandResult.Ok<JsonObject>? = null
        var previewToken: String? = null
        var totalInserted = 0
        var totalUnchanged = 0
        var totalReview = 0
        var totalCandidates = 0
        for ((index, chunk) in chunks.withIndex()) {
            val res = gateway.invokeFunction<JsonObject>(
                functionName = "import-gateway",
                body = buildImportChunkBody("PREVIEW", accountId, accountVersion, statement, chunk) {
                    put("batchIndex", index)
                    put("totalBatches", chunks.size)
                    previewToken?.let { put("previewId", it) }
                },
            )
            if (res is CommandResult.Failure) return res
            val ok = res as CommandResult.Ok<JsonObject>
            previewToken = (ok.data["previewId"] as? kotlinx.serialization.json.JsonPrimitive)?.content
                ?: previewToken
            val counts = ok.data["counts"] as? JsonObject ?: ok.data
            totalInserted += (counts["inserted"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.toIntOrNull() ?: 0
            totalUnchanged += (counts["unchanged"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.toIntOrNull() ?: 0
            totalReview += (counts["review"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.toIntOrNull() ?: 0
            totalCandidates += (counts["candidates"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.toIntOrNull() ?: 0
            lastResult = ok
        }
        val finalOk = lastResult
            ?: return CommandResult.Failure(CommandErrorCode.VALIDATION_ERROR, "Extrato sem linhas para prévia.")
        if (chunks.size <= 1) return finalOk
        val aggregated = buildJsonObject {
            finalOk.data.forEach { (k, v) -> put(k, v) }
            put("counts", buildJsonObject {
                put("inserted", totalInserted)
                put("unchanged", totalUnchanged)
                put("review", totalReview)
                put("candidates", totalCandidates)
            })
            put("totalBatches", chunks.size)
        }
        return CommandResult.Ok(aggregated, finalOk.version, finalOk.correlationId)
    }

    suspend fun commitStatementImport(
        accountId: String,
        accountVersion: Int,
        approved: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
        statement: ParsedStatement,
    ): CommandResult<JsonObject> {
        val chunks = statement.rows.chunked(STATEMENT_BATCH_SIZE)
        var currentVersion = version
        var lastOk: CommandResult.Ok<JsonObject>? = null
        for ((index, chunk) in chunks.withIndex()) {
            val chunkKey = if (index == 0) key else UUID.nameUUIDFromBytes("$key:$index".toByteArray()).toString()
            val chunkPreview = if (index == 0 && chunks.size == 1) {
                approved
            } else {
                val p = gateway.invokeFunction<JsonObject>(
                    functionName = "import-gateway",
                    body = buildImportChunkBody("PREVIEW", accountId, accountVersion, statement, chunk),
                )
                if (p is CommandResult.Failure) return p
                (p as CommandResult.Ok).data
            }
            val commitRes = gateway.invokeFunction<JsonObject>(
                functionName = "import-gateway",
                body = buildImportChunkBody("COMMIT", accountId, accountVersion, statement, chunk) {
                    put("approved", chunkPreview)
                    put("version", currentVersion)
                    put("key", chunkKey)
                    put("reason", reason.trim())
                },
            )
            if (commitRes is CommandResult.Failure) return commitRes
            val ok = commitRes as CommandResult.Ok<JsonObject>
            currentVersion = ok.version
            lastOk = ok
        }
        return lastOk ?: CommandResult.Failure(CommandErrorCode.VALIDATION_ERROR, "Extrato sem linhas para gravar.")
    }

    suspend fun previewUndoImportBatch(batchId: String): CommandResult<JsonObject> =
        gateway.invokeFunction(
            functionName = "import-gateway",
            body = buildJsonObject {
                put("action", "PREVIEW_UNDO")
                put("batchId", batchId)
            },
        )

    suspend fun undoImportBatch(
        batchId: String,
        approved: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.invokeFunction(
        functionName = "import-gateway",
        body = buildJsonObject {
            put("action", "UNDO")
            put("batchId", batchId)
            put("approved", approved)
            put("version", version)
            put("key", key)
            put("reason", reason.trim())
        },
    )

    companion object {
        const val STATEMENT_BATCH_SIZE = 200
    }
}
