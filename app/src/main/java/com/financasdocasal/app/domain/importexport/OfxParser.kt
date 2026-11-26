package com.financasdocasal.app.domain.importexport

import com.financasdocasal.app.domain.money.MoneyParser
import java.nio.charset.Charset
import java.time.LocalDate

object OfxParser {
    private val forbiddenXmlPattern = Regex("""<!(DOCTYPE|ENTITY)\b""", RegexOption.IGNORE_CASE)
    private val stmtTrnPattern = Regex("""<STMTTRN>(.*?)</STMTTRN>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
    private val tagPattern = Regex("""<([A-Z0-9_]+)>([^<\r\n]+)""", RegexOption.IGNORE_CASE)

    fun parse(bytes: ByteArray): Result<ParsedStatement> {
        if (bytes.isEmpty() || bytes.size > CsvParser.MAX_FILE_BYTES) {
            return Result.failure(IllegalArgumentException("Use um arquivo OFX não vazio de até 2 MiB."))
        }
        val asciiHeader = String(bytes.copyOf(bytes.size.coerceAtMost(512)), Charsets.ISO_8859_1)
        val charset = if (asciiHeader.contains("1252", ignoreCase = true) || asciiHeader.contains("ISO-8859-1", ignoreCase = true)) {
            Charset.forName("windows-1252")
        } else {
            Charsets.UTF_8
        }
        val text = String(bytes, charset)
        if (forbiddenXmlPattern.containsMatchIn(text)) {
            return Result.failure(IllegalArgumentException("Arquivo OFX contém declaração XML/DOCTYPE não permitida."))
        }
        if (!text.contains("<OFX", ignoreCase = true)) {
            return Result.failure(IllegalArgumentException("Estrutura OFX inválida."))
        }

        val currency = extractTag(text, "CURDEF")?.uppercase() ?: "BRL"
        val accountRef = extractTag(text, "ACCTID")
        val accountType = when {
            text.contains("<CCSTMTRS", ignoreCase = true) || text.contains("<CCACCTFROM", ignoreCase = true) -> "CREDIT_CARD"
            else -> "BANK"
        }

        val matches = stmtTrnPattern.findAll(text).toList()
        if (matches.isEmpty()) {
            return Result.failure(IllegalArgumentException("Nenhuma transação encontrada no arquivo OFX."))
        }
        if (matches.size > CsvParser.MAX_ROWS) {
            return Result.failure(IllegalArgumentException("Limite de ${CsvParser.MAX_ROWS} lançamentos excedido."))
        }

        val rows = ArrayList<ParsedStatementRow>(matches.size)
        for ((idx, match) in matches.withIndex()) {
            val block = match.groupValues[1]
            val tags = tagPattern.findAll(block).associate {
                it.groupValues[1].uppercase() to it.groupValues[2].trim()
            }
            val dtPosted = tags["DTPOSTED"]
                ?: return Result.failure(IllegalArgumentException("Transação ${idx + 1}: DTPOSTED ausente."))
            val civilDate = parseOfxDate(dtPosted)
                ?: return Result.failure(IllegalArgumentException("Transação ${idx + 1}: data OFX inválida '$dtPosted'."))
            val trnAmt = tags["TRNAMT"]
                ?: return Result.failure(IllegalArgumentException("Transação ${idx + 1}: TRNAMT ausente."))
            val cents = MoneyParser.parseBrlToCents(trnAmt).getOrElse {
                return Result.failure(IllegalArgumentException("Transação ${idx + 1}: valor inválido '$trnAmt'."))
            }
            if (cents.value == 0L) continue
            val memo = tags["MEMO"] ?: tags["NAME"] ?: "Movimento OFX"
            val fitId = tags["FITID"]
            rows.add(
                ParsedStatementRow(
                    ordinal = idx + 1,
                    civilDate = civilDate,
                    description = memo,
                    amountCents = kotlin.math.abs(cents.value),
                    direction = if (cents.value < 0L) "DEBIT" else "CREDIT",
                    currency = currency,
                    externalId = fitId,
                ),
            )
        }
        if (rows.isEmpty()) {
            return Result.failure(IllegalArgumentException("Nenhuma transação com valor diferente de zero encontrada no OFX."))
        }
        return Result.success(
            ParsedStatement(
                format = "OFX",
                fileBytes = bytes.size,
                fileHash = CsvParser.sha256Hex(bytes),
                currency = currency,
                sourceAccountReference = accountRef,
                sourceAccountType = accountType,
                rows = rows,
            ),
        )
    }

    private fun extractTag(text: String, name: String): String? =
        Regex("""<$name>([^<\r\n]+)""", RegexOption.IGNORE_CASE).find(text)?.groupValues?.get(1)?.trim()

    private fun parseOfxDate(raw: String): String? {
        val digits = raw.takeWhile { it.isDigit() }
        if (digits.length < 8) return null
        return runCatching {
            LocalDate.of(
                digits.substring(0, 4).toInt(),
                digits.substring(4, 6).toInt(),
                digits.substring(6, 8).toInt(),
            ).toString()
        }.getOrNull()
    }
}
