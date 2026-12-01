package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.SupabaseClientFactory
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.boolVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.intVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.longVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.obj
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.str
import com.financasdocasal.app.data.remote.invokeFunction
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.importexport.CsvExporter
import com.financasdocasal.app.domain.importexport.CsvParser
import com.financasdocasal.app.domain.model.*
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class SettlementReportsRepository(private val gateway: RemoteGateway) {

    private val json = SupabaseClientFactory.strictJson

    suspend fun readMonthlySettlement(period: YearMonth): CommandResult<MonthlySettlementSummary> {
        val res = gateway.rpc<JsonObject>(
            "read_monthly_settlement",
            buildJsonObject { put("p_period", CivilDateMath.periodToIsoDate(period)) },
        )
        return when (res) {
            is CommandResult.Ok -> runCatching {
                val o = res.data
                val summary = if (o.containsKey("netCreditACents")) {
                    json.decodeFromJsonElement(MonthlySettlementSummary.serializer(), o)
                } else {
                    val totals = o.obj("totals", "net", "summary") ?: o
                    val confirmed = o.obj("confirmed")
                    val provisional = o.obj("provisional")
                    val forecast = o.obj("forecast")
                    val endingCredit = confirmed?.get("endingCredit") as? JsonArray
                    val provCredits = provisional?.get("credits") as? JsonArray
                    val approvedDue = forecast?.get("approvedDue") as? JsonArray
                    val linesEl = o["lines"] ?: o["rows"] ?: JsonArray(emptyList())
                    val lines = SupabaseJsonHelpers.decodeRowsOrArray(linesEl, SettlementLineDto.serializer(), json)
                    val forecastSum = approvedDue?.sumOf { it.jsonPrimitive.contentOrNull?.toLongOrNull() ?: 0L }
                    MonthlySettlementSummary(
                        period = o.str("period") ?: CivilDateMath.periodToIsoDate(period),
                        memberAName = o.str("memberAName", "member_a_name") ?: "Integrante A",
                        memberBName = o.str("memberBName", "member_b_name") ?: "Integrante B",
                        netCreditACents = endingCredit?.getOrNull(0)?.jsonPrimitive?.contentOrNull?.toLongOrNull()
                            ?: totals.longVal("netCreditACents", "net_credit_a_cents", "creditA") ?: 0L,
                        netCreditBCents = endingCredit?.getOrNull(1)?.jsonPrimitive?.contentOrNull?.toLongOrNull()
                            ?: totals.longVal("netCreditBCents", "net_credit_b_cents", "creditB") ?: 0L,
                        provisionalCreditACents = provCredits?.getOrNull(0)?.jsonPrimitive?.contentOrNull?.toLongOrNull()
                            ?: totals.longVal("provisionalCreditACents", "provisional_credit_a_cents") ?: 0L,
                        forecastedPendingCents = forecastSum
                            ?: totals.longVal("forecastedPendingCents", "forecasted_pending_cents") ?: 0L,
                        externalDebtCents = forecast?.longVal("externalOpenCents")
                            ?: totals.longVal("externalDebtCents", "external_debt_cents") ?: 0L,
                        lines = lines,
                    )
                }
                CommandResult.Ok(summary, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida do acerto mensal.")
            }
            is CommandResult.Failure -> res
        }
    }

    suspend fun listOpeningBalances(): CommandResult<List<OpeningBalanceDto>> =
        gateway.selectView("opening_balances_read")

    suspend fun listReimbursementLinks(): CommandResult<List<ReimbursementLinkDto>> {
        val res = gateway.rpc<JsonElement>("list_couple_reimbursement_links", buildJsonObject { put("p_page", 1) })
        return when (res) {
            is CommandResult.Ok -> runCatching {
                CommandResult.Ok(SupabaseJsonHelpers.decodeRowsOrArray(res.data, ReimbursementLinkDto.serializer(), json), res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida de reembolsos.")
            }
            is CommandResult.Failure -> res
        }
    }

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

    suspend fun readPeriodClosure(period: YearMonth): CommandResult<PeriodClosureSummary> {
        val res = gateway.rpc<JsonObject>(
            "read_period_closure",
            buildJsonObject { put("p_period", CivilDateMath.periodToIsoDate(period)) },
        )
        return when (res) {
            is CommandResult.Ok -> runCatching {
                val o = res.data
                val summary = if (o.containsKey("unclassifiedCount")) {
                    json.decodeFromJsonElement(PeriodClosureSummary.serializer(), o)
                } else {
                    val checks = o.obj("checklist", "exceptions", "counts") ?: o
                    val checksArr = o["checks"] as? JsonArray
                    val checkCounts = buildMap {
                        checksArr?.forEach { el ->
                            val item = el as? JsonObject ?: return@forEach
                            val kind = item.str("kind") ?: return@forEach
                            put(kind, item.intVal("count") ?: 0)
                        }
                    }
                    val errorsArr = (o["blockingIntegrityErrors"] ?: o["integrityErrors"]) as? JsonArray
                    val integrityFromChecks = if ((checkCounts["INTEGRITY"] ?: 0) > 0) {
                        listOf("Existem ${checkCounts["INTEGRITY"]} pendência(s) de integridade bloqueantes.")
                    } else {
                        emptyList()
                    }
                    PeriodClosureSummary(
                        period = o.str("period") ?: CivilDateMath.periodToIsoDate(period),
                        closed = o.boolVal("closed", "isClosed") ?: (o.str("status") == "CLOSED"),
                        version = o.intVal("version") ?: res.version,
                        stamp = o.str("stamp", "closureStamp") ?: "",
                        unclassifiedCount = checkCounts["UNCLASSIFIED"]
                            ?: checks.intVal("unclassifiedCount", "unclassified") ?: 0,
                        unexplainedDiffCount = checkCounts["DIFFERENCES"]
                            ?: checks.intVal("unexplainedDiffCount", "unexplainedDifferences") ?: 0,
                        unlinkedFundingCount = checkCounts["FUNDING"]
                            ?: checks.intVal("unlinkedFundingCount", "unlinkedFunding") ?: 0,
                        reportedPaymentsCount = checkCounts["REPORTED"]
                            ?: checks.intVal("reportedPaymentsCount", "reportedPayments") ?: 0,
                        incomeConfirmed = if (checkCounts.containsKey("INCOME")) {
                            (checkCounts["INCOME"] ?: 0) == 0
                        } else {
                            checks.boolVal("incomeConfirmed") ?: false
                        },
                        blockingIntegrityErrors = errorsArr?.mapNotNull { it.jsonPrimitive.contentOrNull }
                            ?: integrityFromChecks,
                    )
                }
                CommandResult.Ok(summary, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida do fechamento mensal.")
            }
            is CommandResult.Failure -> res
        }
    }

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

    suspend fun readFinancialReport(period: YearMonth, page: Int = 1): CommandResult<FinancialReportSummary> {
        val res = gateway.rpc<JsonObject>(
            "read_financial_report",
            buildJsonObject {
                put("p_period", CivilDateMath.periodToIsoDate(period))
                put("p_page", page)
            },
        )
        return when (res) {
            is CommandResult.Ok -> runCatching {
                val o = res.data
                val summary = if (o.containsKey("consumptionCents")) {
                    json.decodeFromJsonElement(FinancialReportSummary.serializer(), o)
                } else {
                    val reportObj = o.obj("report")
                    val competence = reportObj?.obj("competence")
                    val cash = reportObj?.obj("cash")
                    val settlement = reportObj?.obj("settlement")
                    val income = reportObj?.obj("income")
                    val totals = o.obj("totals", "summary", "metrics") ?: o
                    val catEl = o["byCategory"] ?: o["categories"]
                    val catRows: JsonArray = when (catEl) {
                        is JsonArray -> catEl
                        is JsonObject -> (catEl["rows"] as? JsonArray) ?: JsonArray(emptyList())
                        else -> JsonArray(emptyList())
                    }
                    val cats = catRows.mapNotNull { el ->
                        val row = el as? JsonObject ?: return@mapNotNull null
                        CategoryExpenseItem(
                            categoryId = row.str("categoryId", "id") ?: "uncategorized",
                            categoryName = row.str("categoryName", "name") ?: "Sem categoria",
                            cents = row.longVal("cents", "expenseCents", "knownCents") ?: 0L,
                        )
                    }
                    FinancialReportSummary(
                        period = o.str("period") ?: CivilDateMath.periodToIsoDate(period),
                        consumptionCents = competence?.longVal("expensesCents")
                            ?: totals.longVal("consumptionCents", "consumption_cents") ?: 0L,
                        cashOutflowCents = cash?.longVal("outCents")
                            ?: totals.longVal("cashOutflowCents", "cash_outflow_cents") ?: 0L,
                        expectedCents = competence?.longVal("expectedCents")
                            ?: totals.longVal("expectedCents", "expected_cents") ?: 0L,
                        paidCents = competence?.longVal("paidCents")
                            ?: totals.longVal("paidCents", "paid_cents") ?: 0L,
                        avoidableCents = competence?.longVal("avoidableCents")
                            ?: totals.longVal("avoidableCents", "avoidable_cents") ?: 0L,
                        discountCents = competence?.longVal("discountCents")
                            ?: totals.longVal("discountCents", "discount_cents") ?: 0L,
                        adjustmentCents = competence?.longVal("adjustmentCents")
                            ?: totals.longVal("adjustmentCents", "adjustment_cents") ?: 0L,
                        unmatchedExpectedCents = competence?.longVal("notLocatedCents")
                            ?: totals.longVal("unmatchedExpectedCents", "unmatched_expected_cents") ?: 0L,
                        externalDebtCents = settlement?.longVal("externalOpenCents")
                            ?: totals.longVal("externalDebtCents", "external_debt_cents") ?: 0L,
                        confirmedIncomeCents = income?.longVal("confirmedCents")
                            ?: totals.longVal("confirmedIncomeCents", "confirmed_income_cents"),
                        byCategory = cats,
                    )
                }
                CommandResult.Ok(summary, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida do relatório financeiro.")
            }
            is CommandResult.Failure -> res
        }
    }

    suspend fun readOperationalStatus(): CommandResult<OperationalStatusSummary> {
        val res = gateway.rpc<JsonObject>("read_operational_status", buildJsonObject { put("p_page", 1) })
        return when (res) {
            is CommandResult.Ok -> runCatching {
                val o = res.data
                val summary = if (o.containsKey("lastSyncLabel")) {
                    json.decodeFromJsonElement(OperationalStatusSummary.serializer(), o)
                } else {
                    val jobs = o.obj("jobs") ?: o
                    val jobCounts = jobs.obj("counts")
                    val connections = o.obj("connections")
                    val cron = o.obj("cron")
                    val plans = o["plans"] as? JsonArray
                    val allFreeConfirmed = plans?.let { arr ->
                        arr.isNotEmpty() && arr.all { el -> (el as? JsonObject)?.boolVal("confirmed") == true }
                    }
                    OperationalStatusSummary(
                        activeConnections = connections?.intVal("total")
                            ?: o.intVal("activeConnections", "active_connections") ?: 0,
                        pendingJobs = jobCounts?.let { (it.intVal("PENDING") ?: 0) + (it.intVal("RUNNING") ?: 0) }
                            ?: jobs.intVal("pendingJobs", "pending") ?: 0,
                        failedJobs = jobCounts?.let { (it.intVal("BLOCKED") ?: 0) + (it.intVal("RETRY") ?: 0) }
                            ?: jobs.intVal("failedJobs", "failed") ?: 0,
                        lastSyncLabel = cron?.str("lastSuccessAt")
                            ?: cron?.str("state")?.let { "Cron: $it" }
                            ?: o.str("lastSyncLabel", "statusLabel")
                            ?: "Backend Supabase conectado",
                        freePlanConfirmed = allFreeConfirmed
                            ?: o.boolVal("freePlanConfirmed") ?: true,
                    )
                }
                CommandResult.Ok(summary, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida do status operacional.")
            }
            is CommandResult.Failure -> res
        }
    }

    suspend fun listAuditEvents(): CommandResult<List<AuditEventDto>> =
        gateway.selectView("audit_events", mapOf("order" to "created_at.desc"))

    /**
     * US-10-05: Exportação paginada via export-gateway com verificação de SHA-256 compatível com
     * PostgreSQL (linhas JSON compactas separadas por '\n') e proteção OWASP CSV Injection.
     */
    suspend fun exportCsv(
        dataset: String,
        fromMonth: YearMonth,
        toMonth: YearMonth,
    ): CommandResult<ByteArray> {
        val allRows = mutableListOf<List<String?>>()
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
            if (columns.isEmpty() && page.columns.isNotEmpty()) columns = page.columns
            if (expectedSha == null && page.sha256 != null) expectedSha = page.sha256
            if (page.sha256 != null && expectedSha != null && page.sha256 != expectedSha) {
                return CommandResult.Failure(
                    CommandErrorCode.VERSION_CONFLICT,
                    "Os dados mudaram durante a exportação. Inicie uma nova exportação.",
                )
            }
            allRows.addAll(page.rows)
            cursor = page.nextCursor
        } while (cursor != null && guardPages < MAX_EXPORT_PAGES)

        if (cursor != null) {
            return CommandResult.Failure(
                CommandErrorCode.PROVIDER_UNAVAILABLE,
                "Exportação excedeu o limite de $MAX_EXPORT_PAGES páginas; reduza o intervalo de meses.",
            )
        }

        if (expectedSha != null) {
            val canonicalPayload = allRows.joinToString("\n") { row -> json.encodeToString(row) }
            val computed = CsvParser.sha256Hex(canonicalPayload.toByteArray(Charsets.UTF_8))
            if (computed != expectedSha) {
                return CommandResult.Failure(
                    CommandErrorCode.VERSION_CONFLICT,
                    "Assinatura SHA-256 divergente. Repita a exportação.",
                )
            }
        }
        val finalHeaders = columns.ifEmpty { defaultHeadersForDataset(dataset) }
        return CommandResult.Ok(CsvExporter.toCsvBytes(finalHeaders, allRows))
    }

    private fun defaultHeadersForDataset(dataset: String): List<String> = when (dataset.lowercase()) {
        "transactions" -> listOf("ID", "Versão", "Data", "Competência", "Descrição", "Origem", "Status", "Direção", "Tipo econômico", "Valor (centavos)", "Moeda", "Conta (ID)", "Categoria (ID)")
        "obligations" -> listOf("ID", "Versão", "Compromisso (ID)", "Tipo", "Status", "Competência", "Vencimento", "Descrição", "Total (centavos)", "Pago (centavos)", "Em aberto (centavos)")
        "shares" -> listOf("Obrigação (ID)", "Versão", "Componente (ID)", "Posição", "Tipo componente", "Integrante (ID)", "Tipo compromisso", "Status", "Competência", "Vencimento", "Descrição", "Valor (centavos)", "Peso")
        "debts" -> listOf("ID", "Versão", "Origem", "Status", "Status acordo", "Descrição", "Credor", "Primeiro vencimento", "Último vencimento", "Próximo vencimento", "Saldo aberto (centavos)", "Parcelas restantes")
        "reconciliations" -> listOf("ID", "Versão", "Origem", "Status", "Data lançamento", "Data pagamento", "Transação (ID)", "Fatura (ID)", "Transferência (ID)", "Valor (centavos)", "Aplicado (centavos)", "Pendente (centavos)")
        else -> listOf("Data", "Descrição", "Valor (centavos)")
    }

    companion object {
        private const val MAX_EXPORT_PAGES = 200
    }
}
