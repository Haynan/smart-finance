import { expect, test } from 'vitest';
import {
  statementOptionsSchema,
  statementRowSchema,
  statementManifestSchema,
} from '@/domain/statement-import';

export const csvOptions = {
  format: 'CSV',
  encoding: 'utf-8',
  delimiter: ';',
  hasHeader: true,
  dateFormat: 'BR',
  numberFormat: 'PT_BR',
  currency: 'BRL',
  columns: { date: 0, description: 1, amount: 2 },
  direction: { mode: 'SIGNED' },
};
const id = '11111111-1111-4111-8111-111111111111';
const row = {
  ordinal: 1,
  externalId: null,
  sourceDateRaw: '10/11/2026',
  dateSemantic: 'CIVIL',
  civilDate: '2026-11-10',
  instant: null,
  description: 'Compra sintética',
  originalCents: '-12095',
  originalCurrency: 'BRL',
  cents: '12095',
  direction: 'OUT',
  status: 'POSTED',
};
test('US-04-06: contrato de opções é explícito e não aceita campos, índices ou rótulos ambíguos', () => {
  expect(statementOptionsSchema.parse(csvOptions)).toEqual(csvOptions);
  expect(statementOptionsSchema.parse({ format: 'OFX', encoding: 'windows-1252' })).toEqual({
    format: 'OFX',
    encoding: 'windows-1252',
  });
  for (const options of [
    { ...csvOptions, delimiter: '\t' },
    { ...csvOptions, columns: { date: 0, description: 0, amount: 2 } },
    { ...csvOptions, columns: { date: -1, description: 1, amount: 2 } },
    { ...csvOptions, dynamicTyping: true },
    { ...csvOptions, direction: { mode: 'COLUMN', column: 3, inValue: 'C', outValue: 'C' } },
    { format: 'OFX', encoding: 'utf-16' },
  ])
    expect(statementOptionsSchema.safeParse(options).success).toBe(false);
});
test('US-04-06: manifesto tem blocos contíguos de até 200 e preserva semântica monetária/data', () => {
  const manifest = {
    accountId: id,
    accountVersion: 1,
    format: 'CSV',
    fileHash: 'a'.repeat(64),
    mappingHash: 'b'.repeat(64),
    fileBytes: 100,
    totalRows: 1,
    startOrdinal: 1,
    sourceAccountReference: null,
    sourceAccountType: null,
    currency: 'BRL',
    options: csvOptions,
    rows: [row],
  };
  expect(statementManifestSchema.safeParse(manifest).success).toBe(true);
  for (const value of [
    { ...manifest, fileBytes: 2097153 },
    { ...manifest, totalRows: 10001 },
    { ...manifest, rows: [{ ...row, ordinal: 2 }] },
    {
      ...manifest,
      rows: Array.from({ length: 201 }, (_, index) => ({ ...row, ordinal: index + 1 })),
    },
  ])
    expect(statementManifestSchema.safeParse(value).success).toBe(false);
  for (const value of [
    { ...row, originalCents: '-1.5' },
    { ...row, cents: '1' },
    { ...row, instant: '2026-11-10T00:00:00Z' },
    { ...row, civilDate: '2026-02-30' },
  ])
    expect(statementRowSchema.safeParse(value).success).toBe(false);
  expect(
    statementRowSchema.safeParse({ ...row, originalCurrency: 'USD', cents: null }).success,
  ).toBe(true);
  expect(
    statementManifestSchema.safeParse({ ...manifest, rows: [{ ...row, externalId: 'not-csv' }] })
      .success,
  ).toBe(false);
  expect(
    statementManifestSchema.safeParse({
      ...manifest,
      format: 'OFX',
      options: { format: 'OFX', encoding: 'utf-8' },
      sourceAccountType: 'BANK',
      sourceAccountReference: 'BANK ••••1234',
    }).success,
  ).toBe(false);
});
