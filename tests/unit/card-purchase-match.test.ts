import { expect, test } from 'vitest';
import {
  cardPurchaseMatchPreviewSchema,
  releaseCardPurchaseMatchCommandSchema,
} from '@/domain/card-purchase-matches';
import { previewCardPurchasePlan } from '@/domain/card-purchase-plans';
import { resolveIncomeBasis } from '@/domain/money/income';
import { candidate } from '../fixtures/card-bills';

const id = 'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const person = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
] as const;
const terms = {
  accountId: id,
  categoryId: id,
  description: 'Compra sintética',
  contractDate: '2058-11-20',
  firstPeriod: '2058-12-01',
  firstDueDate: '2058-12-10',
  totalCents: '100000',
  installmentCount: 3,
  responsibility: { mode: 'HALF' },
};
const approval = previewCardPurchasePlan(
  terms,
  resolveIncomeBasis('2058-11-01', person, []),
  person,
).occurrences[0].approval;
const transaction = {
  transactionId: candidate.transactionId,
  canonicalId: candidate.transactionId,
  accountId: id,
  version: candidate.version,
  date: '2058-12-10',
  description: candidate.description,
  cents: '33333',
  originalCents: '33333',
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
const preview = {
  occurrenceId: id,
  transactionId: transaction.transactionId,
  transactionVersion: transaction.version,
  decision: 'CONFIRM_MATCH',
  occurrenceVersion: 2,
  planId: id,
  planVersion: 1,
  transaction,
  forecast: { id, version: 1, approval },
  existing: null,
  replacements: [],
  difference: ['0', '0'],
  activeMatchId: null,
};

test('preserva a base de origem e a versão da parcela confirmada, sem aceitar movimento divergente', () => {
  expect(cardPurchaseMatchPreviewSchema.parse(preview)).toEqual(preview);
  expect(cardPurchaseMatchPreviewSchema.safeParse({ ...preview, transactionId: id }).success).toBe(
    false,
  );
  expect(
    cardPurchaseMatchPreviewSchema.safeParse({
      ...preview,
      transactionVersion: transaction.version + 1,
    }).success,
  ).toBe(false);
  expect(
    cardPurchaseMatchPreviewSchema.safeParse({ ...preview, difference: ['1', '-1'] }).success,
  ).toBe(false);
});

test('liberação exige ID e versão da mesma evidência da prévia', () => {
  const request = {
    payload: id,
    preview: {
      matchId: id,
      occurrenceId: id,
      occurrenceVersion: 2,
      transactionId: transaction.transactionId,
      obligationId: id,
      transaction,
      forecast: { id, version: 1, approval },
    },
    version: 2,
    key: id,
    reason: 'Conferência sintética',
  };
  expect(releaseCardPurchaseMatchCommandSchema.safeParse(request).success).toBe(true);
  expect(releaseCardPurchaseMatchCommandSchema.safeParse({ ...request, version: 1 }).success).toBe(
    false,
  );
  expect(
    releaseCardPurchaseMatchCommandSchema.safeParse({
      ...request,
      payload: transaction.transactionId,
    }).success,
  ).toBe(false);
});
