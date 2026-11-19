import {
  encodeCsvCell,
  encodeExportRow,
  exportDatasets,
  exportFiltersSchema,
  exportPageSchema,
  type ExportCursor,
  type ExportFilters,
  type ExportSource,
} from '@/domain/financial-export';
import { parseResult } from '@/server/commands/result';

const changed = 'Os dados mudaram durante a exportação. Inicie uma nova consulta.';

export async function collectFinancialExport(
  input: ExportFilters,
  {
    signal,
    onProgress,
  }: { signal: AbortSignal; onProgress: (loaded: number, total: number) => void },
) {
  const filters = exportFiltersSchema.parse(input);
  const { slug, columns } = exportDatasets[filters.dataset];
  const chunks = ['\uFEFF' + columns.map((column) => encodeCsvCell(column)).join(';') + '\r\n'];
  const canonical: string[] = [];
  let cursor: ExportCursor | null = null;
  let source: ExportSource | null = null;
  let loaded = 0;

  do {
    signal.throwIfAborted();
    const response: Response = await fetch('/api/reports/export', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters, cursor }),
      signal,
    }).catch(() => {
      signal.throwIfAborted();
      throw new Error('Não foi possível exportar. Tente novamente.');
    });
    signal.throwIfAborted();
    if (response.status === 409) throw new Error(changed);
    if (response.status === 401 || response.status === 403)
      throw new Error('Confirme seu acesso e tente exportar novamente.');
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600)
        throw new Error('Limite de exportações atingido. Aguarde antes de tentar novamente.');
      const remaining = new Intl.NumberFormat('pt-BR', {
        style: 'unit',
        unit: 'minute',
        unitDisplay: 'long',
      }).format(Math.ceil(seconds / 60));
      throw new Error('Limite de exportações atingido. Tente novamente em ' + remaining + '.');
    }
    if (!response.ok) throw new Error('Não foi possível exportar. Tente novamente.');
    const result = parseResult(await response.json().catch(() => null), exportPageSchema);
    if (!result.ok) throw new Error('Não foi possível conferir os dados da exportação.');
    const { rows, next, source: check } = result.data;
    source ??= check;
    if (
      !source ||
      (check && (check.total !== source.total || check.stamp !== source.stamp)) ||
      (!next && !check) ||
      (next && rows.length === 0) ||
      (cursor &&
        next &&
        (next.date < cursor.date || (next.date === cursor.date && next.key <= cursor.key)))
    )
      throw new Error(changed);

    loaded += rows.length;
    if (loaded > source.total || (next ? loaded >= source.total : loaded !== source.total))
      throw new Error(changed);
    if (rows.length > 0) {
      chunks.push(rows.map((row) => encodeExportRow(columns, row)).join('\r\n') + '\r\n');
      canonical.push(rows.map((row) => JSON.stringify(row)).join('\n'));
    }
    onProgress(loaded, source.total);
    cursor = next;
  } while (cursor);

  signal.throwIfAborted();
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical.join('\n')),
  );
  signal.throwIfAborted();
  const stamp = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (stamp !== source.stamp) throw new Error(changed);
  const from = filters.from.slice(0, 7);
  const to = filters.to.slice(0, 7);
  return {
    blob: new Blob(chunks, { type: 'text/csv;charset=utf-8' }),
    filename: `${slug}-${from}${from === to ? '' : `-a-${to}`}.csv`,
  };
}
