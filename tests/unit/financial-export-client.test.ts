import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { collectFinancialExport } from '@/app/app/relatorios/export-client';
import type { ExportFilters } from '@/domain/financial-export';

const filters: ExportFilters = {
  dataset: 'TRANSACTIONS',
  from: '2045-03-01',
  to: '2045-03-01',
  origin: 'CSV',
  status: 'POSTED',
};
const entry = [
  'origem',
  '1',
  '2045-03-07',
  '2045-03-01',
  '=1+1',
  'CSV',
  'POSTED',
  'OUT',
  'EXPENSE',
  '-200',
  'BRL',
  'conta',
  null,
];
function selection(total: number) {
  const rows = Array.from({ length: total }, () => JSON.stringify(entry));
  return { total, stamp: createHash('sha256').update(rows.join('\n')).digest('hex') };
}
const source = selection(51);
const next = { date: '2045-03-07', key: 'linha-50' };
const first = { rows: Array.from({ length: 50 }, () => entry), next, source };
const last = { rows: [entry], next: null, source };

function page(data: unknown) {
  return Response.json({
    ok: true,
    data,
    version: 1,
    correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
}

afterEach(() => vi.unstubAllGlobals());

it('só monta o CSV depois de percorrer as páginas e conferir o total, filtros e assinatura', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(page(first)).mockResolvedValueOnce(page(last));
  vi.stubGlobal('fetch', fetch);
  const onProgress = vi.fn();
  const result = await collectFinancialExport(filters, {
    signal: new AbortController().signal,
    onProgress,
  });

  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
    { filters, cursor: null },
    { filters, cursor: next },
  ]);
  expect(onProgress.mock.calls).toEqual([
    [50, 51],
    [51, 51],
  ]);
  expect(result.filename).toBe('lancamentos-2045-03.csv');
  expect(Array.from(new Uint8Array(await result.blob.arrayBuffer()).slice(0, 3))).toEqual([
    239, 187, 191,
  ]);
  const csv = await result.blob.text();
  expect(csv.match(/"’=1\+1"/g)).toHaveLength(51);
  expect(csv).toContain('"-200"');
});

it('cancela antes de pedir outra página ou devolver o arquivo', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(page(first));
  vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  await expect(
    collectFinancialExport(filters, {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('US-11-03: explica a espera após o limite e não devolve o CSV parcial', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(page(first))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '95' } }));
  vi.stubGlobal('fetch', fetch);
  await expect(
    collectFinancialExport(filters, {
      signal: new AbortController().signal,
      onProgress: vi.fn(),
    }),
  ).rejects.toThrow('Limite de exportações atingido. Tente novamente em 2 minutos.');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejeita uma seleção alterada durante o download, mesmo com a contagem intacta', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(page(first))
    .mockResolvedValueOnce(page({ ...last, source: { ...source, stamp: 'b'.repeat(64) } }));
  vi.stubGlobal('fetch', fetch);
  await expect(
    collectFinancialExport(filters, {
      signal: new AbortController().signal,
      onProgress: vi.fn(),
    }),
  ).rejects.toThrow('Os dados mudaram');
});

it('rejeita uma página intermediária alterada mesmo se o estado original voltou ao final', async () => {
  const original = selection(101);
  const during = entry.with(9, '-201');
  const middle = Array.from({ length: 50 }, (_, index) => (index === 0 ? during : entry));
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(page({ ...first, source: original }))
    .mockResolvedValueOnce(
      page({
        rows: middle,
        next: { date: '2045-03-08', key: 'linha-100' },
        source: null,
      }),
    )
    .mockResolvedValueOnce(page({ ...last, source: original }));
  vi.stubGlobal('fetch', fetch);
  await expect(
    collectFinancialExport(filters, {
      signal: new AbortController().signal,
      onProgress: vi.fn(),
    }),
  ).rejects.toThrow('Os dados mudaram');
  expect(fetch).toHaveBeenCalledTimes(3);
});
