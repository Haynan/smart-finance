import { expect, test } from 'vitest';
import { duplicateCandidateSchema } from '../../src/domain/imports';

const firstId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const record = {
  id: firstId,
  description: 'Compra sintética',
  date: '2026-11-09',
  direction: 'OUT',
  source: 'PLUGGY',
  cents: '999999999999999',
  originalCents: '-999999999999999',
  originalCurrency: 'BRL',
};
const candidate = {
  id: '33333333-3333-4333-8333-333333333333',
  account_id: '44444444-4444-4444-8444-444444444444',
  first_transaction_id: firstId,
  second_transaction_id: secondId,
  match_kind: 'ATTRIBUTES',
  matched_value: null,
  first_record: record,
  second_record: { ...record, id: secondId, source: 'MANUAL', originalCents: null },
};

test('US-04-03: coincidência conserva os dois registros e centavos exatos como texto', () => {
  const parsed = duplicateCandidateSchema.parse(candidate);
  expect(parsed.first_record.cents).toBe('999999999999999');
  expect(parsed.first_record.originalCents).toBe('-999999999999999');
  expect(parsed.second_record.id).toBe(secondId);
  expect(parsed.second_record.source).toBe('MANUAL');
  expect(parsed.second_record.originalCents).toBeNull();
});

test('US-04-03: moeda sem conversão permanece ausente, preservando o original', () => {
  const parsed = duplicateCandidateSchema.parse({
    ...candidate,
    match_kind: 'BANK_REFERENCE',
    matched_value: 'NSU sintético',
    first_record: { ...record, cents: null, originalCents: '-1050', originalCurrency: 'USD' },
  });
  expect(parsed.first_record.cents).toBeNull();
  expect(parsed.first_record.originalCents).toBe('-1050');
  expect(parsed.first_record.originalCurrency).toBe('USD');
});

test('US-04-03: DTO rejeita número monetário, data inválida e moeda inválida', () => {
  for (const change of [
    { cents: 1490 },
    { cents: '1.49' },
    { cents: '-1490' },
    { originalCents: '1000000000000000' },
    { date: '2026-02-30' },
    { originalCurrency: 'usd' },
  ]) {
    expect(
      duplicateCandidateSchema.safeParse({ ...candidate, first_record: { ...record, ...change } })
        .success,
    ).toBe(false);
  }
});

test('US-04-03: candidato exige dois registros correspondentes e motivo coerente', () => {
  for (const change of [
    { second_record: record },
    { first_transaction_id: secondId },
    { match_kind: 'BANK_REFERENCE' },
    { matched_value: 'Referência inesperada' },
  ]) {
    expect(duplicateCandidateSchema.safeParse({ ...candidate, ...change }).success).toBe(false);
  }
});
