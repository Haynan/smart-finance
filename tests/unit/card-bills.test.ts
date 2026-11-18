import { expect, test, vi } from 'vitest';
import {
  cardBillPayloadSchema,
  cardBillPreviewSchema,
  cardBillSummarySchema,
  cardBillSourceSchema,
  cardBillCandidateSchema,
  cardBillSaveSchema,
  cardBillSchema,
  cardBillItemSchema,
  validateCardBillPreview,
  isStrongBillMatch,
} from '@/domain/card-bills';
import {
  payload,
  preview,
  source,
  candidate,
  bill,
  alias,
  transaction,
  emptySummary,
  billRecord,
  itemRecord,
} from '../fixtures/card-bills';

const basis = {
  transactionId: transaction,
  canonicalId: transaction,
  accountId: payload.accountId,
  version: 3,
  date: candidate.date,
  description: candidate.description,
  cents: '8000',
  originalCents: '8000',
  originalCurrency: 'BRL',
  direction: 'OUT',
  economicType: 'UNCLASSIFIED',
  categoryId: null,
  operatorId: null,
  reviewState: 'UNREVIEWED',
  responsibility: 'UNASSIGNED',
  needsReview: true,
  importUndoneAt: null,
  obligations: [],
  provenance: candidate.provenance,
};

test('uma linha de ajuste pode pedir revisão financeira com a origem do demonstrativo preservada', () => {
  const manualBasis = { cents: '-3000', currency: 'BRL' };
  const row = {
    ...itemRecord,
    kind: 'ADJUSTMENT',
    description: 'Estorno integralmente financiado antes da devolução',
    transactionId: null,
    canonicalId: null,
    cents: '-3000',
    originalCents: '-3000',
    originalCurrency: 'BRL',
    importedChargeId: null,
    approvedBasis: manualBasis,
    currentBasis: manualBasis,
    obligationId: null,
    obligationVersion: null,
    needsReview: true,
  };
  expect(cardBillItemSchema.parse(row)).toEqual(row);
  expect(
    cardBillItemSchema.safeParse({ ...row, currentBasis: null, needsReview: false }).success,
  ).toBe(false);
});
const txPayload = {
  ...payload,
  addItems: [{ kind: 'TRANSACTION', transactionId: transaction, transactionVersion: 3 }],
};
const txPreview = {
  ...preview,
  additions: [
    {
      ...preview.additions[0],
      kind: 'TRANSACTION',
      transactionId: transaction,
      description: candidate.description,
      approvedBasis: basis,
      needsReview: true,
    },
  ],
  summaryAfter: { ...preview.summaryAfter, pendingReviewCount: 1 },
};

test('limite textual de agregado é validado antes de BigInt sem reduzir somas legítimas', () => {
  for (const knownItemsCents of ['9'.repeat(100000), 'valor inválido']) {
    const convert = vi.spyOn(globalThis, 'BigInt');
    try {
      expect(
        cardBillSummarySchema.safeParse({
          ...emptySummary,
          totalCents: '0',
          knownItemsCents,
          itemCount: 2,
        }).success,
      ).toBe(false);
      expect(convert.mock.calls.length).toBe(0);
    } finally {
      convert.mockRestore();
    }
  }
  expect(
    cardBillSummarySchema.parse({
      ...emptySummary,
      totalCents: '10000',
      knownItemsCents: '50999999999999949',
      unexplainedCents: '-50999999999989949',
      itemCount: 51,
      coverageState: 'INCOMPLETE',
    }),
  ).toBeTruthy();
});

test('bases, proveniência e valor aprovado são validados sem ocultar dinheiro inválido', () => {
  expect(validateCardBillPreview(txPayload, txPreview)).toEqual(txPreview);
  for (const patch of [
    { cents: -1 },
    { cents: '-1' },
    { provenance: [{ ...candidate.provenance[0], billId: 'outro' }] },
  ]) {
    expect(cardBillCandidateSchema.safeParse({ ...candidate, ...patch }).success).toBe(false);
  }
  expect(cardBillItemSchema.safeParse({ ...itemRecord, cents: '7999' }).success).toBe(false);
  expect(
    cardBillSchema.safeParse({
      ...billRecord,
      itemCount: 0,
      knownItemsCents: '0',
      unexplainedCents: '10000',
      pendingReviewCount: 1,
    }).success,
  ).toBe(false);
  for (const patch of [
    { description: 'Outra compra' },
    { economicType: 'CARD_PAYMENT' },
    { canonicalId: bill },
    { cents: 8000 },
    { version: 4 },
    { direction: 'IN' },
    { importUndoneAt: '2058-03-15T00:00:00Z' },
  ]) {
    expect(() =>
      validateCardBillPreview(txPayload, {
        ...txPreview,
        additions: [{ ...txPreview.additions[0], approvedBasis: { ...basis, ...patch } }],
      }),
    ).toThrow();
  }
});

