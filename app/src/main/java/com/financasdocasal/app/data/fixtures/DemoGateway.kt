package com.financasdocasal.app.data.fixtures

import com.financasdocasal.app.data.remote.RemoteGateway
import com.financasdocasal.app.data.remote.SupabaseClientFactory
import com.financasdocasal.app.domain.model.*
import kotlinx.serialization.KSerializer
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Modo Demo sintético (somente leitura + prévia) com os exemplos normativos E01-E06.
 * Não duplica o motor SQL do PostgreSQL em memória; toda gravação exige conexão ao Supabase.
 */
class DemoGateway : RemoteGateway {
    private val json = SupabaseClientFactory.strictJson

    @Suppress("UNCHECKED_CAST")
    override suspend fun <T> selectViewRaw(
        viewName: String,
        queryParams: Map<String, String>,
        limit: Int,
        offset: Int,
        deserializer: KSerializer<List<T>>,
    ): CommandResult<List<T>> {
        val raw = when (viewName) {
            "accounts_read" -> json.encodeToString(DemoFixtures.accounts)
            "categories_read" -> json.encodeToString(DemoFixtures.categories)
            "income_periods_read" -> json.encodeToString(DemoFixtures.incomes)
            "review_transactions_read" -> json.encodeToString(DemoFixtures.transactions)
            "classification_rules_read" -> json.encodeToString(DemoFixtures.rules)
            "transfer_links_read" -> json.encodeToString(DemoFixtures.transfers)
            "duplicate_candidates_read" -> json.encodeToString(DemoFixtures.duplicates)
            "import_batches_read" -> json.encodeToString(DemoFixtures.importBatches)
            "card_bills_read" -> json.encodeToString(DemoFixtures.cardBills)
            "card_bill_items_read" -> json.encodeToString(DemoFixtures.cardBillItems)
            "card_purchase_plans_read" -> json.encodeToString(DemoFixtures.cardPurchasePlans)
            "recurrences_read" -> json.encodeToString(DemoFixtures.recurrences)
            "calendar_occurrences_read" -> json.encodeToString(DemoFixtures.calendarOccurrences)
            "calendar_notices_read" -> json.encodeToString(DemoFixtures.calendarNotices)
            "third_parties_read" -> json.encodeToString(DemoFixtures.thirdParties)
            "cash_loans_read" -> json.encodeToString(DemoFixtures.cashLoans)
            "third_party_cards_read" -> json.encodeToString(DemoFixtures.thirdPartyCards)
            "opening_balances_read" -> json.encodeToString(DemoFixtures.openingBalances)
            "audit_events" -> json.encodeToString(DemoFixtures.auditEvents)
            else -> "[]"
        }
        return CommandResult.Ok(json.decodeFromString(deserializer, raw))
    }

    override suspend fun <T> rpcRaw(
        name: String,
        params: JsonObject,
        deserializer: KSerializer<T>,
    ): CommandResult<T> {
        val readPayload: String? = when (name) {
            "read_monthly_settlement" -> json.encodeToString(DemoFixtures.monthlySettlement)
            "read_financial_report" -> json.encodeToString(DemoFixtures.financialReport)
            "read_monthly_plan" -> json.encodeToString(DemoFixtures.monthlyPlan)
            "list_reconciliation_targets" -> json.encodeToString(DemoFixtures.reconciliationTargets)
            "read_payment_candidates" -> json.encodeToString(DemoFixtures.paymentCandidates)
            "list_financial_evidence" -> json.encodeToString(DemoFixtures.evidenceItems)
            "list_purchase_funding_pending" -> json.encodeToString(DemoFixtures.fundingPending)
            "list_couple_reimbursement_links" -> json.encodeToString(DemoFixtures.reimbursementLinks)
            "read_period_closure" -> json.encodeToString(DemoFixtures.periodClosure)
            "read_operational_status" -> json.encodeToString(DemoFixtures.operationalStatus)
            else -> null
        }
        if (readPayload != null) {
            return CommandResult.Ok(json.decodeFromString(deserializer, readPayload))
        }
        if (name.startsWith("preview_")) {
            val previewObj = buildJsonObject {
                put("demoPreview", true)
                put("summary", "Prévia gerada no Modo Demo (E01–E06). Conecte ao Supabase para efetivar.")
            }
            return runCatching {
                CommandResult.Ok(json.decodeFromJsonElement(deserializer, previewObj))
            }.getOrElse {
                CommandResult.Failure(CommandErrorCode.FORBIDDEN, DEMO_WRITE_MESSAGE)
            }
        }
        return CommandResult.Failure(CommandErrorCode.FORBIDDEN, DEMO_WRITE_MESSAGE)
    }

