package com.financasdocasal.app.domain.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class AccountDto(
    val id: String,
    @SerialName("household_id") val householdId: String = "",
    val name: String,
    val type: String, // BANK, CASH, CREDIT_CARD
    val ownership: String = "INDIVIDUAL", // INDIVIDUAL, JOINT
    @SerialName("owner_id") val ownerId: String? = null,
    val currency: String = "BRL",
    @SerialName("balance_cents") val balanceCents: String? = null,
    @SerialName("balance_date") val balanceDate: String? = null,
    val version: Int = 1,
)

@Serializable
data class CategoryDto(
    val id: String,
    val name: String,
    val kind: String = "CONSUMPTION",
    val archived: Boolean = false,
    val version: Int = 1,
)

@Serializable
data class IncomePeriodDto(
    val id: String,
    @SerialName("member_id") val memberId: String,
    val period: String,
    val cents: String? = null,
    val confirmed: Boolean = false,
    val version: Int = 1,
)

@Serializable
data class ReviewTransactionDto(
    val id: String,
    @SerialName("account_id") val accountId: String = "",
    @SerialName("account_name") val accountName: String = "",
    @SerialName("account_type") val accountType: String = "BANK",
    val description: String = "",
    val cents: String? = null,
    val currency: String = "BRL",
    @SerialName("original_cents") val originalCents: String? = null,
    @SerialName("original_currency") val originalCurrency: String? = null,
    val direction: String = "DEBIT",
    @SerialName("civil_date") val civilDate: String = "",
    val period: String? = null,
    val source: String = "MANUAL",
    val status: String = "POSTED",
    @SerialName("economic_type") val economicType: String = "EXPENSE",
    @SerialName("review_state") val reviewState: String = "PENDING",
    @SerialName("needs_review") val needsReview: Boolean = false,
    val responsibility: String? = null,
    @SerialName("category_id") val categoryId: String? = null,
    @SerialName("payer_id") val payerId: String? = null,
    @SerialName("has_obligation") val hasObligation: Boolean = false,
    @SerialName("obligation_id") val obligationId: String? = null,
    val version: Int = 1,
)

@Serializable
data class ClassificationRuleDto(
    val id: String,
    val name: String,
    val mode: String = "SUGGEST", // SUGGEST, AUTO
    val priority: Int = 10,
    val active: Boolean = true,
    @SerialName("date_basis_confirmed") val dateBasisConfirmed: Boolean = false,
    val version: Int = 1,
)

@Serializable
data class TransferLinkDto(
    val id: String,
    val kind: String, // OWN_TRANSFER, CARD_PAYMENT, COUPLE_SETTLEMENT
    val state: String = "ACTIVE",
    val cents: String? = null,
    @SerialName("outgoing_transaction_id") val outgoingTransactionId: String? = null,
    @SerialName("incoming_transaction_id") val incomingTransactionId: String? = null,
    @SerialName("from_member_id") val fromMemberId: String? = null,
    @SerialName("to_member_id") val toMemberId: String? = null,
    @SerialName("needs_review") val needsReview: Boolean = false,
    val version: Int = 1,
)

@Serializable
data class DuplicateCandidateDto(
    val id: String,
    @SerialName("account_id") val accountId: String = "",
    @SerialName("first_transaction_id") val firstTransactionId: String = "",
    @SerialName("second_transaction_id") val secondTransactionId: String = "",
    @SerialName("match_kind") val matchKind: String = "HEURISTIC",
    @SerialName("matched_value") val matchedValue: String? = null,
    val state: String = "OPEN",
    val version: Int = 1,
)

@Serializable
data class ImportBatchDto(
    val id: String,
    @SerialName("account_id") val accountId: String = "",
    val format: String = "CSV",
    val state: String = "COMMITTED",
    @SerialName("total_rows") val totalRows: Int = 0,
    val inserted: Int = 0,
    val unchanged: Int = 0,
    val review: Int = 0,
    val candidates: Int = 0,
    @SerialName("undone_at") val undoneAt: String? = null,
    val version: Int = 1,
)

@Serializable
data class CardBillDto(
    val id: String,
    @SerialName("account_id") val accountId: String,
    @SerialName("account_name") val accountName: String = "",
    @SerialName("closing_date") val closingDate: String? = null,
    @SerialName("due_date") val dueDate: String? = null,
    @SerialName("total_cents") val totalCents: String? = null,
    @SerialName("known_items_cents") val knownItemsCents: String? = null,
    @SerialName("unexplained_cents") val unexplainedCents: String? = null,
    @SerialName("item_count") val itemCount: Int = 0,
    @SerialName("unknown_item_count") val unknownItemCount: Int = 0,
    @SerialName("pending_review_count") val pendingReviewCount: Int = 0,
    @SerialName("coverage_state") val coverageState: String = "UNKNOWN",
    @SerialName("source_changed") val sourceChanged: Boolean = false,
    val version: Int = 1,
)