test('remoção deve conservar a base aprovada mesmo se a origem mudou', () => {
  const input = { ...payload, id: bill, addItems: [], removeItemIds: [transaction] };
  const removal = {
    id: transaction,
    kind: 'ADJUSTMENT',
    transactionId: null,
    cents: '8000',
    approvedBasis: preview.additions[0].approvedBasis,
    currentBasis: preview.additions[0].approvedBasis,
    needsReview: false,
  };
  const result = {
    ...preview,
    id: bill,
    additions: [],
    removals: [removal],
    summaryBefore: preview.summaryAfter,
    summaryAfter: {
      ...preview.summaryAfter,
      itemCount: 0,
      knownItemsCents: '0',
      unexplainedCents: '10000',
    },
  };
  expect(validateCardBillPreview(input, result)).toEqual(result);
  expect(() =>
    validateCardBillPreview(input, {
      ...result,
      removals: [{ ...removal, approvedBasis: { cents: '1000', currency: 'BRL' } }],
    }),
  ).toThrow();
  expect(() =>
    validateCardBillPreview(input, {
      ...result,
      removals: [{ ...removal, needsReview: true }],
      summaryBefore: { ...result.summaryBefore, pendingReviewCount: 1 },
    }),
  ).toThrow();
  expect(() =>
    validateCardBillPreview(input, { ...result, removals: [{ ...removal, id: bill }] }),
  ).toThrow();
});

test('encargo exige seleção da fonte real; FX e fonte alterada mantêm pendência explícita', () => {
  const charge = { id: 'iof', type: 'IOF', cents: '2000', currency: 'USD' };
  const input = {
    ...payload,
    importedBillId: source.importedBillId,
    totalCents: null,
    addItems: [
      {
        kind: 'ADJUSTMENT',
        description: 'Encargo conferido',
        cents: null,
        importedChargeId: 'iof',
      },
    ],
  };
  const result = {
    ...preview,
    importedBillId: source.importedBillId,
    totalCents: null,
    sourceSnapshot: { ...source.sourceSnapshot, financeCharges: [charge] },
    additions: [
      {
        ...preview.additions[0],
        description: 'Encargo conferido',
        cents: null,
        originalCents: '2000',
        originalCurrency: 'USD',
        importedChargeId: 'iof',
        approvedBasis: { importedBillId: source.importedBillId, charge },
      },
    ],
    summaryAfter: { ...emptySummary, itemCount: 1, unknownItemCount: 1 },
  };
  expect(validateCardBillPreview(input, result).summaryAfter).toMatchObject({
    coverageState: 'UNKNOWN',
    knownItemsCents: '0',
    unknownItemCount: 1,
    unexplainedCents: null,
  });
  expect(() =>
    validateCardBillPreview(input, { ...result, sourceSnapshot: source.sourceSnapshot }),
  ).toThrow();
  expect(() =>
    validateCardBillPreview(input, {
      ...result,
      additions: [{ ...result.additions[0], approvedBasis: { importedBillId: bill, charge } }],
    }),
  ).toThrow();
  const reviewInput = { ...input, id: bill, addItems: [] };
  const review = {
    ...result,
    id: bill,
    additions: [],
    summaryBefore: { ...emptySummary, pendingReviewCount: 1 },
    summaryAfter: emptySummary,
    warnings: ['SOURCE_CHANGED', 'INCOMPLETE_COVERAGE'],
  };
  expect(validateCardBillPreview(reviewInput, review).summaryAfter.pendingReviewCount).toBe(0);
  expect(() =>
    validateCardBillPreview(reviewInput, { ...review, warnings: ['INCOMPLETE_COVERAGE'] }),
  ).toThrow();
  expect(
    cardBillPayloadSchema.safeParse({ ...input, addItems: [...input.addItems, ...input.addItems] })
      .success,
  ).toBe(false);
});

test('alteração manual de metadados precisa de aviso e cobertura completa só sem pendências', () => {
  const input = { ...payload, importedBillId: source.importedBillId };
  const result = {
    ...preview,
    importedBillId: source.importedBillId,
    sourceSnapshot: source.sourceSnapshot,
    warnings: ['MANUAL_METADATA', 'INCOMPLETE_COVERAGE'],
  };
  expect(validateCardBillPreview(input, result)).toEqual(result);
  expect(() =>
    validateCardBillPreview(input, { ...result, warnings: ['INCOMPLETE_COVERAGE'] }),
  ).toThrow();
  const complete = {
    ...preview,
    totalCents: '8000',
    summaryAfter: {
      ...preview.summaryAfter,
      totalCents: '8000',
      unexplainedCents: '0',
      coverageState: 'COMPLETE',
    },
    warnings: [],
  };
  expect(
    validateCardBillPreview({ ...payload, totalCents: '8000' }, complete).summaryAfter
      .coverageState,
  ).toBe('COMPLETE');
  expect(
    cardBillSummarySchema.parse({
      ...preview.summaryAfter,
      knownItemsCents: '1999999999999998',
      itemCount: 2,
      unexplainedCents: '-1999999999989998',
    }),
  ).toBeTruthy();
});

