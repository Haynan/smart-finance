package com.financasdocasal.app.domain.money

object SettlementCalculator {

    /**
     * FIN-22: Crédito do integrante C_i = P_i - R_i com conservação soma zero (C_A + C_B == 0).
     */
    fun computeNetCredit(
        contributions: Pair<Cents, Cents>,
        responsibilities: Pair<Cents, Cents>,
    ): Pair<Cents, Cents> {
        val totalContributions = contributions.first + contributions.second
        val totalResponsibilities = responsibilities.first + responsibilities.second
        require(totalContributions == totalResponsibilities) {
            "Contribuições (${totalContributions.value}) devem igualar responsabilidades financiadas (${totalResponsibilities.value})."
        }
        val creditA = contributions.first - responsibilities.first
        val creditB = contributions.second - responsibilities.second
        check(creditA.value + creditB.value == 0L) { "Soma dos créditos bilaterais deve ser zero." }
        return creditA to creditB
    }
}