    override suspend fun <T> invokeFunctionRaw(
        functionName: String,
        body: JsonObject,
        deserializer: KSerializer<T>,
    ): CommandResult<T> = CommandResult.Failure(CommandErrorCode.FORBIDDEN, DEMO_WRITE_MESSAGE)

    override suspend fun invokeFunctionBytes(
        functionName: String,
        body: JsonObject,
    ): CommandResult<ByteArray> = CommandResult.Failure(CommandErrorCode.FORBIDDEN, DEMO_WRITE_MESSAGE)

    override suspend fun uploadBinaryPut(
        uploadUrl: String,
        mimeType: String,
        bytes: ByteArray,
    ): CommandResult<Unit> = CommandResult.Failure(CommandErrorCode.FORBIDDEN, DEMO_WRITE_MESSAGE)

    companion object {
        const val DEMO_WRITE_MESSAGE = "Modo demonstração — conecte ao Supabase para salvar alterações."
    }
}

object DemoFixtures {
    val accounts = listOf(
        AccountDto("acc-a", "hh-demo", "Conta Corrente A", "BANK", "INDIVIDUAL", "m-a", "BRL", "485000", "2026-11-26", 1),
        AccountDto("acc-b", "hh-demo", "Conta Corrente B", "BANK", "INDIVIDUAL", "m-b", "BRL", "312000", "2026-11-26", 1),
        AccountDto("acc-joint", "hh-demo", "Conta Conjunta Casa", "BANK", "JOINT", null, "BRL", "250000", "2026-11-26", 1),
        AccountDto("acc-cash", "hh-demo", "Carteira Espécie", "CASH", "INDIVIDUAL", "m-a", "BRL", "42000", "2026-11-26", 1),
        AccountDto("acc-card-a", "hh-demo", "Cartão Azul A", "CREDIT_CARD", "INDIVIDUAL", "m-a", "BRL", null, null, 1),
    )

    val categories = listOf(
        CategoryDto("cat-moradia", "Moradia", "CONSUMPTION"),
        CategoryDto("cat-mercado", "Supermercado", "CONSUMPTION"),
        CategoryDto("cat-lazer", "Alimentação e Lazer", "CONSUMPTION"),
        CategoryDto("cat-servicos", "Internet e Serviços", "CONSUMPTION"),
        CategoryDto("cat-seguro", "Seguros", "CONSUMPTION"),
        CategoryDto("cat-eletro", "Eletrodomésticos", "CONSUMPTION"),
    )

    val incomes = listOf(
        IncomePeriodDto("inc-a", "m-a", "2026-11-01", "700000", confirmed = true, version = 1),
        IncomePeriodDto("inc-b", "m-b", "2026-11-01", "300000", confirmed = true, version = 1),
    )

