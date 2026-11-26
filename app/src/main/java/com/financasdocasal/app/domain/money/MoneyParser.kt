package com.financasdocasal.app.domain.money

import java.math.BigDecimal
import java.math.BigInteger

object MoneyParser {
    private val brlPattern = Regex("""^[+-]?(\d{1,3}(\.\d{3})*|\d+)(,\d{1,2})?$""")
    private val isoPattern = Regex("""^[+-]?\d+(\.\d{1,2})?$""")
    private val dtoIntPattern = Regex("""^[+-]?\d+$""")

    fun parseBrlToCents(raw: String): Result<Cents> {
        val cleaned = raw.trim()
            .replace("R$", "", ignoreCase = true)
            .replace("\u00A0", "")
            .replace(" ", "")
        if (cleaned.isEmpty()) {
            return Result.failure(IllegalArgumentException("Informe um valor monetário."))
        }
        val normalized = when {
            cleaned.contains(',') -> {
                if (!brlPattern.matches(cleaned)) {
                    return Result.failure(IllegalArgumentException("Formato monetário inválido: '$raw'."))
                }
                cleaned.replace(".", "").replace(',', '.')
            }
            isoPattern.matches(cleaned) -> cleaned
            brlPattern.matches(cleaned) -> cleaned.replace(".", "")
            else -> return Result.failure(IllegalArgumentException("Formato monetário inválido: '$raw'."))
        }
        return runCatching {
            val decimal = BigDecimal(normalized)
            if (decimal.scale() > 2) {
                throw IllegalArgumentException("Valor excede duas casas decimais.")
            }
            val scaled = decimal.movePointRight(2).toBigIntegerExact()
            val max = BigInteger.valueOf(Cents.MAX_STORED_MAGNITUDE)
            if (scaled.abs() > max) {
                throw IllegalArgumentException("Valor fora do limite suportado.")
            }
            Cents(scaled.toLong())
        }
    }

    fun parseDtoCents(raw: String?): Cents? {
        if (raw == null) return null
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || !dtoIntPattern.matches(trimmed)) return null
        val parsed = trimmed.toLongOrNull() ?: return null
        if (parsed == Long.MIN_VALUE || kotlin.math.abs(parsed) > Cents.MAX_STORED_MAGNITUDE) return null
        return Cents(parsed)
    }

    fun sumExact(values: List<Cents>): BigInteger =
        values.fold(BigInteger.ZERO) { acc, item -> acc.add(BigInteger.valueOf(item.value)) }
}
