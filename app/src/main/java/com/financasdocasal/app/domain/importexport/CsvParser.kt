package com.financasdocasal.app.domain.importexport

import com.financasdocasal.app.domain.money.MoneyParser
import java.nio.ByteBuffer
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.time.LocalDate
import java.time.format.DateTimeFormatter

data class ParsedStatementRow(
    val ordinal: Int,
    val civilDate: String,
    val description: String,
    val amountCents: Long,
    val direction: String,
    val currency: String = "BRL",
    val externalId: String? = null,
)

data class ParsedStatement(
    val format: String,
    val fileBytes: Int,
    val fileHash: String,
    val currency: String,
    val sourceAccountReference: String? = null,
    val sourceAccountType: String? = null,
    val rows: List<ParsedStatementRow>,
)

object CsvParser {
    const val MAX_FILE_BYTES = 2 * 1024 * 1024 // 2 MiB
    const val MAX_ROWS = 10_000
    private val brDate = DateTimeFormatter.ofPattern("dd/MM/yyyy")

    fun parse(
        bytes: ByteArray,
        charset: Charset = Charsets.UTF_8,
        delimiter: Char = ';',
        dateColumn: Int = 0,
        descriptionColumn: Int = 1,
        amountColumn: Int = 2,
    ): Result<ParsedStatement> {
        if (bytes.isEmpty() || bytes.size > MAX_FILE_BYTES) {
            return Result.failure(IllegalArgumentException("Use um arquivo não vazio de até 2 MiB; segmente extratos maiores."))
        }
        val decoded = runCatching {
            charset.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes))
                .toString()
        }.getOrElse {
            return Result.failure(IllegalArgumentException("Codificação inválida para ${charset.name()}."))
        }
        val text = decoded.removePrefix("\uFEFF")
        val records = splitCsvRecords(text, delimiter).getOrElse {
            return Result.failure(it)
        }
        if (records.size <= 1) {
            return Result.failure(IllegalArgumentException("Arquivo CSV sem linhas de movimentação."))
        }
        val dataRecords = records.drop(1).filter { row -> row.any { it.isNotBlank() } }
        if (dataRecords.size > MAX_ROWS) {
            return Result.failure(IllegalArgumentException("Limite de $MAX_ROWS linhas por extrato excedido."))
        }
        val parsedRows = ArrayList<ParsedStatementRow>(dataRecords.size)
        for ((index, cols) in dataRecords.withIndex()) {
            val lineNum = index + 2
            val maxCol = maxOf(dateColumn, descriptionColumn, amountColumn)
            if (cols.size <= maxCol) {
                return Result.failure(IllegalArgumentException("Linha $lineNum com colunas insuficientes."))
            }
            val dateRaw = cols[dateColumn].trim()
            val civilDate = parseCivilDate(dateRaw)
                ?: return Result.failure(IllegalArgumentException("Linha $lineNum: data inválida '$dateRaw'."))
            val description = cols[descriptionColumn].replace("\r\n", "\n").replace('\r', '\n').trim()
            if (description.isEmpty()) {
                return Result.failure(IllegalArgumentException("Linha $lineNum: descrição ausente."))
            }
            val cents = MoneyParser.parseBrlToCents(cols[amountColumn]).getOrElse {
                return Result.failure(IllegalArgumentException("Linha $lineNum: ${it.message}"))
            }
            if (cents.value == 0L) {
                return Result.failure(IllegalArgumentException("Linha $lineNum: valor zero não permitido."))
            }
            parsedRows.add(
                ParsedStatementRow(
                    ordinal = index + 1,
                    civilDate = civilDate,
                    description = description,
                    amountCents = kotlin.math.abs(cents.value),
                    direction = if (cents.value < 0L) "DEBIT" else "CREDIT",
                ),
            )
        }
        return Result.success(
            ParsedStatement(
                format = "CSV",
                fileBytes = bytes.size,
                fileHash = sha256Hex(bytes),
                currency = "BRL",
                rows = parsedRows,
            ),
        )
    }

    private fun parseCivilDate(raw: String): String? = runCatching {
        when {
            Regex("""^\d{4}-\d{2}-\d{2}$""").matches(raw) -> LocalDate.parse(raw).toString()
            Regex("""^\d{2}/\d{2}/\d{4}$""").matches(raw) -> LocalDate.parse(raw, brDate).toString()
            else -> null
        }
    }.getOrNull()

    private fun splitCsvRecords(text: String, delimiter: Char): Result<List<List<String>>> {
        val records = mutableListOf<List<String>>()
        val currentRow = mutableListOf<String>()
        val field = StringBuilder()
        var inQuotes = false
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (inQuotes) {
                if (c == '"') {
                    if (i + 1 < text.length && text[i + 1] == '"') {
                        field.append('"')
                        i += 2
                        continue
                    } else {
                        inQuotes = false
                    }
                } else {
                    field.append(c)
                }
            } else {
                when (c) {
                    '"' -> inQuotes = true
                    delimiter -> {
                        currentRow.add(field.toString())
                        field.setLength(0)
                    }
                    '\r' -> {
                        if (i + 1 < text.length && text[i + 1] == '\n') i++
                        currentRow.add(field.toString())
                        field.setLength(0)
                        records.add(currentRow.toList())
                        currentRow.clear()
                    }
                    '\n' -> {
                        currentRow.add(field.toString())
                        field.setLength(0)
                        records.add(currentRow.toList())
                        currentRow.clear()
                    }
                    else -> field.append(c)
                }
            }
            i++
        }
        if (inQuotes) {
            return Result.failure(IllegalArgumentException("CSV malformado: aspas abertas sem fechamento."))
        }
        if (field.isNotEmpty() || currentRow.isNotEmpty()) {
            currentRow.add(field.toString())
            records.add(currentRow.toList())
        }
        return Result.success(records)
    }

    internal fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
