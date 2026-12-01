package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.longVal
import com.financasdocasal.app.data.remote.SupabaseJsonHelpers.str
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.dates.CivilDateMath
import com.financasdocasal.app.domain.model.CashLoanDto
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.model.FundingPendingDto
import com.financasdocasal.app.domain.model.ThirdPartyCardDto
import com.financasdocasal.app.domain.model.ThirdPartyDto
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.YearMonth
import java.util.UUID

class DebtsRepository(private val gateway: RemoteGateway) {

    suspend fun listThirdParties(): CommandResult<List<ThirdPartyDto>> =
        gateway.selectView("third_parties_read", mapOf("order" to "name.asc"))

    suspend fun listCashLoans(): CommandResult<List<CashLoanDto>> =
        gateway.selectView("cash_loans_read", mapOf("order" to "next_due_date.asc.nullslast"))

    suspend fun listThirdPartyCards(): CommandResult<List<ThirdPartyCardDto>> =
        gateway.selectView("third_party_cards_read", mapOf("order" to "next_due_date.asc.nullslast"))

    suspend fun listFundingPending(period: YearMonth): CommandResult<List<FundingPendingDto>> {
        val res = gateway.rpc<JsonElement>(
            "list_purchase_funding_pending",
            buildJsonObject { put("p_period", CivilDateMath.periodToIsoDate(period)) },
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
                    FundingPendingDto(
                        obligationId = o.str("obligationId", "id") ?: return@mapNotNull null,
                        description = o.str("description") ?: "",
                        amountCents = o.longVal("amountCents", "totalCents") ?: 0L,
                        debtId = o.str("debtId", "debt_id"),
                        debtCreditor = o.str("debtCreditor", "creditorName", "creditor_name") ?: "",
                        linkedCents = o.longVal("linkedCents", "fundedCents") ?: 0L,
                    )
                }
                CommandResult.Ok(parsed, res.version, res.correlationId)
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.PROVIDER_UNAVAILABLE, "Resposta inválida ao listar origens financiadas.")
            }
            is CommandResult.Failure -> res
        }
    }

    suspend fun createCashLoan(
        payload: JsonObject,
        preview: JsonObject,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "create_cash_loan",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", 0)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun createThirdPartyCard(
        payload: JsonObject,
        preview: JsonObject,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "create_third_party_card",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", 0)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun recordDebtAgreement(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_debt_agreement",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun recordPurchaseFunding(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_purchase_funding",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )
}
