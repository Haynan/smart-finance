package com.financasdocasal.app.domain.money

import java.math.BigInteger

enum class ResponsibilityMode {
    PERSONAL_A,
    PERSONAL_B,
    INCOME_RATIO,
    HALF,
    CUSTOM_PERCENT,
    CUSTOM_AMOUNT,
}

object AllocationEngine {

    /**
     * FIN-04: Distribuição por maiores restos usando pesos inteiros exatos (BigInteger)
     * e desempate determinístico pela ordem estável dos integrantes.
     */
    fun splitByWeights(total: Cents, weights: List<Long>): Result<List<Cents>> {
        if (total.value < 0L) {
            return Result.failure(IllegalArgumentException("Total negativo não permitido para rateio."))
        }
        if (weights.isEmpty()) {
            return Result.failure(IllegalArgumentException("Informe ao menos um peso para rateio."))
        }
        if (weights.any { it < 0L }) {
            return Result.failure(IllegalArgumentException("Peso negativo não permitido."))
        }
        val totalWeight = weights.fold(BigInteger.ZERO) { acc, w -> acc.add(BigInteger.valueOf(w)) }
        if (totalWeight <= BigInteger.ZERO) {
            return Result.failure(IllegalArgumentException("Soma dos pesos deve ser positiva (renda total zero bloqueia rateio proporcional)."))
        }
        val totalBig = BigInteger.valueOf(total.value)
        val quotients = LongArray(weights.size)
        val remainders = Array(weights.size) { BigInteger.ZERO }
        var assigned = 0L
        for (i in weights.indices) {
            val numerator = totalBig.multiply(BigInteger.valueOf(weights[i]))
            val (q, r) = numerator.divideAndRemainder(totalWeight)
            require(q.bitLength() <= 63) { "Quociente monetário excede 64 bits." }
            quotients[i] = q.toLong()
            remainders[i] = r
            assigned += quotients[i]
        }
        var remaining = (total.value - assigned).toInt()
        val order = weights.indices.sortedWith(
            compareByDescending<Int> { remainders[it] }.thenBy { it },
        )
        for (idx in order) {
            if (remaining <= 0) break
            quotients[idx] += 1L
            remaining -= 1
        }
        return Result.success(quotients.map { Cents(it) })
    }

    /**
     * FIN-04: Parcelamento determinístico colocando centavos residuais nas últimas parcelas.
     */
    fun splitInstallments(total: Cents, count: Int): Result<List<Cents>> {
        if (count !in 1..1200) {
            return Result.failure(IllegalArgumentException("Quantidade de parcelas fora do intervalo 1..1200."))
        }
        if (total.value < count) {
            return Result.failure(IllegalArgumentException("Total deve ser ao menos 1 centavo por parcela."))
        }
        val base = total.value / count
        val residual = (total.value % count).toInt()
        val result = MutableList(count) { idx ->
            val extra = if (idx >= count - residual) 1L else 0L
            Cents(base + extra)
        }
        return Result.success(result)
    }

    /**
     * FIN-06 / US-06-03: Alocação proporcional cumulativa para faturas e pagamentos parciais,
     * resistente ao paradoxo do Alabama (sem deltas negativos e respeitando capacidades).
     */
    fun allocateCumulative(
        alreadyUsed: List<Cents>,
        newPayment: Cents,
        capacities: List<Cents>,
    ): Result<List<Cents>> {
        if (alreadyUsed.size != capacities.size || capacities.isEmpty()) {
            return Result.failure(IllegalArgumentException("Listas de uso e capacidade incompatíveis."))
        }
        if (newPayment.value < 0L) {
            return Result.failure(IllegalArgumentException("Pagamento negativo não permitido."))
        }
        val openBalances = capacities.indices.map { i ->
            val open = capacities[i].value - alreadyUsed[i].value
            if (open < 0L) return Result.failure(IllegalArgumentException("Uso excede capacidade no item $i."))
            open
        }
        val totalOpenBig = openBalances.fold(BigInteger.ZERO) { acc, v -> acc.add(BigInteger.valueOf(v)) }
        val newPaymentBig = BigInteger.valueOf(newPayment.value)
        if (newPaymentBig > totalOpenBig) {
            return Result.failure(IllegalArgumentException("Pagamento excede saldo aberto total."))
        }
        if (newPayment.value == 0L) {
            return Result.success(List(capacities.size) { Cents.ZERO })
        }
        val alreadyUsedSumBig = alreadyUsed.fold(BigInteger.ZERO) { acc, v -> acc.add(BigInteger.valueOf(v.value)) }
        val cumulativeBig = alreadyUsedSumBig.add(newPaymentBig)
        val maxMag = BigInteger.valueOf(Cents.MAX_STORED_MAGNITUDE)
        if (cumulativeBig > maxMag) {
            return Result.failure(IllegalArgumentException("Somatório cumulativo excede o limite suportado."))
        }
        val cumulativeTargetTotal = Cents(cumulativeBig.toLong())
        val targets = splitByWeights(cumulativeTargetTotal, capacities.map { it.value }).getOrElse {
            return Result.failure(it)
        }
        val positiveDeltas = capacities.indices.map { i ->
            val diff = targets[i].value - alreadyUsed[i].value
            diff.coerceAtLeast(0L).coerceAtMost(openBalances[i])
        }
        val sumPositiveBig = positiveDeltas.fold(BigInteger.ZERO) { acc, v -> acc.add(BigInteger.valueOf(v)) }
        val allocated = when {
            sumPositiveBig == newPaymentBig -> positiveDeltas
            sumPositiveBig > newPaymentBig -> {
                splitByWeights(newPayment, positiveDeltas).getOrElse { return Result.failure(it) }
                    .mapIndexed { i, c -> c.value.coerceAtMost(openBalances[i]) }
            }
            else -> {
                val extraNeeded = Cents(newPaymentBig.subtract(sumPositiveBig).toLong())
                val remainingOpen = capacities.indices.map { i -> openBalances[i] - positiveDeltas[i] }
                val extra = splitByWeights(extraNeeded, remainingOpen).getOrElse { return Result.failure(it) }
                capacities.indices.map { i -> positiveDeltas[i] + extra[i].value }
            }
        }
        return Result.success(allocated.map { Cents(it) })
    }
}
