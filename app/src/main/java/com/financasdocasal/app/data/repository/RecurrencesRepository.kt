package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.SupabaseClientFactory
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.longVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.obj
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.str
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.model.CalendarNoticeDto
import com.financasdocasal.app.domain.model.CalendarOccurrenceDto
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.model.MonthlyBudgetCategoryItem
import com.financasdocasal.app.domain.model.MonthlyPlanSummary
import com.financasdocasal.app.domain.model.RecurrenceDto
import com.financasdocasal.app.domain.money.Cents
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class RecurrencesRepository(private val gateway: RemoteGateway) {
    private val json = SupabaseClientFactory.strictJson

    suspend fun listRecurrences(): CommandResult<List<RecurrenceDto>> =
        gateway.selectView("recurrences_read", mapOf("order" to "description.asc"))

    suspend fun listCalendarOccurrences(period: YearMonth): CommandResult<List<CalendarOccurrenceDto>> =
        gateway.selectView(
            viewName = "calendar_occurrences_read",
            queryParams = mapOf(
                "period" to "eq.${CivilDateMath.periodToIsoDate(period)}",
                "order" to "due_date.asc,id.asc",
            ),
        )

    suspend fun listNotices(): CommandResult<List<CalendarNoticeDto>> =
        gateway.selectView("calendar_notices_read")

    suspend fun readMonthlyPlan(period: YearMonth, page: Int = 1): CommandResult<MonthlyPlanSummary> {
        val res = gateway.rpc<JsonObject>(
            "read_monthly_plan",
            buildJsonObject {
                put("p_period", CivilDateMath.periodToIsoDate(period))
                put("p_page", page)
            },
        )
        return when (res) {
            is CommandResult.Ok -> runCatching {
                val o = res.data
                val summary = if (o.containsKey("totalConsumptionCents")) {
                    json.decodeFromJsonElement(MonthlyPlanSummary.serializer(), o)
                } else {
                    val cash = o.obj("cash")
                    val totals = o.obj("totals", "summary") ?: o
                    val catEl = o["categories"] ?: o["rows"]
                    val catRows: JsonArray = when (catEl) {
                        is JsonArray -> catEl
                        is JsonObject -> (catEl["rows"] as? JsonArray) ?: JsonArray(emptyList())
                        else -> JsonArray(emptyList())
                    }
                    val cats = catRows.mapNotNull { el ->
                        val row = el as? JsonObject ?: return@mapNotNull null
                        MonthlyBudgetCategoryItem(
                            categoryId = row.str("categoryId", "id") ?: "uncategorized",
                            categoryName = row.str("categoryName", "name") ?: "Sem categoria",
                            limitCents = row.longVal("limitCents", "limit_cents"),
                            spentCents = row.longVal("spentCents", "knownCents", "estimatedCents") ?: 0L,
                        )
                    }
                    val knownDue = cash?.longVal("knownDueCents") ?: 0L
                    val estDue = cash?.longVal("estimatedDueCents") ?: 0L
                    MonthlyPlanSummary(
                        period = o.str("period") ?: CivilDateMath.periodToIsoDate(period),
                        confirmedIncomeCents = o.longVal("confirmedIncomeCents", "confirmed_income_cents")
                            ?: totals.longVal("confirmedIncomeCents", "confirmed_income_cents"),
                        plannedReceiptsCents = o.longVal("expectedIncomeCents", "plannedReceiptsCents", "planned_receipts_cents")
                            ?: totals.longVal("plannedReceiptsCents", "planned_receipts_cents") ?: 0L,
                        totalConsumptionCents = if (cash != null) knownDue + estDue
                        else totals.longVal("totalConsumptionCents", "total_consumption_cents") ?: 0L,
                        totalFinancingCents = cash?.longVal("financingDueCents")
                            ?: totals.longVal("totalFinancingCents", "total_financing_cents") ?: 0L,
                        knownCashBalanceCents = cash?.longVal("knownBalanceCents")
                            ?: totals.longVal("knownCashBalanceCents", "known_cash_balance_cents"),
                        categories = cats,
                    )
                }
                CommandResult.Ok(summary, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida do plano mensal.")
            }
            is CommandResult.Failure -> res
        }
    }

    suspend fun createRecurrence(
        payload: JsonObject,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "create_recurrence",
        buildJsonObject {
            put("p_payload", payload)
            put("p_key", key)
        },
    )

    suspend fun reportOccurrencePayment(
        occurrenceId: String,
        cents: Cents,
        paidOn: String,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "report_occurrence_payment",
        buildJsonObject {
            put("p_id", occurrenceId)
            put("p_cents", cents.toDtoString())
            put("p_paid_on", paidOn)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun saveMonthlyPlanEntry(
        payload: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "save_monthly_plan_entry",
        buildJsonObject {
            put("p_payload", payload)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )
}
