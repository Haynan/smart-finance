package com.financasdocasal.app.ui.screens.transactions

import androidx.lifecycle.ViewModel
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
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.nio.charset.Charset
import java.time.LocalDate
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
    val civilDate: String = LocalDate.now().toString(),
    val description: String = "",
    val amountRaw: String = "",
    val direction: String = "OUT",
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
    val statementServerPreview: JsonObject? = null,
    val statementServerPreviewVersion: Int = 1,
    val batchPreview: JsonObject? = null,
    val batchPreviewSummary: String? = null,
    val ruleDraftName: String = "",
    val ruleDraftMode: String = "SUGGEST",
    val ruleDraftPriority: Int = 50,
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
) : ViewModel() {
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
        val secondaryFailure = listOf(accRes, catRes, rulesRes, trRes, dupRes, impRes)
            .filterIsInstance<CommandResult.Failure>()
            .firstOrNull()

        _uiState.value = _uiState.value.copy(
            isLoading = false,
            formError = secondaryFailure?.message ?: _uiState.value.formError,
            transactions = (txRes as CommandResult.Ok).data,
            accounts = (accRes as? CommandResult.Ok)?.data ?: _uiState.value.accounts,
            categories = (catRes as? CommandResult.Ok)?.data ?: _uiState.value.categories,
            rules = (rulesRes as? CommandResult.Ok)?.data ?: _uiState.value.rules,
            transfers = (trRes as? CommandResult.Ok)?.data ?: _uiState.value.transfers,
            duplicates = (dupRes as? CommandResult.Ok)?.data ?: _uiState.value.duplicates,
            importBatches = (impRes as? CommandResult.Ok)?.data ?: _uiState.value.importBatches,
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
        _uiState.value = _uiState.value.copy(selectedIds = next, batchPreview = null, batchPreviewSummary = null)
    }

    fun updateRuleDraftName(name: String) {
        _uiState.value = _uiState.value.copy(ruleDraftName = name, formError = null)
    }

    fun updateRuleDraftMode(mode: String) {
        _uiState.value = _uiState.value.copy(ruleDraftMode = mode)
    }

    fun clearConflictBanner() {
        _uiState.value = _uiState.value.copy(versionConflictMessage = null, formError = null)
    }

    suspend fun submitManualEntry(draft: ManualEntryDraft): Boolean {
        val cents = MoneyParser.parseBrlToCents(draft.amountRaw).getOrElse {
            _uiState.value = _uiState.value.copy(formError = it.message ?: "Valor inválido.")
            return false
        }
        if (cents.value <= 0L) {
            _uiState.value = _uiState.value.copy(formError = "Informe um valor positivo maior que zero.")
            return false
        }
        if (draft.description.trim().length < 2) {
            _uiState.value = _uiState.value.copy(formError = "Informe uma descrição para o lançamento.")
            return false
        }
        // FIN-23: conta conjunta exige atribuição explícita do pagador
        if (draft.accountOwnership == "JOINT" && draft.payerId.isNullOrBlank()) {
            _uiState.value = _uiState.value.copy(
                formError = "Conta conjunta exige escolher explicitamente o pagador (não presumir 50%/50%).",
            )
            return false
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null, feedbackMessage = null)
        return when (val res = transactionsRepo.recordManualEntry(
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
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = "Lançamento manual registrado.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    private fun buildBatchClassificationPayload(
        ids: List<String>,
        mode: ResponsibilityMode,
        categoryId: String?,
    ): JsonObject {
        val byId = _uiState.value.transactions.associateBy { it.id }
        val records = ids.map { id ->
            val tx = byId[id]
            buildJsonObject {
                put("id", id)
                put("version", tx?.version ?: 1)
                put("purchase", kotlinx.serialization.json.JsonNull)
                put("obligationId", kotlinx.serialization.json.JsonNull)
                put("obligationVersion", kotlinx.serialization.json.JsonNull)
            }
        }
        return buildJsonObject {
            put("records", JsonArray(records))
            put("economicType", "EXPENSE")
            put("responsibility", mode.name)
            put("categoryId", categoryId?.let { JsonPrimitive(it) } ?: kotlinx.serialization.json.JsonNull)
            put("operatorId", kotlinx.serialization.json.JsonNull)
        }
    }

    suspend fun loadBatchClassificationPreview(mode: ResponsibilityMode, categoryId: String?) {
        val ids = _uiState.value.selectedIds.toList()
        if (ids.isEmpty()) return
        val payload = buildBatchClassificationPayload(ids, mode, categoryId)
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        when (val previewRes = transactionsRepo.previewClassification(payload)) {
            is CommandResult.Ok -> {
                val summary = previewRes.data["summary"]?.jsonPrimitive?.contentOrNull
                    ?: "Prévia pronta para ${ids.size} lançamento(s) com política ${mode.name}."
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    batchPreview = previewRes.data,
                    batchPreviewSummary = summary,
                )
            }
            is CommandResult.Failure -> {
                _uiState.value = _uiState.value.copy(isSubmitting = false, batchPreview = null, formError = previewRes.message)
            }
        }
    }

    suspend fun classifySelectedBatch(mode: ResponsibilityMode, categoryId: String?, reason: String): Boolean {
        val ids = _uiState.value.selectedIds.toList()
        if (ids.isEmpty()) return false
        val payload = buildBatchClassificationPayload(ids, mode, categoryId)
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        val preview = _uiState.value.batchPreview ?: run {
            val previewRes = transactionsRepo.previewClassification(payload)
            if (previewRes is CommandResult.Failure) {
                _uiState.value = _uiState.value.copy(isSubmitting = false, formError = previewRes.message)
                return false
            }
            (previewRes as CommandResult.Ok).data
        }
        // p_version = 0 conforme contrato 0017_transaction_review.sql
        return when (val res = transactionsRepo.classifyTransactions(
            payload = payload,
            preview = preview,
            version = 0,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    selectedIds = emptySet(),
                    batchPreview = null,
                    batchPreviewSummary = null,
                    feedbackMessage = "${ids.size} lançamento(s) classificado(s).",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    suspend fun saveRuleDraft(ruleId: String?, version: Int, reason: String): Boolean {
        val name = _uiState.value.ruleDraftName.trim()
        if (name.length < 3) {
            _uiState.value = _uiState.value.copy(formError = "Nome da regra deve ter ao menos 3 caracteres.")
            return false
        }
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        return when (val res = transactionsRepo.saveRule(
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
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    ruleDraftName = "",
                    feedbackMessage = "Regra salva com sucesso.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    fun parseLocalStatement(fileName: String, bytes: ByteArray) {
        val parsed = if (fileName.lowercase().endsWith(".ofx") || fileName.lowercase().endsWith(".qfx")) {
            OfxParser.parse(bytes)
        } else {
            CsvParser.parse(bytes, Charset.forName("UTF-8"), ';')
                .recoverCatching { CsvParser.parse(bytes, Charset.forName("windows-1252"), ';').getOrThrow() }
                .recoverCatching { CsvParser.parse(bytes, Charset.forName("UTF-8"), ',').getOrThrow() }
                .recoverCatching { CsvParser.parse(bytes, Charset.forName("windows-1252"), ',').getOrThrow() }
        }
        parsed.fold(
            onSuccess = {
                _uiState.value = _uiState.value.copy(
                    parsedStatement = it,
                    statementServerPreview = null,
                    formError = null,
                    feedbackMessage = "Prévia local pronta: ${it.rows.size} linha(s) válidas (${it.format}).",
                )
            },
            onFailure = {
                _uiState.value = _uiState.value.copy(
                    parsedStatement = null,
                    statementServerPreview = null,
                    formError = it.message ?: "Erro ao ler extrato.",
                )
            },
        )
    }

    suspend fun requestStatementServerPreview(accountId: String, accountVersion: Int) {
        val stmt = _uiState.value.parsedStatement ?: return
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        when (val previewRes = transactionsRepo.previewStatementImport(accountId, accountVersion, stmt)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                statementServerPreview = previewRes.data,
                statementServerPreviewVersion = previewRes.version,
                feedbackMessage = "Prévia do servidor pronta. Revise e confirme a importação.",
            )
            is CommandResult.Failure -> handleWriteFailure(previewRes)
        }
    }

    suspend fun previewAndCommitStatement(accountId: String, accountVersion: Int, reason: String): Boolean {
        val stmt = _uiState.value.parsedStatement ?: return false
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        val approved = _uiState.value.statementServerPreview ?: run {
            val previewRes = transactionsRepo.previewStatementImport(accountId, accountVersion, stmt)
            if (previewRes is CommandResult.Failure) {
                handleWriteFailure(previewRes)
                return false
            }
            val ok = previewRes as CommandResult.Ok
            _uiState.value = _uiState.value.copy(statementServerPreview = ok.data, statementServerPreviewVersion = ok.version)
            ok.data
        }
        return when (val commitRes = transactionsRepo.commitStatementImport(
            accountId = accountId,
            accountVersion = accountVersion,
            approved = approved,
            version = _uiState.value.statementServerPreviewVersion,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
            statement = stmt,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    parsedStatement = null,
                    statementServerPreview = null,
                    feedbackMessage = "Extrato importado com sucesso.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(commitRes)
                false
            }
        }
    }

    suspend fun undoImportBatch(batch: ImportBatchDto, reason: String): Boolean {
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        val approved = when (val previewRes = transactionsRepo.previewUndoImportBatch(batch.id)) {
            is CommandResult.Ok -> previewRes.data
            is CommandResult.Failure -> {
                handleWriteFailure(previewRes)
                return false
            }
        }
        return when (val res = transactionsRepo.undoImportBatch(
            batchId = batch.id,
            approved = approved,
            version = batch.version,
            reason = reason,
            key = _uiState.value.currentIdempotencyKey,
        )) {
            is CommandResult.Ok -> {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    feedbackMessage = "Lote de importação desfeito com trilha preservada.",
                    currentIdempotencyKey = UUID.randomUUID().toString(),
                )
                true
            }
            is CommandResult.Failure -> {
                handleWriteFailure(res)
                false
            }
        }
    }

    suspend fun markDuplicateDistinct(candidate: DuplicateCandidateDto, reason: String) {
        _uiState.value = _uiState.value.copy(isSubmitting = true, formError = null, versionConflictMessage = null)
        when (val res = transactionsRepo.markDuplicateDistinct(candidate.id, candidate.version, reason, _uiState.value.currentIdempotencyKey)) {
            is CommandResult.Ok -> _uiState.value = _uiState.value.copy(
                isSubmitting = false,
                feedbackMessage = "Registros confirmados como distintos.",
                currentIdempotencyKey = UUID.randomUUID().toString(),
            )
            is CommandResult.Failure -> handleWriteFailure(res)
        }
    }

    fun clearInMemoryState() {
        _uiState.value = TransactionsUiState()
    }

    private fun handleWriteFailure(failure: CommandResult.Failure) {
        if (failure.code == CommandErrorCode.VERSION_CONFLICT) {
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
