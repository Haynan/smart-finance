package com.financasdocasal.app.domain.money

@JvmInline
value class Cents(val value: Long) : Comparable<Cents> {
    operator fun plus(other: Cents): Cents = Cents(Math.addExact(value, other.value))
    operator fun minus(other: Cents): Cents = Cents(Math.subtractExact(value, other.value))
    operator fun unaryMinus(): Cents = Cents(Math.negateExact(value))
    override fun compareTo(other: Cents): Int = value.compareTo(other.value)

    fun toDtoString(): String = value.toString()

    companion object {
        val ZERO = Cents(0L)
        const val MAX_STORED_MAGNITUDE = 999_999_999_999_999L
    }
}
