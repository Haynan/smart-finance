package com.financasdocasal.app.domain.dates

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate
import java.time.YearMonth

class CivilDateMathTest {

    @Test
    fun anchoredDueDatePreservesDay31AcrossShortAndLeapMonths() {
        assertEquals(LocalDate.of(2026, 1, 31), CivilDateMath.anchoredDueDate(31, YearMonth.of(2026, 1)))
        assertEquals(LocalDate.of(2026, 2, 28), CivilDateMath.anchoredDueDate(31, YearMonth.of(2026, 2)))
        assertEquals(LocalDate.of(2026, 3, 31), CivilDateMath.anchoredDueDate(31, YearMonth.of(2026, 3)))
        assertEquals(LocalDate.of(2026, 4, 30), CivilDateMath.anchoredDueDate(31, YearMonth.of(2026, 4)))
        assertEquals(LocalDate.of(2028, 2, 29), CivilDateMath.anchoredDueDate(31, YearMonth.of(2028, 2)))
    }

    @Test
    fun lastInstallmentDueDateMatchesExampleE04AndFin49() {
        val last = CivilDateMath.lastInstallmentDueDate(
            firstDue = LocalDate.of(2026, 12, 10),
            anchorDay = 10,
            installmentCount = 6,
        )
        assertEquals(LocalDate.of(2027, 5, 10), last)
    }
}
