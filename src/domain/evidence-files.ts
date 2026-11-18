export const MAX_EVIDENCE_FILE_BYTES = 5_242_880;

const formats = {
  'application/pdf': { extension: /\.pdf$/i, hasStructure: hasPdfStructure },
  'image/jpeg': { extension: /\.jpe?g$/i, hasStructure: hasJpegStructure },
  'image/png': { extension: /\.png$/i, hasStructure: hasPngStructure },
};

export type EvidenceFileMimeType = keyof typeof formats;

type FileMetadata = { name: string; type: string; size: number };
type EvidenceFileValidation =
  | { ok: true; fileName: string; mimeType: EvidenceFileMimeType; sizeBytes: number }
  | { ok: false; reason: 'invalid_size' | 'invalid_name' | 'invalid_type' | 'invalid_content' };

function isEvidenceMimeType(type: string): type is EvidenceFileMimeType {
  return Object.hasOwn(formats, type);
}

export function validateEvidenceFileMetadata({
  name,
  type,
  size,
}: FileMetadata): EvidenceFileValidation {
  if (!Number.isInteger(size) || size < 1 || size > MAX_EVIDENCE_FILE_BYTES) {
    return { ok: false, reason: 'invalid_size' };
  }
  if (
    name.length > 255 ||
    /[\\/:\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ||
    (name.includes('.') && !name.slice(0, name.lastIndexOf('.')).trim())
  ) {
    return { ok: false, reason: 'invalid_name' };
  }
  const mimeType = type.toLowerCase();
  if (!isEvidenceMimeType(mimeType) || !formats[mimeType].extension.test(name)) {
    return { ok: false, reason: 'invalid_type' };
  }
  return { ok: true, fileName: name, mimeType, sizeBytes: size };
}

export function validateEvidenceFile(
  file: FileMetadata & { bytes: Uint8Array },
): EvidenceFileValidation {
  const metadata = validateEvidenceFileMetadata(file);
  if (!metadata.ok) return metadata;
  if (file.bytes.length !== metadata.sizeBytes) return { ok: false, reason: 'invalid_size' };
  if (!formats[metadata.mimeType].hasStructure(file.bytes)) {
    return { ok: false, reason: 'invalid_content' };
  }
  return metadata;
}

// shortcut: valida a estrutura externa sem decodificar o conteúdo; reavalie antes de renderizar.
function hasPdfStructure(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder('latin1');
  const header = decoder.decode(bytes.subarray(0, 10));
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(header)) return false;

  const footerStart = Math.max(0, bytes.length - 1024);
  const footer = decoder.decode(bytes.subarray(footerStart));
  const end = /(?:^|[\r\n])startxref[ \t]*[\r\n]+[ \t]*(\d+)[ \t]*[\r\n]+%%EOF[ \t\f\r\n]*$/.exec(
    footer,
  );
  if (!end) return false;

  const xref = Number(end[1]);
  const endOffset = footerStart + end.index;
  if (xref < 9 || xref >= endOffset) return false;
  const xrefHeader = decoder.decode(bytes.subarray(xref, Math.min(xref + 1024, endOffset)));
  if (/^xref[ \t\r\n]+\d+[ \t]+\d+[ \t]*[\r\n]/.test(xrefHeader)) {
    return /(?:^|[\r\n])trailer[ \t\r\n]*<</.test(
      footer.slice(Math.max(0, xref - footerStart), end.index),
    );
  }

  return (
    /^\d+[ \t]+\d+[ \t]+obj[ \t\r\n]*<</.test(xrefHeader) && /\/Type\s*\/XRef\b/.test(xrefHeader)
  );
}

function hasPngStructure(bytes: Uint8Array): boolean {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 45 || !signature.every((byte, index) => bytes[index] === byte)) return false;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdr = 0x49484452;
  const idat = 0x49444154;
  const iend = 0x49454e44;
  if (
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== ihdr ||
    view.getUint32(16) === 0 ||
    view.getUint32(20) === 0 ||
    bytes[26] !== 0 ||
    bytes[27] !== 0 ||
    bytes[28] > 1
  ) {
    return false;
  }

  let dataLength = 0;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    const next = offset + length + 12;
    if (next > bytes.length || type === ihdr) return false;
    if (type === idat) dataLength += length;
    if (type === iend) {
      return (
        length === 0 &&
        next === bytes.length &&
        dataLength >= 8 &&
        view.getUint32(offset + 8) === 0xae426082
      );
    }
    offset = next;
  }
  return false;
}

function hasJpegStructure(bytes: Uint8Array): boolean {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let hasFrame = false;
  let inScan = false;
  let hasScanData = false;
  while (offset < bytes.length) {
    if (inScan && bytes[offset] !== 0xff) {
      hasScanData = true;
      offset++;
      continue;
    }
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (inScan && marker === 0) {
      hasScanData = true;
      continue;
    }
    if (inScan && marker >= 0xd0 && marker <= 0xd7) continue;
    if (inScan && !hasScanData) return false;
    if (marker === 0xd9) return hasScanData && offset === bytes.length;
    if (marker < 0xc0 || marker > 0xfe || marker === 0xd8 || offset + 2 > bytes.length)
      return false;

    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return false;
    if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (
        length < 11 ||
        length !== 8 + 3 * bytes[offset + 7] ||
        view.getUint16(offset + 3) === 0 ||
        view.getUint16(offset + 5) === 0
      ) {
        return false;
      }
      hasFrame = true;
    }

    inScan = marker === 0xda;
    if (inScan) {
      if (!hasFrame || length < 8 || length !== 6 + 2 * bytes[offset + 2]) return false;
      hasScanData = false;
    }
    offset += length;
  }
  return false;
}
