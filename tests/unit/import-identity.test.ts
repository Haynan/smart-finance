import { expect, test } from 'vitest';
import { importedTransactionSchema, importRowReadSchema } from '@/domain/imports';
import { physicalA, physicalB } from '../fixtures/transaction-duplicates';
const imported = {
  transaction_id: physicalA,
  account_id: physicalB,
  description: 'Origem sintética',
  civil_date: '2026-11-10',
  source_date_raw: '2026-11-10',
  date_semantic: 'CIVIL',
  direction: 'OUT',
  status: 'POSTED',
  cents: '10001',
  original_cents: '-10001',
  original_currency: 'BRL',
  needs_review: false,
};
test('origem importada exige identidade física e ativa distintas, sem resolver transaction_id silenciosamente', () => {
  expect(importedTransactionSchema.safeParse(imported).success).toBe(false);
  const record = {
    ...imported,
    origin_transaction_id: physicalA,
    canonical_id: physicalB,
    origin_version: 3,
  };
  const parsed = importedTransactionSchema.parse(record);
  expect(parsed).toMatchObject({
    transaction_id: physicalA,
    origin_transaction_id: physicalA,
    canonical_id: physicalB,
    origin_version: 3,
  });
  expect(
    importedTransactionSchema.safeParse({ ...record, origin_transaction_id: physicalB }).success,
  ).toBe(false);
  expect(importedTransactionSchema.safeParse({ ...record, origin_version: 0 }).success).toBe(false);
});
test('linhas de arquivo também exigem identidade física preservada no contrato', () => {
  expect(importRowReadSchema.shape).toHaveProperty('origin_transaction_id');
  expect(importRowReadSchema.shape).toHaveProperty('canonical_id');
  expect(importRowReadSchema.shape).toHaveProperty('origin_version');
});
