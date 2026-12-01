package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.model.*
import com.financasdocasal.app.domain.money.Cents
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class HouseholdRepository(private val gateway: RemoteGateway) {

    suspend fun listAccounts(): CommandResult<List<AccountDto>> =
        gateway.selectView("accounts_read")

    suspend fun listCategories(): CommandResult<List<CategoryDto>> =
        gateway.selectView("categories_read")

    suspend fun listIncomes(period: YearMonth): CommandResult<List<IncomePeriodDto>> =
        gateway.selectView(
            viewName = "income_periods_read",
            queryParams = mapOf("period" to "eq.${CivilDateMath.periodToIsoDate(period)}"),
        )

    suspend fun acceptSharedPolicy(version: Int): CommandResult<JsonObject> =
        gateway.rpc("accept_shared_policy", buildJsonObject { put("p_version", version) })

    suspend fun saveOnboarding(
        householdName: String,
        cutoff: String? = null,
        incomeCents: Cents? = null,
        period: YearMonth? = null,
        step: String = "ready",
        version: Int = 0,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "save_onboarding",
        buildJsonObject {
            put("p_name", householdName.trim())
            cutoff?.let { put("p_cutoff", it) }
            incomeCents?.let { put("p_income", it.toDtoString()) }
            period?.let { put("p_period", CivilDateMath.periodToIsoDate(it)) }
            put("p_step", step)
            put("p_version", version)
            put("p_key", key)
        },
    )

    suspend fun setIncomePeriod(
        memberId: String,
        period: YearMonth,
        cents: Cents,
        confirmed: Boolean,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "set_income_period",
        buildJsonObject {
            put("p_member", memberId)
            put("p_period", CivilDateMath.periodToIsoDate(period))
            put("p_cents", cents.toDtoString())
            put("p_confirmed", confirmed)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun createManualAccount(
        name: String,
        type: String,
        ownership: String,
        ownerId: String?,
        balanceCents: Cents?,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "create_manual_account",
        buildJsonObject {
            put("p_payload", buildJsonObject {
                put("name", name.trim())
                put("type", type)
                put("ownership", ownership)
                put("ownerId", ownerId?.let { JsonPrimitive(it) } ?: JsonNull)
                balanceCents?.let { put("balanceCents", it.toDtoString()) }
                put("currency", "BRL")
            })
            put("p_version", 0)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun createCategory(
        name: String,
        kind: String,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "create_category",
        buildJsonObject {
            put("p_payload", buildJsonObject {
                put("name", name.trim())
                put("kind", kind)
            })
            put("p_version", 0)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun setCategoryArchived(
        categoryId: String,
        archived: Boolean,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "set_category_archived",
        buildJsonObject {
            put("p_id", categoryId)
            put("p_archived", archived)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )
}
