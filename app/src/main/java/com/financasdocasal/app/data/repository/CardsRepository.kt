package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.remote.selectView
import com.financasdocasal.app.domain.model.CardBillDto
import com.financasdocasal.app.domain.model.CardBillItemDto
import com.financasdocasal.app.domain.model.CardPurchasePlanDto
import com.financasdocasal.app.domain.model.CommandResult
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID

class CardsRepository(private val gateway: RemoteGateway) {

    suspend fun listCardBills(): CommandResult<List<CardBillDto>> =
        gateway.selectView("card_bills_read", mapOf("order" to "due_date.desc.nullslast,id.asc"))

    suspend fun listBillItems(billId: String): CommandResult<List<CardBillItemDto>> =
        gateway.selectView("card_bill_items_read", mapOf("bill_id" to "eq.$billId"))

    suspend fun listPurchasePlans(): CommandResult<List<CardPurchasePlanDto>> =
        gateway.selectView("card_purchase_plans_read", mapOf("order" to "created_at.desc"))

    suspend fun previewCardBill(payload: JsonObject): CommandResult<JsonObject> =
        gateway.rpc("preview_card_bill", buildJsonObject { put("p_payload", payload) })

    suspend fun saveCardBill(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "save_card_bill",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun previewCardBillPayment(payload: JsonObject): CommandResult<JsonObject> =
        gateway.rpc("preview_card_bill_payment", buildJsonObject { put("p_payload", payload) })

    suspend fun recordCardBillPayment(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_card_bill_payment",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun recordCardBillAdjustment(
        payload: JsonObject,
        preview: JsonObject,
        version: Int,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "record_card_bill_adjustment",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", version)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )

    suspend fun createPurchasePlan(
        payload: JsonObject,
        preview: JsonObject,
        reason: String,
        key: String = UUID.randomUUID().toString(),
    ): CommandResult<JsonObject> = gateway.rpc(
        "create_card_purchase_plan",
        buildJsonObject {
            put("p_payload", payload)
            put("p_preview", preview)
            put("p_version", 0)
            put("p_key", key)
            put("p_reason", reason.trim())
        },
    )
}
