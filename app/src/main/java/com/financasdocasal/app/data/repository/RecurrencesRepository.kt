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
                    val totals = o.obj("totals", "summary") ?: o
                    val catEl = o["categories"] ?: o["rows"] ?: JsonArray(emptyList())
                    val cats = SupabaseJsonHelpers.decodeRowsOrArray(catEl, MonthlyBudgetCategoryItem.serializer(), json)
                    MonthlyPlanSummary(
                        period = o.str("period") ?: CivilDateMath.periodToIsoDate(period),
                        confirmedIncomeCents = totals.longVal("confirmedIncomeCents", "confirmed_income_cents"),
                        plannedReceiptsCents = totals.longVal("plannedReceiptsCents", "planned_receipts_cents") ?: 0L,
                        totalConsumptionCents = totals.longVal("totalConsumptionCents", "total_consumption_cents") ?: 0L,
                        totalFinancingCents = totals.longVal("totalFinancingCents", "total_financing_cents") ?: 0L,
                        knownCashBalanceCents = totals.longVal("knownCashBalanceCents", "known_cash_balance_cents"),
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