@Serializable
data class CardBillItemDto(
    val id: String,
    @SerialName("bill_id") val billId: String,
    val kind: String = "TRANSACTION",
    val description: String = "",
    val cents: String? = null,
    val responsibility: String? = null,
    @SerialName("needs_review") val needsReview: Boolean = false,
)

@Serializable
data class CardPurchasePlanDto(
    val id: String,
    @SerialName("account_id") val accountId: String? = null,
    val description: String,
    @SerialName("total_cents") val totalCents: String? = null,
    @SerialName("installment_count") val installmentCount: Int = 1,
    @SerialName("contract_date") val contractDate: String? = null,
    @SerialName("first_period") val firstPeriod: String? = null,
    @SerialName("first_due_date") val firstDueDate: String? = null,
    @SerialName("last_due_date") val lastDueDate: String? = null,
    val version: Int = 1,
)

@Serializable
data class RecurrenceDto(
    val id: String,
    val description: String,
    val kind: String = "FIXED", // FIXED, ADJUSTABLE, VARIABLE
    @SerialName("category_id") val categoryId: String = "",
    @SerialName("account_id") val accountId: String? = null,
    @SerialName("interval_months") val intervalMonths: Int = 1,
    @SerialName("first_period") val firstPeriod: String = "",
    @SerialName("first_due_date") val firstDueDate: String = "",
    @SerialName("regular_cents") val regularCents: String? = null,
    @SerialName("estimated_cents") val estimatedCents: String? = null,
    @SerialName("adjustment_index") val adjustmentIndex: String? = null,
    @SerialName("review_month") val reviewMonth: Int? = null,
    val version: Int = 1,
)

@Serializable
data class CalendarOccurrenceDto(
    val id: String,
    @SerialName("recurrence_id") val recurrenceId: String = "",
    @SerialName("obligation_id") val obligationId: String? = null,
    val description: String,
    val kind: String = "FIXED",
    val period: String = "",
    @SerialName("due_date") val dueDate: String = "",
    @SerialName("expected_cents") val expectedCents: String? = null,
    @SerialName("paid_cents") val paidCents: String? = null,
    @SerialName("remaining_cents") val remainingCents: String? = null,
    @SerialName("payment_status") val paymentStatus: String = "OPEN",
    @SerialName("explanation_status") val explanationStatus: String? = null,
    val overdue: Boolean = false,
    val version: Int = 1,
)

@Serializable
data class CalendarNoticeDto(
    val id: String = "",
    val kind: String = "",
    val label: String = "",
    @SerialName("event_on") val eventOn: String? = null,
    @SerialName("entity_id") val entityId: String? = null,
)

@Serializable
data class MonthlyBudgetCategoryItem(
    val categoryId: String,
    val categoryName: String,
    val limitCents: Long? = null,
    val spentCents: Long = 0L,
)

@Serializable
data class MonthlyPlanSummary(
    val period: String,
    val confirmedIncomeCents: Long? = null,
    val plannedReceiptsCents: Long = 0L,
    val totalConsumptionCents: Long = 0L,
    val totalFinancingCents: Long = 0L,
    val knownCashBalanceCents: Long? = null,
    val categories: List<MonthlyBudgetCategoryItem> = emptyList(),
)

@Serializable
data class ReconciliationTargetDto(
    val obligationId: String,
    val description: String,
    val period: String,
    val dueDate: String,
    val originalExpectedCents: Long,
    val regularExpectedCents: Long,
    val adjustedDueCents: Long,
    val paidCents: Long,
    val remainingCents: Long,
    val explanationStatus: String = "COMPLETE",
    val version: Int = 1,
)

@Serializable
data class PaymentCandidateDto(
    val transactionId: String,
    val accountName: String,
    val civilDate: String,
    val description: String,
    val cents: Long,
    val status: String = "POSTED",
    val score: Int = 0,
    val label: String = "Conferir correspondência",
    val reasons: List<String> = emptyList(),
    val eligible: Boolean = true,
)

@Serializable
data class EvidenceItemDto(
    val id: String,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Int,
    val state: String = "ACTIVE",
    val version: Int = 1,
)

@Serializable
data class ThirdPartyDto(
    val id: String,
    val name: String,
)

