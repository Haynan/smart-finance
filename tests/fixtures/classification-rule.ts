import { reviewId, reviewOtherId, reviewPayload, reviewPreview } from './transaction-review';

export const rulePayload = {
  name: 'Entrada sintética',
  priority: 10,
  mode: 'SUGGESTION',
  criteria: {
    description: 'entrada',
    accountId: null,
    counterpartyTransactionId: null,
    minCents: null,
    maxCents: null,
  },
  classification: {
    economicType: 'INCOME',
    categoryId: reviewOtherId,
    operatorId: null,
    policy: null,
  },
  dateBasisConfirmed: false,
};
export const ruleRow = {
  ...rulePayload,
  id: reviewOtherId,
  household_id: reviewId,
  active: true,
  version: 2,
  created_by: reviewId,
  created_at: '2026-11-10T00:00:00Z',
  updated_at: '2026-11-10T00:00:00Z',
  date_basis_confirmed: false,
};
export const ruleApplicationPreview = {
  rule: { id: reviewOtherId, version: 2, name: rulePayload.name },
  payload: reviewPayload,
  classification: reviewPreview,
};
export const ruleApplicationRow = {
  id: reviewOtherId,
  household_id: reviewId,
  transaction_id: reviewId,
  rule_id: reviewOtherId,
  rule_version: 2,
  state: 'APPLIED',
  reason_code: 'APPLIED',
  rule_snapshot: rulePayload,
  candidates: [{ id: reviewOtherId, name: rulePayload.name, priority: 10, mode: 'SUGGESTION' }],
  generated_obligation_id: null,
  version: 1,
  created_at: '2026-11-10T00:00:00Z',
  undone_at: null,
};
export const ruleUndoPreview = {
  id: reviewOtherId,
  version: 1,
  transactionId: reviewId,
  transactionVersion: 4,
  description: 'Entrada sintética',
  cents: '10001',
  before: {
    ...reviewPreview.records[0].after,
    reviewedBy: reviewId,
    reviewedAt: '2026-11-10T00:00:00Z',
  },
  after: { ...reviewPreview.records[0].before, reviewedBy: null, reviewedAt: null },
  generatedObligationId: null,
  purchase: null,
};
