package com.financasdocasal.app.domain.importexport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.Charset

class ImportExportAndEvidenceTest {

    @Test
    fun csvParserHandlesWindows1252QuotedMultilineAndLimits() {
        val csv = "Data;Descrição;Valor\r\n2026-11-10;\"Padaria São José\r\nPão e café\";-45,90\r\n2026-11-11;Salário;5000,00\r\n"
        val bytes = csv.toByteArray(Charset.forName("windows-1252"))
        val parsed = CsvParser.parse(bytes, Charset.forName("windows-1252"), ';').getOrThrow()
        assertEquals(2, parsed.rows.size)
        assertEquals("Padaria São José\nPão e café", parsed.rows[0].description)
        assertEquals(4590L, parsed.rows[0].amountCents)
        assertEquals("DEBIT", parsed.rows[0].direction)
        assertEquals("CREDIT", parsed.rows[1].direction)

        val oversized = ByteArray(CsvParser.MAX_FILE_BYTES + 1) { 'a'.code.toByte() }
        assertTrue(CsvParser.parse(oversized, Charsets.UTF_8, ';').isFailure)
    }

    @Test
    fun ofxParserExtractsFitidPerAccountAndRejectsXxeDoctype() {
        val ofx = """
            OFXHEADER:100
            <OFX>
              <BANKMSGSRSV1><STMTTRNRS><STMTRS>
                <CURDEF>BRL
                <BANKACCTFROM><ACCTID>12345-6<ACCTTYPE>CHECKING</BANKACCTFROM>
                <BANKTRANLIST>
                  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261110120000[-3:BRT]<TRNAMT>-100.50<FITID>FIT-1<MEMO>Mercado</STMTTRN>
                  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261110120000[-3:BRT]<TRNAMT>-100.50<FITID>FIT-2<MEMO>Mercado</STMTTRN>
                </BANKTRANLIST>
              </STMTRS></STMTTRNRS></BANKMSGSRSV1>
            </OFX>
        """.trimIndent()
        val parsed = OfxParser.parse(ofx.toByteArray(Charsets.UTF_8)).getOrThrow()
        assertEquals(2, parsed.rows.size)
        assertEquals("FIT-1", parsed.rows[0].externalId)
        assertEquals("FIT-2", parsed.rows[1].externalId)
        assertEquals(10050L, parsed.rows[0].amountCents)
        assertEquals("2026-11-10", parsed.rows[0].civilDate)

        val xxe = "<!DOCTYPE foo [<!ENTITY xxe SYSTEM \"file:///etc/passwd\">]><OFX></OFX>"
        assertTrue(OfxParser.parse(xxe.toByteArray(Charsets.UTF_8)).isFailure)
    }

    @Test
    fun csvExporterPreventsOwaspFormulaInjectionAndIncludesUtf8Bom() {
        val bytes = CsvExporter.toCsvBytes(
            headers = listOf("Descrição", "Valor"),
            rows = listOf(
                listOf("=CMD|' /C calc'!A0", "1000"),
                listOf("+SUM(A1:A2)", "2000"),
                listOf("-2+3", "3000"),
                listOf("@IMPORTXML()", "4000"),
                listOf("\t=1+1", "5000"),
            ),
        )
        assertEquals(0xEF.toByte(), bytes[0])
        assertEquals(0xBB.toByte(), bytes[1])
        assertEquals(0xBF.toByte(), bytes[2])
        val text = String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
        assertTrue(text.contains("\"'=CMD|' /C calc'!A0\";\"1000\""))
        assertTrue(text.contains("\"'+SUM(A1:A2)\";\"2000\""))
        assertTrue(text.contains("\"'-2+3\";\"3000\""))
        assertTrue(text.contains("\"'@IMPORTXML()\";\"4000\""))
        assertTrue(text.contains("\"'\t=1+1\";\"5000\""))
    }

    @Test
    fun evidenceValidatorEnforcesMagicBytesAnd5MiBLimit() {
        val pdfBytes = "%PDF-1.4\n%content".toByteArray(Charsets.US_ASCII)
        val valid = EvidenceValidator.validate("comprovante.pdf", pdfBytes).getOrThrow()
        assertEquals("application/pdf", valid.mimeType)
        assertEquals(64, valid.sha256Hex.length)

        val fakePdf = "MZ\u0090\u0000not-a-pdf".toByteArray(Charsets.ISO_8859_1)
        assertTrue(EvidenceValidator.validate("malicioso.pdf", fakePdf).isFailure)

        val tooBig = ByteArray(EvidenceValidator.MAX_EVIDENCE_BYTES + 1)
        tooBig[0] = '%'.code.toByte(); tooBig[1] = 'P'.code.toByte(); tooBig[2] = 'D'.code.toByte(); tooBig[3] = 'F'.code.toByte()
        assertFalse(EvidenceValidator.validate("grande.pdf", tooBig).isSuccess)
    }
}
