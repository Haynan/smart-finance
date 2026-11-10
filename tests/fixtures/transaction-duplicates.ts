import type { ReviewTransaction } from '@/domain/transaction-review';
import type {
  DuplicateSide,
  DuplicatePairPayload,
  DuplicateMergePayload,
  DuplicateCandidate,
  DuplicateMergePreview,
  DuplicateMergeReversalPreview,
  DuplicateMergeRecord,
} from '@/domain/transaction-duplicates';

export const duplicateId = '55555555-5555-4555-8555-555555555555';
export const mergeId = '66666666-6666-4666-8666-666666666666';
export const physicalA = '11111111-1111-4111-8111-111111111111';
export const physicalB = '22222222-2222-4222-8222-222222222222';
export const canonicalC = '33333333-3333-4333-8333-333333333333';
export const familyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const duplicateTransaction: ReviewTransaction = {
  id: physicalA,
  accountId: familyId,
  source: 'CSV',
  sourceDateRaw: '2026-11-10',
  dateSemantic: 'CIVIL',
  sourceInstant: null,
  date: '2026-11-10',
  period: '2026-11-01',
  description: 'Compra sintética',
  cents: '10001',
  originalCents: '-10001',
  originalCurrency: 'BRL',
  direction: 'OUT',
  status: 'POSTED',
  economicType: 'UNCLASSIFIED',
  categoryId: null,
  payerId: null,
  operatorId: null,
  reviewState: 'UNREVIEWED',
  needsReview: false,
  responsibility: 'UNASSIGNED',
  version: 1,
  accountName: 'Conta sintética',
  accountType: 'BANK',
  ownership: 'JOINT',
  ownerId: null,
  hasObligation: false,
  hasCounterparty: false,
  obligationId: null,
  obligationVersion: null,
  importUndoneAt: null,
  reviewedBy: null,
  reviewedAt: null,
};
export const duplicateFirst = {
  transaction: duplicateTransaction,
  identity: {
    transactionId: physicalA,
    canonicalId: physicalA,
    shadowMergeId: null,
    shadowMergeVersion: null,
  },
  effectiveTransaction: null,
  source: { externalRefCount: 0, importRowCount: 1, pendingRevision: false, sourceMissing: false },
  financial: { obligations: [], payment: null, transfer: null, periodClosed: false },
} satisfies DuplicateSide;
export const duplicateSecond = {
  ...duplicateFirst,
  transaction: { ...duplicateTransaction, id: physicalB, source: 'MANUAL' as const },
  identity: { ...duplicateFirst.identity, transactionId: physicalB, canonicalId: physicalB },
} satisfies DuplicateSide;
export const duplicatePair = {
  candidateId: duplicateId,
  first: { id: physicalA, version: 1 },
  second: { id: physicalB, version: 1 },
  effectiveFirst: { id: physicalA, version: 1 },
  effectiveSecond: { id: physicalB, version: 1 },
} satisfies DuplicatePairPayload;
export const duplicateMergePayload = {
  ...duplicatePair,
  canonicalId: physicalB,
} satisfies DuplicateMergePayload;
export const duplicateCandidate = {
  id: duplicateId,
  householdId: familyId,
  accountId: familyId,
  version: 1,
  state: 'OPEN',
  effectiveState: 'OPEN',
  first: duplicateFirst,
  second: duplicateSecond,
  matchKind: 'ATTRIBUTES',
  matchedValue: null,
  mergeId: null,
  decidedBy: null,
  decidedAt: null,
  decisionReason: null,
  createdAt: '2026-11-10T12:00:00Z',
} satisfies DuplicateCandidate;
export const duplicatePreview = {
  candidateId: duplicateId,
  version: 1,
  canonicalId: physicalB,
  shadowId: physicalA,
  first: duplicateFirst,
  second: duplicateSecond,
  affectedCandidates: [{ id: duplicateId, version: 1, state: 'OPEN' }],
  activeCountBefore: 2,
  activeCountAfter: 1,
  hiddenCash: {
    transactionId: physicalA,
    accountId: familyId,
    status: 'POSTED',
    centsSigned: '-10001',
  },
  warnings: [],
  blocked: null,
} satisfies DuplicateMergePreview;
export const duplicateReversal = {
  id: mergeId,
  version: 1,
  canonical: duplicateSecond,
  shadow: {
    ...duplicateFirst,
    identity: {
      transactionId: physicalA,
      canonicalId: physicalB,
      shadowMergeId: mergeId,
      shadowMergeVersion: 1,
    },
    effectiveTransaction: duplicateSecond.transaction,
  },
  activeCountBefore: 1,
  activeCountAfter: 2,
  dependencies: [],
  blocked: null,
  warnings: [],
} satisfies DuplicateMergeReversalPreview;
export const duplicateMergeRecord = {
  id: mergeId,
  householdId: familyId,
  candidateId: duplicateId,
  canonicalId: physicalB,
  shadowId: physicalA,
  state: 'ACTIVE',
  version: 1,
  approvedPreview: duplicatePreview,
  createdBy: familyId,
  createdAt: '2026-11-10T12:00:00Z',
  reason: 'Mesma compra informada e importada',
  reversedBy: null,
  reversedAt: null,
  reversalReason: null,
} satisfies DuplicateMergeRecord;
