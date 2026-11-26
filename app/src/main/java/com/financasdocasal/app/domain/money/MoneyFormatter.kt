package com.financasdocasal.app.domain.money

import java.math.BigInteger

object MoneyFormatter {
    const val PRIVACY_MASK = "R$ •••••"
    const val UNKNOWN_LABEL = "Não informado"

    fun formatBrl(cents: Cents?, hidden: Boolean = false): String {
        if (hidden) return PRIVACY_MASK
        if (cents == null) return UNKNOWN_LABEL
        return formatExactCents(BigInteger.valueOf(cents.value), hidden = false)
    }

    fun formatExactCents(cents: BigInteger?, hidden: Boolean = false): String {
        if (hidden) return PRIVACY_MASK
        if (cents == null) return UNKNOWN_LABEL
        val negative = cents.signum() < 0
        val abs = cents.abs()
        val hundred = BigInteger.valueOf(100L)
        val (reais, centPart) = abs.divideAndRemainder(hundred)
        val reaisFormatted = formatBrazilianInteger(reais.toString())
        val centFormatted = centPart.toString().padStart(2, '0')
        val sign = if (negative) "-" else ""
        return "${sign}R$ $reaisFormatted,$centFormatted"
    }

    private fun formatBrazilianInteger(digits: String): String {
        val sb = StringBuilder()
        var count = 0
        for (i in digits.length - 1 downTo 0) {
            if (count > 0 && count % 3 == 0) sb.append('.')
            sb.append(digits[i])
            count++
        }
        return sb.reverse().toString()
    }
}