@Serializable
data class CashLoanDto(
    val id: String,
    @SerialName("creditor_name") val creditorName: String,
    val description: String,
    @SerialName("open_cents") val openCentsRaw: String? = null,
    @SerialName("remaining_installments") val remainingInstallments: Int? = null,
    @SerialName("first_due_date") val firstDueDate: String? = null,
    @SerialName("last_due_date") val lastDueDate: String? = null,
    @SerialName("next_due_date") val nextDueDate: String? = null,
    @SerialName("agreement_status") val agreementStatus: String? = "ACTIVE",
    @SerialName("agreement_version") val agreementVersion: Int = 1,
) {
    val openCents: Long? get() = com.financasdocasal.app.domain.money.MoneyParser.parseDtoCents(openCentsRaw)?.value
}

@Serializable
data class ThirdPartyCardDto(
    val id: String,
    @SerialName("creditor_name") val creditorName: String,
    val description: String,
    @SerialName("open_cents") val openCentsRaw: String? = null,
    @SerialName("remaining_installments") val remainingInstallments: Int? = null,
    @SerialName("acquisition_last_due_date") val acquisitionLastDueDate: String? = null,
    @SerialName("repayment_last_due_date") val repaymentLastDueDate: String? = null,
    @SerialName("next_due_date") val nextDueDate: String? = null,
    @SerialName("agreement_status") val agreementStatus: String? = "ACTIVE",
    @SerialName("agreement_version") val agreementVersion: Int = 1,
) {
    val openCents: Long? get() = com.financasdocasal.app.domain.money.MoneyParser.parseDtoCents(openCentsRaw)?.value
}

@Serializable
data class FundingPendingDto(
    val obligationId: String,
    val description: String,
    val amountCents: Long,
    val debtId: String? = null,
    val debtCreditor: String = "",
    val linkedCents: Long = 0L,
)

@Serializable
data class SettlementLineDto(
    val id: String,
    val description: String,
    val postingDate: String,
    val payerLabel: String,
    val totalCents: Long,
    val creditACents: Long,
    val creditBCents: Long,
    val block: String = "CONFIRMED",
)

@Serializable
data class MonthlySettlementSummary(
    val period: String,
    val memberAName: String = "Integrante A",
    val memberBName: String = "Integrante B",
    val netCreditACents: Long = 0L,
    val netCreditBCents: Long = 0L,
    val provisionalCreditACents: Long = 0L,
    val forecastedPendingCents: Long = 0L,
    val externalDebtCents: Long = 0L,
    val lines: List<SettlementLineDto> = emptyList(),
)

@Serializable
data class OpeningBalanceDto(
    val id: String,
    @SerialName("credit_a") val creditA: String? = null,
    @SerialName("credit_b") val creditB: String? = null,
    val date: String = "",
    val status: String = "PROPOSED",
    val version: Int = 1,
)

@Serializable
data class ReimbursementLinkDto(
    val transferId: String,
    val date: String,
    val cents: Long,
    val fromMember: String,
    val toMember: String,
    val status: String = "PENDING",
    val version: Int = 1,
)

@Serializable
data class PeriodClosureSummary(
    val period: String,
    val closed: Boolean = false,
    val version: Int = 1,
    val stamp: String = "",
    val unclassifiedCount: Int = 0,
    val unexplainedDiffCount: Int = 0,
    val unlinkedFundingCount: Int = 0,
    val reportedPaymentsCount: Int = 0,
    val incomeConfirmed: Boolean = true,
    val blockingIntegrityErrors: List<String> = emptyList(),
)

@Serializable
data class CategoryExpenseItem(
    val categoryId: String,
    val categoryName: String,
    val cents: Long,
)

@Serializable
data class FinancialReportSummary(
    val period: String,
    val consumptionCents: Long = 0L,
    val cashOutflowCents: Long = 0L,
    val expectedCents: Long = 0L,
    val paidCents: Long = 0L,
    val avoidableCents: Long = 0L,
    val discountCents: Long = 0L,
    val adjustmentCents: Long = 0L,
    val unmatchedExpectedCents: Long = 0L,
    val externalDebtCents: Long = 0L,
    val confirmedIncomeCents: Long? = null,
    val byCategory: List<CategoryExpenseItem> = emptyList(),
)

@Serializable
data class ExportPageDto(
    val columns: List<String> = emptyList(),
    val rows: List<List<String?>> = emptyList(),
    val nextCursor: JsonElement? = null,
    val totalRows: Int = 0,
    val sha256: String? = null,
)

@Serializable
data class AuditEventDto(
    val id: String,
    val action: String,
    @SerialName("entity_id") val entityId: String = "",
    val reason: String = "",
    @SerialName("created_at") val createdAt: String = "",
)

@Serializable
data class OperationalStatusSummary(
    val activeConnections: Int = 0,
    val pendingJobs: Int = 0,
    val failedJobs: Int = 0,
    val lastSyncLabel: String = "Somente leitura (backend Supabase)",
    val freePlanConfirmed: Boolean = true,
)
