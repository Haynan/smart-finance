package com.financasdocasal.app.ui.screens.transactions

import com.financasdocasal.app.data.repository.HouseholdRepository
import com.financasdocasal.app.data.repository.TransactionsRepository
import com.financasdocasal.app.domain.importexport.CsvParser
import com.financasdocasal.app.domain.importexport.OfxParser
import com.financasdocasal.app.domain.importexport.ParsedStatement
import com.financasdocasal.app.domain.model.*
import com.financasdocasal.app.domain.money.MoneyParser
import com.financasdocasal.app.domain.money.ResponsibilityMode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.nio.charset.Charset
import java.time.YearMonth
import java.util.UUID

enum class TransactionsTab(val label: String) {
    QUEUE("Fila"),
    RULES("Regras"),
    TRANSFERS("Transferências"),
    DUPLICATES("Duplicados"),
    IMPORT("OFX / CSV"),
}

data class ManualEntryDraft(
    val accountId: String = "",
    val accountOwnership: String = "INDIVIDUAL",
    val civilDate: String = "2026-11-26",
    val description: String = "",
    val amountRaw: String = "",
    val direction: String = "DEBIT",
    val economicType: String = "EXPENSE",
    val categoryId: String? = null,
    val payerId: String? = null,
    val responsibility: ResponsibilityMode = ResponsibilityMode.INCOME_RATIO,
    val reason: String = "",
)

data class TransactionsUiState(
    val isLoading: Boolean = false,
    val isSubmitting: Boolean = false,
    val isOffline: Boolean = false,
    val errorMessage: String? = null,
    val formError: String? = null,
    val versionConflictMessage: String? = null,
    val feedbackMessage: String? = null,
    val activeTab: TransactionsTab = TransactionsTab.QUEUE,
    val searchQuery: String = "",
    val onlyPendingReview: Boolean = false,
    val selectedIds: Set<String> = emptySet(),
    val transactions: List<ReviewTransactionDto> = emptyList(),
    val accounts: List<AccountDto> = emptyList(),
    val categories: List<CategoryDto> = emptyList(),
    val rules: List<ClassificationRuleDto> = emptyList(),
    val transfers: List<TransferLinkDto> = emptyList(),
    val duplicates: List<DuplicateCandidateDto> = emptyList(),
    val importBatches: List<ImportBatchDto> = emptyList(),
    val parsedStatement: ParsedStatement? = null,
    val ruleDraftName: String = "",
    val ruleDraftMode: String = "SUGGEST",
    val ruleDraftPriority: Int = 50,
    val pendingPreview: JsonObject? = null,
    val currentIdempotencyKey: String = UUID.randomUUID().toString(),
) {
    val filteredTransactions: List<ReviewTransactionDto>
        get() = transactions.filter { tx ->
            val matchQuery = searchQuery.isBlank() ||
                tx.description.contains(searchQuery, ignoreCase = true) ||
                tx.accountName.contains(searchQuery, ignoreCase = true)
            val matchPending = !onlyPendingReview || tx.needsReview || tx.reviewState != "REVIEWED"
            matchQuery && matchPending
        }
}

