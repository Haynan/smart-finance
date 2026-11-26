package com.financasdocasal.app.domain.dates

import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

object CivilDateMath {
    private val ptBrLocale = Locale("pt", "BR")
    private val periodLabelFormatter = DateTimeFormatter.ofPattern("MMM/yyyy", ptBrLocale)
    private val brDateFormatter = DateTimeFormatter.ofPattern("dd/MM/yyyy", ptBrLocale)

    /**
     * FIN-29: Dia-âncora preservado (ex.: dia 31 vira 28/29 em fevereiro e volta a 31 em março).
     */
    fun anchoredDueDate(anchorDay: Int, period: YearMonth): LocalDate {
        require(anchorDay in 1..31) { "Dia-âncora deve estar entre 1 e 31." }
        val clampedDay = anchorDay.coerceAtMost(period.lengthOfMonth())
        return period.atDay(clampedDay)
    }

    /**
     * FIN-49: último_vencimento = primeiro_vencimento + (n - 1) meses com âncora civil.
     */
    fun lastInstallmentDueDate(
        firstDue: LocalDate,
        anchorDay: Int,
        installmentCount: Int,
    ): LocalDate {
        require(installmentCount in 1..360) { "Quantidade de parcelas fora do intervalo 1..360." }
        val targetPeriod = YearMonth.from(firstDue).plusMonths((installmentCount - 1).toLong())
        return anchoredDueDate(anchorDay, targetPeriod)
    }

    fun formatPeriod(period: YearMonth): String =
        period.format(periodLabelFormatter).replaceFirstChar { it.uppercase(ptBrLocale) }

    fun formatDateBr(date: LocalDate?): String = date?.format(brDateFormatter) ?: "Não informado"

    fun periodToIsoDate(period: YearMonth): String = period.atDay(1).toString()

    fun parsePeriod(raw: String): YearMonth =
        if (raw.length >= 7) YearMonth.parse(raw.substring(0, 7)) else YearMonth.now()
}
