import { expect, test } from 'vitest';
import {
  MAX_EVIDENCE_FILE_BYTES,
  validateEvidenceFile,
  validateEvidenceFileMetadata,
} from '@/domain/evidence-files';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==',
  'base64',
);
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z',
  'base64',
);

function syntheticPdf(streamLength = 0) {
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 12 12] /Contents 4 0 R >>',
    `<< /Length ${String(streamLength).padStart(7, ' ')} >>\nstream\n${' '.repeat(streamLength)}\nendstream`,
  ];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += 'xref\n0 5\n0000000000 65535 f \n';
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${String(xrefOffset).padStart(10, '0')}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

function evidence(name: string, type: string, bytes: Uint8Array) {
  return { name, type, size: bytes.length, bytes };
}

const pdfFile = evidence('Comprovante sintético.PDF', 'application/pdf', syntheticPdf());
const jpegFile = evidence('Comprovante.jpg', 'image/jpeg', jpeg);
const pngFile = evidence('Comprovante.png', 'image/png', png);

test('aceita a estrutura de PDF, JPEG e PNG com MIME e extensão correspondentes', () => {
  for (const file of [pdfFile, jpegFile, { ...jpegFile, name: 'comprovante.JPEG' }, pngFile]) {
    expect(validateEvidenceFile(file)).toEqual({
      ok: true,
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
    });
  }
});

test('aceita exatamente 5 MiB e rejeita um byte acima', () => {
  expect(MAX_EVIDENCE_FILE_BYTES).toBe(5_242_880);
  const empty = syntheticPdf();
  const streamLength = MAX_EVIDENCE_FILE_BYTES - empty.length;
  const exact = syntheticPdf(streamLength);
  const tooLarge = syntheticPdf(streamLength + 1);
  expect(exact.length).toBe(MAX_EVIDENCE_FILE_BYTES);
  expect(tooLarge.length).toBe(MAX_EVIDENCE_FILE_BYTES + 1);
  expect(validateEvidenceFile(evidence('limite.pdf', pdfFile.type, exact)).ok).toBe(true);
  expect(validateEvidenceFile(evidence('limite.pdf', pdfFile.type, tooLarge))).toEqual({
    ok: false,
    reason: 'invalid_size',
  });
  expect(validateEvidenceFileMetadata({ ...pdfFile, size: 0 })).toEqual({
    ok: false,
    reason: 'invalid_size',
  });
  expect(validateEvidenceFileMetadata({ ...pdfFile, size: NaN })).toEqual({
    ok: false,
    reason: 'invalid_size',
  });
});

test('rejeita nomes com caminho, controles, extensão sem nome ou comprimento excessivo', () => {
  for (const name of [
    '../a.pdf',
    '..\\a.pdf',
    'C:a.pdf',
    'a\nb.pdf',
    'a\u007fb.pdf',
    'a\u202eb.pdf',
    '.pdf',
    '   .pdf',
    'a'.repeat(256) + '.pdf',
  ]) {
    expect(validateEvidenceFileMetadata({ ...pdfFile, name })).toEqual({
      ok: false,
      reason: 'invalid_name',
    });
  }
});

test('rejeita formatos proibidos e divergência entre MIME, extensão e conteúdo', () => {
  for (const file of [
    evidence('comprovante.svg', 'image/svg+xml', Buffer.from('<svg/>')),
    { ...pngFile, type: 'image/jpeg' },
    { ...pdfFile, type: '' },
    { ...pdfFile, name: 'comprovante' },
  ]) {
    expect(validateEvidenceFile(file)).toEqual({ ok: false, reason: 'invalid_type' });
  }
  expect(validateEvidenceFile(evidence('comprovante.pdf', pdfFile.type, png))).toEqual({
    ok: false,
    reason: 'invalid_content',
  });
  expect(validateEvidenceFile({ ...pngFile, size: pngFile.size - 1 })).toEqual({
    ok: false,
    reason: 'invalid_size',
  });
});

test('rejeita arquivos truncados, assinaturas isoladas e conteúdo após o fim', () => {
  for (const file of [pdfFile, pngFile, jpegFile]) {
    for (const bytes of [
      file.bytes.subarray(0, 8),
      file.bytes.subarray(0, file.size - 2),
      Buffer.concat([file.bytes, Buffer.from('resto')]),
    ]) {
      expect(validateEvidenceFile(evidence(file.name, file.type, bytes))).toEqual({
        ok: false,
        reason: 'invalid_content',
      });
    }
  }
});

test('rejeita final presente com estrutura interna incompleta', () => {
  const missingXref = Buffer.from('%PDF-1.4\nstartxref\n1\n%%EOF\n');
  const pngNoData = Buffer.concat([png.subarray(0, 33), png.subarray(png.length - 12)]);
  const jpegNoData = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  for (const [file, bytes] of [
    [pdfFile, missingXref],
    [pngFile, pngNoData],
    [jpegFile, jpegNoData],
  ] as const) {
    expect(validateEvidenceFile(evidence(file.name, file.type, bytes))).toEqual({
      ok: false,
      reason: 'invalid_content',
    });
  }
});
