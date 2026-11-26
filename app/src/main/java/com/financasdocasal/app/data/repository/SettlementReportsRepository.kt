package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.SupabaseClientFactory
import com.financasdocasal.app.data.remote.invokeFunction
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.importexport.CsvExporter
import com.financasdocasal.app.domain.importexport.CsvParser
import com.financasdocasal.app.domain.model.*
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class SettlementReportsRepository(private val gateway: RemoteGateway) {

    suspend fun readMonthlySettlement(period: YearMonth): CommandResult<MonthlySettlementSummary> =
        gateway.rpc("read_monthly_settlement", buildJsonObject { put("p_period", CivilDateMath.periodToIsoDate(period)) })

    suspend fun listOpeningBalances(): CommandResult<List<OpeningBalanceDto>> =
        gateway.selectView("opening_balances_read")

    suspend fun listReimbursementLinks(): CommandResult<List<ReimbursementLinkDto>> =
        gateway.rpc("list_couple_reimbursement_links", buildJsonObject { put("p_page", 1) })

    suspend fun recordReimbursement(
        transferId: String,
        excessDecision: String,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_couple_reimbursement",
        buildJsonObject {
            put("p_id", transferId)
            put("p_excess", excessDecision)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun readPeriodClosure(period: YearMonth): CommandResult<PeriodClosureSummary> =
        gateway.rpc("read_period_closure", buildJsonObject { put("p_period", CivilDateMath.periodToIsoDate(period)) })

    suspend fun closePeriod(
        period: YearMonth,
        acceptances: JsonObject,
        stamp: String,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "close_period",
        buildJsonObject {
            put("p_period", CivilDateMath.periodToIsoDate(period))
            put("p_acceptances", acceptances)
            put("p_stamp", stamp)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun reopenPeriod(
        period: YearMonth,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "reopen_period",
        buildJsonObject {
            put("p_period", CivilDateMath.periodToIsoDate(period))
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun readFinancialReport(period: YearMonth, page: Int = 1): CommandResult<FinancialReportSummary> =
        gateway.rpc(
            "read_financial_report",
            buildJsonObject {
                put("p_period", CivilDateMath.periodToIsoDate(period))
                put("p_page", page)
            },
        )

    suspend fun readOperationalStatus(): CommandResult<OperationalStatusSummary> =
        gateway.rpc("read_operational_status", buildJsonObject { put("p_page", 1) })

    suspend fun listAuditEvents(): CommandResult<List<AuditEventDto>> =
        gateway.selectView("audit_events", mapOf("order" to "created_at.desc"))

    /**
     * US-10-05: Exportação paginada via export-gateway com verificação de SHA-256
     * antes de montar o CSV protegido contra OWASP formula injection.
     */
    suspend fun exportCsv(
        dataset: String,
        fromMonth: YearMonth,
        toMonth: YearMonth,
    ): CommandResult<ByteArray> {
        val allRows = mutableListOf<List<String>>()
        var columns = emptyList<String>()
        var cursor: JsonElement? = null
        var expectedSha: String? = null
        var guardPages = 0
        do {
            guardPages++
            val body = buildJsonObject {
                put("filters", buildJsonObject {
                    put("dataset", dataset)
                    put("fromMonth", fromMonth.toString())
                    put("toMonth", toMonth.toString())
                })
                cursor?.let { put("cursor", it) }
            }
            val pageResult = gateway.invokeFunction<ExportPageDto>("export-gateway", body)
            if (pageResult is CommandResult.Failure) return pageResult
            val page = (pageResult as CommandResult.Ok).data
            if (columns.isEmpty()) columns = page.columns
            if (expectedSha == null && page.sha256 != null) expectedSha = page.sha256
            if (page.sha256 != null && expectedSha != null && page.sha256 != expectedSha) {
                return CommandResult.Failure(
                    CommandErrorCode.VERSION_CONFLICT,
                    "Os dados mudaram durante a exportação. Inicie uma nova exportação.",
                )
            }
            allRows.addAll(page.rows)
            cursor = page.nextCursor
        } while (cursor != null && guardPages < 200)

        if (expectedSha != null) {
            val serializedRows = SupabaseClientFactory.strictJson.encodeToString(allRows)
            val computed = CsvParser.sha256Hex(serializedRows.toByteArray(Charsets.UTF_8))
            if (computed != expectedSha) {
                return CommandResult.Failure(
                    CommandErrorCode.VERSION_CONFLICT,
                    "Assinatura SHA-256 divergente. Repita a exportação.",
                )
            }
        }
        return CommandResult.Ok(CsvExporter.toCsvBytes(columns, allRows))
    }
}
