package com.financasdocasal.app.domain.importexport

import java.io.ByteArrayOutputStream

object CsvExporter {
    private val formulaStarters = setOf('=', '+', '-', '@', '\t', '\r', '\n')

    /**
     * US-10-05: UTF-8 com BOM, ponto e vírgula, aspas duplicadas e proteção OWASP CSV Injection.
     */
    fun toCsvBytes(headers: List<String>, rows: List<List<String?>>): ByteArray {
        val out = ByteArrayOutputStream()
        // UTF-8 BOM
        out.write(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()))
        val sb = StringBuilder()
        sb.append(headers.joinToString(";") { escapeCell(it) }).append("\r\n")
        for (row in rows) {
            sb.append(row.joinToString(";") { escapeCell(it.orEmpty()) }).append("\r\n")
        }
        out.write(sb.toString().toByteArray(Charsets.UTF_8))
        return out.toByteArray()
    }

    fun escapeCell(raw: String): String {
        val trimmedStart = raw.trimStart { it == ' ' || it == '\t' || it == '\r' || it == '\n' }
        val needsPrefix = raw.isNotEmpty() && (
            raw[0] in formulaStarters ||
                (trimmedStart.isNotEmpty() && trimmedStart[0] in formulaStarters)
            )
        val safe = if (needsPrefix) "'$raw" else raw
        val doubled = safe.replace("\"", "\"\"")
        return "\"$doubled\""
    }
}