class TransactionsViewModel(
    private val transactionsRepo: TransactionsRepository,
    private val householdRepo: HouseholdRepository,
) {
    private val _uiState = MutableStateFlow(TransactionsUiState())
    val uiState: StateFlow<TransactionsUiState> = _uiState.asStateFlow()

    suspend fun load(period: YearMonth) {
        _uiState.value = _uiState.value.copy(isLoading = true, errorMessage = null, isOffline = false)
        val txRes = transactionsRepo.listReviewTransactions(period)
        val accRes = householdRepo.listAccounts()
        val catRes = householdRepo.listCategories()
        val rulesRes = transactionsRepo.listRules()
        val trRes = transactionsRepo.listTransfers()
        val dupRes = transactionsRepo.listDuplicates()
        val impRes = transactionsRepo.listImportBatches()

        if (txRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isOffline = txRes.code == CommandErrorCode.OFFLINE,
                errorMessage = txRes.message,
            )
            return
        }
        _uiState.value = _uiState.value.copy(
            isLoading = false,
            transactions = (txRes as? CommandResult.Ok)?.data ?: emptyList(),
            accounts = (accRes as? CommandResult.Ok)?.data ?: emptyList(),
            categories = (catRes as? CommandResult.Ok)?.data ?: emptyList(),
            rules = (rulesRes as? CommandResult.Ok)?.data ?: emptyList(),
            transfers = (trRes as? CommandResult.Ok)?.data ?: emptyList(),
            duplicates = (dupRes as? CommandResult.Ok)?.data ?: emptyList(),
            importBatches = (impRes as? CommandResult.Ok)?.data ?: emptyList(),
        )
    }

    fun selectTab(tab: TransactionsTab) {
        _uiState.value = _uiState.value.copy(activeTab = tab, selectedIds = emptySet(), formError = null)
    }

    fun updateSearch(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query, selectedIds = emptySet())
    }

    fun toggleOnlyPending() {
        _uiState.value = _uiState.value.copy(onlyPendingReview = !_uiState.value.onlyPendingReview, selectedIds = emptySet())
    }

    fun toggleSelection(id: String) {
        val current = _uiState.value.selectedIds
        val next = if (id in current) current - id else current + id
        _uiState.value = _uiState.value.copy(selectedIds = next)
    }

    fun updateRuleDraftName(name: String) {
        _uiState.value = _uiState.value.copy(ruleDraftName = name, formError = null)
    }

    fun updateRuleDraftMode(mode: String) {
        _uiState.value = _uiState.value.copy(ruleDraftMode = mode)
    }

    suspend fun submitManualEntry(draft: ManualEntryDraft) {
        val cents = MoneyParser.parseBrlToCents(draft.amountRaw).getOrElse {
            _uiState.value = _uiState.value.copy(formError = it.message ?: "Valor inválido.")
            return
        }
        if (cents.value <= 0L) {
            _uiState.value = _uiState.value.copy(formError = "Informe um valor positivo maior que zero.")
            return
        }
        if (draft.description.trim().length < 2) {
            _uiState.value = _uiState.value.copy(formError = "Informe uma descrição para o lançamento.")
            return
        }
        // FIN-23: conta conjunta exige atribuição explícita do pagador
        if (draft.accountOwnership == "JOINT" && draft.payerId.isNullOrBlank()) {
            _uiState.value = _uiState.value.copy(
                formError = "Conta conjunta exige escolher explicitamente o pagador (não presumir 50%/50%).",
            )
            return
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, feedbackMessage = null)
        when (val res = transactionsRepo.recordManualEntry(
            accountId = draft.accountId,
            civilDate = draft.civilDate,
            description = draft.description,
            cents = cents,
            direction = draft.direction,
            economicType = draft.economicType,
            categoryId = draft.categoryId,
            payerId = draft.payerId,
            reason = draft.reason.ifBlank { "Lançamento manual" },
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                feedbackMessage = "Lançamento manual registrado.",
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
            is CommandResult.Failure -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                formError = res.message,
            )
        }
    }

    suspend fun classifySelectedBatch(mode: ResponsibilityMode, categoryId: String?, reason: String) {
        val ids = _uiState.value.selectedIds.toList()
        if (ids.isEmpty()) return
        val payload = buildJsonObject {
            put("transactionIds", JsonArray(ids.map { JsonPrimitive(it) }))
            put("responsibility", mode.name)
            categoryId?.let { put("categoryId", it) }
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        val previewRes = transactionsRepo.previewClassification(payload)
        if (previewRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(isSubmitting = false, formError = previewRes.message)
            return
        }
        val preview = (previewRes as CommandResult.Ok).data
        when (val res = transactionsRepo.classifyTransactions(
            payload = payload,
            preview = preview,
            version = 1,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                selectedIds = emptySet(),
                feedbackMessage = "${ids.size} lançamento(s) classificado(s).",
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
            is CommandResult.Failure -> handleWriteFailure(res)
        }
    }

    suspend fun saveRuleDraft(ruleId: String?, version: Int, reason: String) {
        val name = _uiState.value.ruleDraftName.trim()
        if (name.length < 3) {
            _uiState.value = _uiState.value.copy(formError = "Nome da regra deve ter ao menos 3 caracteres.")
            return
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        when (val res = transactionsRepo.saveRule(
            ruleId = ruleId,
            name = name,
            mode = _uiState.value.ruleDraftMode,
            priority = _uiState.value.ruleDraftPriority,
            criteria = buildJsonObject { put("descriptionContains", name) },
            classification = buildJsonObject { put("responsibility", "INCOME_RATIO") },
            version = version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                ruleDraftName = "",
                feedbackMessage = "Regra salva com sucesso.",
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
            is CommandResult.Failure -> handleWriteFailure(res)
        }
    }

    fun parseLocalStatement(fileName: String, bytes: ByteArray) {
        val parsed = if (fileName.lowercase().endsWith(".ofx") || fileName.lowercase().endsWith(".qfx")) {
            OfxParser.parse(bytes)
        } else {
            CsvParser.parse(bytes, Charset.forName("UTF-8"), ';')
                .recoverCatching { CsvParser.parse(bytes, Charset.forName("windows-1252"), ';').getOrThrow() }
                .recoverCatching { CsvParser.parse(bytes, Charset.forName("UTF-8"), ',').getOrThrow() }
        }
        parsed.fold(
            onSuccess = {
                _uiState.value = _uiState.value.copy(
                    parsedStatement = it,
                    formError = null,
                    feedbackMessage = "Prévia local pronta: ${it.rows.size} linha(s) válidas (${it.format}).",
                )
            },
            onFailure = {
                _uiState.value = _uiState.value.copy(parsedStatement = null, formError = it.message ?: "Erro ao ler extrato.")
            },
        )
    }

    suspend fun previewAndCommitStatement(accountId: String, accountVersion: Int, reason: String) {
        val stmt = _uiState.value.parsedStatement ?: return
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null)
        val previewRes = transactionsRepo.previewStatementImport(accountId, accountVersion, stmt)
        if (previewRes is CommandResult.Failure) {
            _uiState.value = _uiState.value.copy(isSubmitting = false, formError = previewRes.message)
            return
        }
        val approved = (previewRes as CommandResult.Ok).data
        when (val commitRes = transactionsRepo.commitStatementImport(
            accountId = accountId,
            accountVersion = accountVersion,
            approved = approved,
            version = previewRes.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                parsedStatement = null,
                feedbackMessage = "Extrato importado com sucesso.",
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
            is CommandResult.Failure -> handleWriteFailure(commitRes)
        }
    }

    suspend fun markDuplicateDistinct(candidate: DuplicateCandidateDto, reason: String) {
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null)
        when (val res = transactionsRepo.markDuplicateDistinct(candidate.id, candidate.version, reason)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(isSubmitting = false, feedbackMessage = "Registros confirmados como distintos.")
            is CommandResult.Failure -> handleWriteFailure(res)
        }
    }

    fun clearInMemoryState() {
        _uiState.value = TransactionsUiState()
    }

    private fun handleWriteFailure(failure: CommandResult.Failure) {
        if (failure.code == CommandErrorCode.VERSION_CONFLICT) {
            // Review Focus #3: preserva todos os campos do rascunho e renova a chave de idempotência para nova prévia
            _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                versionConflictMessage = failure.message,
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
        } else {
            _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                formError = failure.message,
            )
        }
    }
}
