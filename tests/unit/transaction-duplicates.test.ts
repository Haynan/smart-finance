import { expect, test } from 'vitest';
import {
  duplicatePairPayloadSchema,
  duplicateMergePayloadSchema,
  duplicateSideSchema,
  validateDuplicateMergePreview,
  validateDuplicateMergeReversal,
  duplicateMergeRecordSchema,
} from '@/domain/transaction-duplicates';
import {
  duplicatePair,
  duplicateMergePayload,
  duplicatePreview,
  duplicateFirst,
  duplicateReversal,
  duplicateMergeRecord,
  canonicalC,
  mergeId,
  physicalA,
  physicalB,
} from '../fixtures/transaction-duplicates';

test('CAS exige os físicos e efetivos, sem aceitar IDs de família ou ponta repetida', () => {
  expect(duplicatePairPayloadSchema.safeParse(duplicatePair).success).toBe(true);
  for (const payload of [
    { ...duplicatePair, effectiveFirst: undefined },
    { ...duplicatePair, second: duplicatePair.first },
    { ...duplicatePair, householdId: canonicalC },
  ])
    expect(duplicatePairPayloadSchema.safeParse(payload).success).toBe(false);
  expect(
    duplicateMergePayloadSchema.safeParse({ ...duplicateMergePayload, canonicalId: canonicalC })
      .success,
  ).toBe(false);
});

test('evidência física shadow exige registro efetivo exato e aceita C como canônico', () => {
  const first = {
    ...duplicateFirst,
    identity: {
      transactionId: physicalA,
      canonicalId: canonicalC,
      shadowMergeId: mergeId,
      shadowMergeVersion: 1,
    },
    effectiveTransaction: { ...duplicateFirst.transaction, id: canonicalC, version: 3 },
  };
  expect(duplicateSideSchema.safeParse(first).success).toBe(true);
  expect(duplicateSideSchema.safeParse({ ...first, effectiveTransaction: null }).success).toBe(
    false,
  );
  const payload = {
    ...duplicateMergePayload,
    effectiveFirst: { id: canonicalC, version: 3 },
    canonicalId: canonicalC,
  };
  const preview = {
    ...duplicatePreview,
    first,
    canonicalId: canonicalC,
    shadowId: physicalB,
    hiddenCash: { ...duplicatePreview.hiddenCash, transactionId: physicalB },
  };
  expect(validateDuplicateMergePreview(payload, preview)).toEqual(preview);
  expect(() =>
    validateDuplicateMergePreview(payload, {
      ...preview,
      first: { ...first, effectiveTransaction: { ...first.effectiveTransaction, version: 4 } },
    }),
  ).toThrow();
});

test('prévia não troca valor, sinal, candidato, canônico ou decisões relevantes', () => {
  expect(validateDuplicateMergePreview(duplicateMergePayload, duplicatePreview)).toEqual(
    duplicatePreview,
  );
  for (const change of [
    { canonicalId: physicalA },
    { candidateId: canonicalC },
    { affectedCandidates: [] },
    { hiddenCash: { ...duplicatePreview.hiddenCash, centsSigned: '10001' } },
    { hiddenCash: null },
  ])
    expect(() =>
      validateDuplicateMergePreview(duplicateMergePayload, { ...duplicatePreview, ...change }),
    ).toThrow();
});

test('reversão valida associação atual sem reaplicar bases históricas e mantém null de origem', () => {
  expect(validateDuplicateMergeReversal({ id: mergeId, version: 1 }, duplicateReversal)).toEqual(
    duplicateReversal,
  );
  expect(() =>
    validateDuplicateMergeReversal({ id: mergeId, version: 2 }, duplicateReversal),
  ).toThrow();
  expect(() =>
    validateDuplicateMergeReversal({ id: physicalA, version: 1 }, duplicateReversal),
  ).toThrow();
  const current = {
    ...duplicateReversal,
    canonical: {
      ...duplicateReversal.canonical,
      transaction: {
        ...duplicateReversal.canonical.transaction,
        cents: null,
        description: 'Correção posterior',
      },
    },
    shadow: {
      ...duplicateReversal.shadow,
      effectiveTransaction: {
        ...duplicateReversal.canonical.transaction,
        cents: null,
        description: 'Correção posterior',
      },
    },
  };
  expect(validateDuplicateMergeReversal({ id: mergeId, version: 1 }, current)).toEqual(current);
});

test('histórico preserva prévia aprovada e exige mesmo par físico/canônico do vínculo', () => {
  expect(duplicateMergeRecordSchema.safeParse(duplicateMergeRecord).success).toBe(true);
  expect(
    duplicateMergeRecordSchema.safeParse({ ...duplicateMergeRecord, canonicalId: canonicalC })
      .success,
  ).toBe(false);
});

test('MERGE pode reavaliar DISTINCT, com aviso explícito da decisão física anterior', () => {
  const previous = {
    ...duplicatePreview,
    affectedCandidates: [{ id: duplicatePreview.candidateId, version: 1, state: 'DISTINCT' }],
    warnings: ['PREVIOUS_DISTINCT'],
  };
  expect(validateDuplicateMergePreview(duplicateMergePayload, previous)).toEqual(previous);
  expect(() =>
    validateDuplicateMergePreview(duplicateMergePayload, { ...previous, warnings: [] }),
  ).toThrow();
});