    val transactions = listOf(
        ReviewTransactionDto("tx-1", "acc-a", "Conta Corrente A", "BANK", "Supermercado Central (E01 70/30)", "100000", "BRL", null, null, "DEBIT", "2026-11-05", "2026-11-01", "IMPORT", "POSTED", "EXPENSE", "REVIEWED", false, "INCOME_RATIO", "cat-mercado", "m-a", true, "ob-1", 1),
        ReviewTransactionDto("tx-2", "acc-b", "Conta Corrente B", "BANK", "Jantar Aniversário (E01 50/50)", "20000", "BRL", null, null, "DEBIT", "2026-11-08", "2026-11-01", "IMPORT", "POSTED", "EXPENSE", "REVIEWED", false, "HALF", "cat-lazer", "m-b", true, "ob-2", 1),
        ReviewTransactionDto("tx-3", "acc-a", "Conta Corrente A", "BANK", "Compra Pessoal B (E01)", "30000", "BRL", null, null, "DEBIT", "2026-11-10", "2026-11-01", "MANUAL", "POSTED", "EXPENSE", "REVIEWED", false, "PERSONAL_B", "cat-lazer", "m-a", true, "ob-3", 1),
        ReviewTransactionDto("tx-4", "acc-b", "Conta Corrente B", "BANK", "Internet Fibra (E01 70/30)", "10000", "BRL", null, null, "DEBIT", "2026-11-12", "2026-11-01", "IMPORT", "POSTED", "EXPENSE", "PENDING", true, "INCOME_RATIO", "cat-servicos", "m-b", false, null, 1),
        ReviewTransactionDto("tx-5", "acc-card-a", "Cartão Azul A", "CREDIT_CARD", "Compra Internacional USD (pendente BRL)", null, "BRL", "4900", "USD", "DEBIT", "2026-11-14", "2026-11-01", "IMPORT", "PENDING", "EXPENSE", "PENDING", true, null, null, null, false, null, 1),
    )

    val rules = listOf(
        ClassificationRuleDto("rule-1", "Supermercado → 70/30 Renda", "SUGGEST", 100, true, false, 1),
        ClassificationRuleDto("rule-2", "Internet Fibra → 70/30 Renda", "AUTO", 80, true, true, 1),
    )

    val transfers = listOf(
        TransferLinkDto("tr-1", "CARD_PAYMENT", "ACTIVE", "120000", "tx-out-1", "tx-in-1", "m-a", null, false, 1),
        TransferLinkDto("tr-2", "COUPLE_SETTLEMENT", "PENDING_COUNTERPARTY", "43000", "tx-out-2", null, "m-b", "m-a", true, 1),
    )

    val duplicates = listOf(
        DuplicateCandidateDto("dup-1", "acc-a", "tx-3", "tx-3-imp", "HEURISTIC", "30000", "OPEN", 1),
    )

    val importBatches = listOf(
        ImportBatchDto("batch-1", "acc-a", "OFX", "COMMITTED", 24, 21, 2, 1, 1, null, 1),
    )

    val cardBills = listOf(
        CardBillDto("bill-1", "acc-card-a", "Cartão Azul A", "2026-11-20", "2026-11-28", "100000", "80000", "20000", 4, 1, 1, "INCOMPLETE", false, 1),
        CardBillDto("bill-2", "acc-card-a", "Cartão Azul A", null, "2026-12-28", null, "20000", null, 1, 0, 0, "UNKNOWN", false, 1),
    )

    val cardBillItems = listOf(
        CardBillItemDto("bi-1", "bill-1", "TRANSACTION", "Parcela 1/6 Notebook (1.200/6)", "20000", "INCOME_RATIO", false),
        CardBillItemDto("bi-2", "bill-1", "TRANSACTION", "Mercado da Semana", "60000", "INCOME_RATIO", false),
        CardBillItemDto("bi-3", "bill-1", "TRANSACTION", "Assinatura USD sem BRL", null, null, true),
    )

    val cardPurchasePlans = listOf(
        CardPurchasePlanDto("plan-1", "acc-card-a", "Notebook Trabalho (6x R$ 200,00)", "120000", 6, "2026-11-02", "2026-11-01", "2026-11-28", "2027-04-28", 1),
    )

    val recurrences = listOf(
        RecurrenceDto("rec-1", "Moradia / prestação contratual não decomposta (E02)", "ADJUSTABLE", "cat-moradia", "acc-a", 1, "2026-01-01", "2026-01-10", "262500", null, "IPCA (informativo)", 11, 2),
        RecurrenceDto("rec-2", "Condomínio", "FIXED", "cat-moradia", "acc-joint", 1, "2026-01-01", "2026-01-15", "60000", null, null, null, 1),
        RecurrenceDto("rec-3", "Internet Fibra", "FIXED", "cat-servicos", "acc-b", 1, "2026-01-01", "2026-01-20", "12000", null, null, null, 1),
        RecurrenceDto("rec-4", "Seguro Residencial", "VARIABLE", "cat-seguro", "acc-a", 1, "2026-01-01", "2026-01-25", null, "18000", null, null, 1),
    )

