package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.model.CalendarNoticeDto
import com.financasdocasal.app.domain.model.CalendarOccurrenceDto
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.model.MonthlyPlanSummary
import com.financasdocasal.app.domain.model.RecurrenceDto
import com.financasdocasal.app.domain.money.Cents
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class RecurrencesRepository(private val gateway: RemoteGateway) {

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

    suspend fun readMonthlyPlan(period: YearMonth, page: Int = 1): CommandResult<MonthlyPlanSummary> =
        gateway.rpc(
            "read_monthly_plan",
            buildJsonObject {
                put("p_period", CivilDateMath.periodToIsoDate(period))
                put("p_page", page)
            },
        )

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