test('US-06-01: prévia conserva diferença, nulos e soma acima do limite individual', () => {
  expect(validateCardBillPreview(payload, preview)).toEqual(preview);
  expect(
    cardBillSummarySchema.parse({
      ...emptySummary,
      knownItemsCents: '1999999999999998',
      itemCount: 2,
    }),
  ).toBeTruthy();
  expect(
    cardBillSummarySchema.safeParse({ ...preview.summaryAfter, unexplainedCents: '0' }).success,
  ).toBe(false);
  expect(cardBillSummarySchema.safeParse({ ...emptySummary, totalCents: '0' }).success).toBe(false);
  expect(cardBillSummarySchema.safeParse({ ...emptySummary, unknownItemCount: 1 }).success).toBe(
    false,
  );
});
test('deltas são distintos, limitados por comando e dinheiro exige string', () => {
  expect(
    cardBillPayloadSchema.safeParse({
      ...payload,
      addItems: Array.from({ length: 51 }, () => payload.addItems[0]),
    }).success,
  ).toBe(false);
  expect(cardBillPayloadSchema.safeParse({ ...payload, removeItemIds: [bill, bill] }).success).toBe(
    false,
  );
  expect(
    cardBillPayloadSchema.safeParse({
      ...payload,
      addItems: Array(2).fill({
        kind: 'TRANSACTION',
        transactionId: transaction,
        transactionVersion: 1,
      }),
    }).success,
  ).toBe(false);
  expect(cardBillPayloadSchema.safeParse({ ...payload, totalCents: 10000 }).success).toBe(false);
  expect(cardBillPayloadSchema.safeParse({ ...payload, actorId: bill }).success).toBe(false);
});
test('prévia deve corresponder ao payload e ao efeito exato do delta', () => {
  for (const altered of [
    { ...preview, accountId: bill },
    { ...preview, additions: [] },
    { ...preview, totalCents: '8000' },
    { ...preview, summaryAfter: { ...preview.summaryAfter, itemCount: 2 } },
    { ...preview, additions: [{ ...preview.additions[0], cents: '7999' }] },
  ])
    expect(() => validateCardBillPreview(payload, altered)).toThrow();
  expect(cardBillPreviewSchema.safeParse({ ...preview, sourceSnapshot: {} }).success).toBe(false);
  const noItems = { ...payload, id: bill, addItems: [], totalCents: null };
  expect(() =>
    validateCardBillPreview(noItems, {
      ...preview,
      id: bill,
      additions: [],
      totalCents: null,
      summaryBefore: { ...emptySummary, pendingReviewCount: 1 },
      summaryAfter: { ...emptySummary, pendingReviewCount: 1 },
    }),
  ).toThrow();
});
test('CAS vem da fatura, nunca da versão1 do envelope de prévia', () => {
  const command = {
    version: 4,
    key: bill,
    reason: 'Conferir fatura',
    payload: { ...payload, id: bill },
    preview: { ...preview, id: bill },
  };
  expect(cardBillSaveSchema.safeParse(command).success).toBe(true);
  expect(cardBillSaveSchema.safeParse({ ...command, version: 0 }).success).toBe(false);
  expect(cardBillSaveSchema.safeParse({ ...command, payload, preview }).success).toBe(false);
  expect(cardBillSaveSchema.safeParse({ ...command, payload, preview, version: 0 }).success).toBe(
    true,
  );
});
test('match forte compara alias exato e billId único, sem promover ambiguidade', () => {
  const s = cardBillSourceSchema.parse(source),
    c = cardBillCandidateSchema.parse(candidate);
  expect(isStrongBillMatch(s, c)).toBe(true);
  expect(isStrongBillMatch(s, { ...c, provenance: [] })).toBe(false);
  expect(
    isStrongBillMatch(s, { ...c, provenance: [{ ...c.provenance[0], accountRefId: bill }] }),
  ).toBe(false);
  expect(
    isStrongBillMatch(s, {
      ...c,
      provenance: [
        ...c.provenance,
        {
          ...c.provenance[0],
          refId: transaction,
          billId: 'other',
          cardMetadata: { billId: 'other' },
        },
      ],
    }),
  ).toBe(false);
  expect(
    isStrongBillMatch(s, {
      ...c,
      provenance: [
        ...c.provenance,
        {
          ...c.provenance[0],
          refId: transaction,
          accountRefId: bill,
          billId: 'other',
          cardMetadata: { billId: 'other' },
        },
      ],
    }),
  ).toBe(true);
  expect(isStrongBillMatch({ ...s, accountRefId: alias, accountId: bill }, c)).toBe(false);
});