    val calendarOccurrences = listOf(
        CalendarOccurrenceDto("occ-1", "rec-1", "ob-fin", "Financiamento Moradia (E02)", "ADJUSTABLE", "2026-11-01", "2026-11-10", "262500", "268000", "0", "SETTLED", "COMPLETE", false, 1),
        CalendarOccurrenceDto("occ-2", "rec-2", "ob-cond", "Condomínio", "FIXED", "2026-11-01", "2026-11-15", "60000", "60000", "0", "SETTLED", "COMPLETE", false, 1),
        CalendarOccurrenceDto("occ-3", "rec-3", "ob-net", "Internet Fibra (desconto R$ 5)", "FIXED", "2026-11-01", "2026-11-20", "12000", "11500", "0", "SETTLED", "COMPLETE", false, 1),
        CalendarOccurrenceDto("occ-4", "rec-4", "ob-seg", "Seguro Residencial (sem pagamento localizado)", "VARIABLE", "2026-11-01", "2026-11-25", "18000", "0", "18000", "OPEN", "COMPLETE", true, 1),
    )

    val calendarNotices = listOf(
        CalendarNoticeDto("not-1", "UNMATCHED_PAYMENT", "Seguro Residencial vencido sem pagamento localizado (não comprova inadimplência)", "2026-11-25", "occ-4"),
        CalendarNoticeDto("not-2", "CONTRACT_REVIEW", "Revisão anual informativa do índice de Moradia prevista para novembro", "2026-11-10", "rec-1"),
    )

    val monthlyPlan = MonthlyPlanSummary(
        period = "2026-11-01",
        confirmedIncomeCents = 1000000L,
        plannedReceiptsCents = 1000000L,
        totalConsumptionCents = 352500L,
        totalFinancingCents = 40000L,
        knownCashBalanceCents = 1089000L,
        categories = listOf(
            MonthlyBudgetCategoryItem("cat-moradia", "Moradia", 330000L, 322500L),
            MonthlyBudgetCategoryItem("cat-mercado", "Supermercado", 120000L, 100000L),
            MonthlyBudgetCategoryItem("cat-servicos", "Internet e Serviços", 15000L, 11500L),
            MonthlyBudgetCategoryItem("cat-seguro", "Seguros", 20000L, 18000L),
        ),
    )

    val reconciliationTargets = listOf(
        ReconciliationTargetDto("ob-fin", "Financiamento Moradia (E02)", "2026-11-01", "2026-11-10", 250000L, 262500L, 268000L, 268000L, 0L, "COMPLETE", 1),
        ReconciliationTargetDto("ob-seg", "Seguro Residencial (E03)", "2026-11-01", "2026-11-25", 18000L, 18000L, 18000L, 0L, 18000L, "COMPLETE", 1),
    )

    val paymentCandidates = listOf(
        PaymentCandidateDto(
            transactionId = "tx-cand-1",
            accountName = "Conta Corrente A",
            civilDate = "2026-11-25",
            description = "SEGURADORA BRASIL DEB",
            cents = 18000L,
            status = "POSTED",
            score = 85,
            label = "Correspondência forte",
            reasons = listOf("Referência vinculada (+40)", "Beneficiário confirmado (+30)", "Conta habitual (+10)", "Valor exato (+5)"),
            eligible = true,
        ),
        PaymentCandidateDto(
            transactionId = "tx-cand-2",
            accountName = "Conta Corrente B",
            civilDate = "2026-11-26",
            description = "AGENDAMENTO SEGURO",
            cents = 18000L,
            status = "PENDING",
            score = 45,
            label = "Conferir correspondência",
            reasons = listOf("Beneficiário confirmado (+30)", "Data próxima (+10)", "Agendamento não liquidado"),
            eligible = false,
        ),
    )

    val evidenceItems = listOf(
        EvidenceItemDto("ev-1", "comprovante-financiamento-nov.pdf", "application/pdf", 248_120, "ACTIVE", 1),
    )

    val thirdParties = listOf(
        ThirdPartyDto("tp-1", "Carlos (Amigo)"),
        ThirdPartyDto("tp-2", "Marina (Irmã)"),
    )

