package com.financasdocasal.app.domain.importexport

data class ValidatedEvidence(
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Int,
    val sha256Hex: String,
)

object EvidenceValidator {
    const val MAX_EVIDENCE_BYTES = 5 * 1024 * 1024 // 5 MiB

    fun validate(fileName: String, bytes: ByteArray): Result<ValidatedEvidence> {
        val cleanName = fileName.trim()
        if (cleanName.isEmpty() || cleanName.length > 255) {
            return Result.failure(IllegalArgumentException("Nome do comprovante inválido."))
        }
        if (bytes.isEmpty() || bytes.size > MAX_EVIDENCE_BYTES) {
            return Result.failure(IllegalArgumentException("Comprovante deve ter entre 1 byte e 5 MiB."))
        }
        val detectedMime = detectMimeByMagicBytes(bytes)
            ?: return Result.failure(IllegalArgumentException("Formato de arquivo não suportado. Use PDF, JPEG ou PNG válidos."))
        return Result.success(
            ValidatedEvidence(
                fileName = cleanName,
                mimeType = detectedMime,
                sizeBytes = bytes.size,
                sha256Hex = CsvParser.sha256Hex(bytes),
            ),
        )
    }

    private fun detectMimeByMagicBytes(bytes: ByteArray): String? {
        if (bytes.size >= 4 &&
            bytes[0] == 0x25.toByte() && // %
            bytes[1] == 0x50.toByte() && // P
            bytes[2] == 0x44.toByte() && // D
            bytes[3] == 0x46.toByte()    // F
        ) {
            return "application/pdf"
        }
        if (bytes.size >= 3 &&
            bytes[0] == 0xFF.toByte() &&
            bytes[1] == 0xD8.toByte() &&
            bytes[2] == 0xFF.toByte()
        ) {
            return "image/jpeg"
        }
        if (bytes.size >= 8 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte() &&
            bytes[4] == 0x0D.toByte() &&
            bytes[5] == 0x0A.toByte() &&
            bytes[6] == 0x1A.toByte() &&
            bytes[7] == 0x0A.toByte()
        ) {
            return "image/png"
        }
        return null
    }
}
