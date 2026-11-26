package com.financasdocasal.app.data.remote

import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

internal object SupabaseJsonHelpers {
    fun <T> decodeRowsOrArray(
        element: JsonElement,
        itemSerializer: KSerializer<T>,
        json: Json = SupabaseClientFactory.strictJson,
    ): List<T> {
        val listElement = when (element) {
            is JsonArray -> element
            is JsonObject -> element["rows"] ?: element["items"] ?: JsonArray(emptyList())
            else -> JsonArray(emptyList())
        }
        return json.decodeFromJsonElement(ListSerializer(itemSerializer), listElement)
    }

    fun JsonObject.str(vararg keys: String): String? {
        for (k in keys) {
            val v = (this[k] as? JsonPrimitive)?.contentOrNull
            if (!v.isNullOrBlank()) return v
        }
        return null
    }

    fun JsonObject.longVal(vararg keys: String): Long? {
        for (k in keys) {
            val prim = this[k] as? JsonPrimitive ?: continue
            if (prim is JsonNull) continue
            prim.longOrNull?.let { return it }
            prim.contentOrNull?.trim()?.toLongOrNull()?.let { return it }
        }
        return null
    }

    fun JsonObject.intVal(vararg keys: String): Int? {
        for (k in keys) {
            val prim = this[k] as? JsonPrimitive ?: continue
            if (prim is JsonNull) continue
            prim.intOrNull?.let { return it }
            prim.contentOrNull?.trim()?.toIntOrNull()?.let { return it }
        }
        return null
    }

    fun JsonObject.boolVal(vararg keys: String): Boolean? {
        for (k in keys) {
            val prim = this[k] as? JsonPrimitive ?: continue
            if (prim is JsonNull) continue
            prim.booleanOrNull?.let { return it }
        }
        return null
    }

    fun JsonObject.obj(vararg keys: String): JsonObject? {
        for (k in keys) {
            val o = this[k] as? JsonObject
            if (o != null) return o
        }
        return null
    }
}