    val cashLoans = listOf(
        CashLoanDto("loan-1", "Carlos (Amigo)", "Empréstimo Eletrodoméstico (E06)", "120000", 1, "2026-12-10", "2026-12-10", "2026-12-10", "ACTIVE", 1),
    )

    val thirdPartyCards = listOf(
        ThirdPartyCardDto("tpc-1", "Marina (Irmã)", "Geladeira Cartão Emprestado (E04 — 2/6 pagas)", "160000", 4, "2027-05-10", "2027-05-10", "2027-02-10", "ACTIVE", 1),
        ThirdPartyCardDto("tpc-2", "Carlos (Amigo)", "TV 6x compra / 3x reembolso (E05)", "240000", 3, "2027-05-10", "2027-02-10", "2026-12-10", "ACTIVE", 1),
    )

    val fundingPending = listOf(
        FundingPendingDto("ob-geladeira-e06", "Compra financiada por empréstimo (E06)", 120000L, "loan-1", "Carlos (Amigo)", 120000L),
    )

    val monthlySettlement = MonthlySettlementSummary(
        period = "2026-11-01",
        memberAName = "Integrante A",
        memberBName = "Integrante B",
        netCreditACents = 43000L,
        netCreditBCents = -43000L,
        provisionalCreditACents = 0L,
        forecastedPendingCents = 18000L,
        externalDebtCents = 520000L,
        lines = listOf(
            SettlementLineDto("sl-1", "Supermercado compartilhado 70/30 (E01)", "2026-11-05", "Pago por A", 100000L, 30000L, -30000L),
            SettlementLineDto("sl-2", "Jantar compartilhado 50/50 (E01)", "2026-11-08", "Pago por B", 20000L, -10000L, 10000L),
            SettlementLineDto("sl-3", "Compra pessoal de B (E01)", "2026-11-10", "Pago por A", 30000L, 30000L, -30000L),
            SettlementLineDto("sl-4", "Internet compartilhada 70/30 (E01)", "2026-11-12", "Pago por B", 10000L, -7000L, 7000L),
        ),
    )

    val openingBalances = listOf(
        OpeningBalanceDto("open-1", "0", "0", "2026-11-01", "ACCEPTED", 1),
    )

    val reimbursementLinks = listOf(
        ReimbursementLinkDto("tr-2", "2026-11-26", 43000L, "Integrante B", "Integrante A", "PENDING", 1),
    )

    val periodClosure = PeriodClosureSummary(
        period = "2026-11-01",
        closed = false,
        version = 1,
        stamp = "demo-2026-11-v1",
        unclassifiedCount = 2,
        unexplainedDiffCount = 0,
        unlinkedFundingCount = 0,
        reportedPaymentsCount = 0,
        incomeConfirmed = true,
        blockingIntegrityErrors = emptyList(),
    )

    val financialReport = FinancialReportSummary(
        period = "2026-11-01",
        consumptionCents = 352500L,
        cashOutflowCents = 339500L,
        expectedCents = 352500L,
        paidCents = 339500L,
        avoidableCents = 5500L,
        discountCents = 500L,
        adjustmentCents = 12500L,
        unmatchedExpectedCents = 18000L,
        externalDebtCents = 520000L,
        confirmedIncomeCents = 1000000L,
        byCategory = listOf(
            CategoryExpenseItem("cat-moradia", "Moradia", 322500L),
            CategoryExpenseItem("cat-seguro", "Seguros", 18000L),
            CategoryExpenseItem("cat-servicos", "Internet e Serviços", 12000L),
        ),
    )

    val auditEvents = listOf(
        AuditEventDto("aud-1", "income_period.set", "inc-a", "Renda confirmada novembro 2026 (70/30)", "2026-11-01T10:00:00Z"),
        AuditEventDto("aud-2", "difference.recorded", "ob-fin", "E02: reajuste R$ 125,00 + multa evitável R$ 55,00", "2026-11-11T14:30:00Z"),
    )

    val operationalStatus = OperationalStatusSummary(
        activeConnections = 0,
        pendingJobs = 0,
        failedJobs = 0,
        lastSyncLabel = "Modo Demo Sintético (E01–E06) · Somente leitura",
        freePlanConfirmed = true,
    )
}
