package com.financasdocasal.app.domain.money

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigInteger

class MoneyAndAllocationTest {

    @Test
    fun parseBrlToCentsHandlesBrazilianAndIsoFormatsWithoutFloat() {
        assertEquals(Cents(123456L), MoneyParser.parseBrlToCents("1.234,56").getOrThrow())
        assertEquals(Cents(1L), MoneyParser.parseBrlToCents("0,01").getOrThrow())
        assertEquals(Cents(-5000L), MoneyParser.parseBrlToCents("-50,00").getOrThrow())
        assertEquals(Cents(123456L), MoneyParser.parseBrlToCents("R$ 1.234,56").getOrThrow())
        assertEquals(Cents(123456L), MoneyParser.parseBrlToCents("1234.56").getOrThrow())
        assertEquals(Cents(999_999_999_999_999L), MoneyParser.parseBrlToCents("9.999.999.999.999,99").getOrThrow())
    }

    @Test
    fun parseBrlToCentsRejectsMalformedAndOverflowInputs() {
        assertTrue(MoneyParser.parseBrlToCents("").isFailure)
        assertTrue(MoneyParser.parseBrlToCents("abc").isFailure)
        assertTrue(MoneyParser.parseBrlToCents("12,345").isFailure)
        assertTrue(MoneyParser.parseBrlToCents("10000000000000,00").isFailure)
    }

    @Test
    fun parseDtoCentsPreservesNullAsUnknownNeverZero() {
        assertNull(MoneyParser.parseDtoCents(null))
        assertEquals(Cents(43000L), MoneyParser.parseDtoCents("43000"))
        assertEquals(Cents(-5000L), MoneyParser.parseDtoCents("-5000"))
    }

    @Test
    fun sumExactUsesBigIntegerWithoutLongOverflow() {
        val huge = Cents(Long.MAX_VALUE)
        val sum = MoneyParser.sumExact(listOf(huge, huge))
        assertEquals(BigInteger.valueOf(Long.MAX_VALUE).multiply(BigInteger.TWO), sum)
    }

    @Test
    fun formatBrlMasksFixedLengthInPrivacyModeAndLabelsUnknown() {
        assertEquals("R$ •••••", MoneyFormatter.formatBrl(Cents(1L), hidden = true))
        assertEquals("R$ •••••", MoneyFormatter.formatBrl(Cents(999_999_999L), hidden = true))
        assertEquals("R$ •••••", MoneyFormatter.formatBrl(null, hidden = true))
        assertEquals("Não informado", MoneyFormatter.formatBrl(null, hidden = false))
        assertEquals("R$ 1.234,56", MoneyFormatter.formatBrl(Cents(123456L), hidden = false))
        assertEquals("-R$ 50,00", MoneyFormatter.formatBrl(Cents(-5000L), hidden = false))
    }

    @Test
    fun splitByWeightsUsesLargestRemainderAndRejectsZeroTotalIncome() {
        val split = AllocationEngine.splitByWeights(Cents(80000L), listOf(700000L, 300000L)).getOrThrow()
        assertEquals(listOf(Cents(56000L), Cents(24000L)), split)

        val tied = AllocationEngine.splitByWeights(Cents(100L), listOf(1L, 1L, 1L)).getOrThrow()
        assertEquals(listOf(Cents(34L), Cents(33L), Cents(33L)), tied)
        assertEquals(100L, tied.sumOf { it.value })

        val zeroOneSide = AllocationEngine.splitByWeights(Cents(10000L), listOf(0L, 500000L)).getOrThrow()
        assertEquals(listOf(Cents(0L), Cents(10000L)), zeroOneSide)

        assertTrue(AllocationEngine.splitByWeights(Cents(10000L), listOf(0L, 0L)).isFailure)
    }

    @Test
    fun splitInstallmentsPlacesResidualCentsOnLastInstallments() {
        val installments = AllocationEngine.splitInstallments(Cents(100000L), 3).getOrThrow()
        assertEquals(listOf(Cents(33333L), Cents(33333L), Cents(33334L)), installments)
        assertEquals(100000L, installments.sumOf { it.value })
    }

    @Test
    fun cumulativeAllocationProtectsAgainstAlabamaParadoxOnCardBills() {
        val weights = listOf(1500L, 1500L, 900L, 500L, 500L, 200L)
        val capacities = weights.map { Cents(it) }
        val alreadyUsed = listOf(7L, 7L, 4L, 3L, 3L, 1L).map { Cents(it) }

        val delta = AllocationEngine.allocateCumulative(alreadyUsed, Cents(1L), capacities).getOrThrow()
        assertTrue(delta.all { it.value >= 0L })
        assertEquals(1L, delta.sumOf { it.value })
        delta.indices.forEach { i ->
            assertTrue(alreadyUsed[i].value + delta[i].value <= capacities[i].value)
        }
    }

    @Test
    fun normativeExampleE01ProducesExact430ReaisCreditForA() {
        val contributions = Cents(130000L) to Cents(30000L)
        val responsibilities = Cents(87000L) to Cents(73000L)
        val (creditA, creditB) = SettlementCalculator.computeNetCredit(contributions, responsibilities)
        assertEquals(Cents(43000L), creditA)
        assertEquals(Cents(-43000L), creditB)
        assertEquals(0L, creditA.value + creditB.value)
    }
}
