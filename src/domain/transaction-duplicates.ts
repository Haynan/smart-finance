import { z } from 'zod';
import { reviewTransactionSchema, type ReviewTransaction } from './transaction-review';
import { incomeSchema } from './money/income';

const version = z.number().int().positive();
const id = z.uuid();
const pointer = z.strictObject({ id, version });
const nullableId = id.nullable();
const instant = z.iso.datetime({ offset: true });
const positive = incomeSchema.shape.cents.refine((value) => value !== '0');
const state = z.enum(['OPEN', 'DISTINCT', 'MERGED']);
const reason = z.string().trim().min(3).max(500);
const warning = z.enum([
  'ORIGIN_DATES_DIFFER',
  'ORIGIN_DESCRIPTIONS_DIFFER',
  'BANK_PENDING',
  'SOURCE_REVIEW',
  'FINANCIAL_AUTHORITY_PRESERVED',
  'CANONICAL_MANUAL',
  'RESTORES_ACTIVE_SOURCE',
  'PREVIOUS_DISTINCT',
]);
const warnings = z.array(warning).refine((values) => new Set(values).size === values.length);
const blocked = z
  .strictObject({
    code: z.enum(['VALIDATION_ERROR', 'PERIOD_CLOSED']),
    reason: z.string().min(1).max(500),
  })
  .nullable();
const pair = {
  candidateId: id,
  first: pointer,
  second: pointer,
  effectiveFirst: pointer,
  effectiveSecond: pointer,
};
export const duplicatePairPayloadSchema = z
  .strictObject(pair)
  .refine((value) => value.first.id !== value.second.id)
  .refine((value) => value.effectiveFirst.id !== value.effectiveSecond.id);
export type DuplicatePairPayload = z.infer<typeof duplicatePairPayloadSchema>;
export const duplicateMergePayloadSchema = z
  .strictObject({ ...pair, canonicalId: id })
  .refine(
    (value) =>
      value.first.id !== value.second.id && value.effectiveFirst.id !== value.effectiveSecond.id,
  )
  .refine((value) =>
    [value.effectiveFirst.id, value.effectiveSecond.id].includes(value.canonicalId),
  );
export type DuplicateMergePayload = z.infer<typeof duplicateMergePayloadSchema>;
export const duplicateIdentitySchema = pointer;

export const transactionIdentitySchema = z
  .strictObject({
    transactionId: id,
    canonicalId: id,
    shadowMergeId: nullableId,
    shadowMergeVersion: version.nullable(),
  })
  .refine((value) => (value.shadowMergeId === null) === (value.shadowMergeVersion === null))
  .refine(
    (value) => (value.transactionId === value.canonicalId) === (value.shadowMergeId === null),
  );
export type TransactionIdentity = z.infer<typeof transactionIdentitySchema>;
export const transactionIdentityDetailSchema = z
  .strictObject({
    transaction: reviewTransactionSchema.strict(),
    identity: transactionIdentitySchema,
  })
  .refine((value) => value.transaction.id === value.identity.transactionId);
export type TransactionIdentityDetail = z.infer<typeof transactionIdentityDetailSchema>;
export const duplicateSideSchema = z
  .strictObject({
    transaction: reviewTransactionSchema.strict(),
    identity: transactionIdentitySchema,
    effectiveTransaction: reviewTransactionSchema.strict().nullable(),
    source: z.strictObject({
      externalRefCount: z.number().int().nonnegative(),
      importRowCount: z.number().int().nonnegative(),
      pendingRevision: z.boolean(),
      sourceMissing: z.boolean(),
    }),
    financial: z.strictObject({
      obligations: z
        .array(z.strictObject({ id, version, cents: positive }))
        .max(100)
        .refine((values) => new Set(values.map((value) => value.id)).size === values.length),
      payment: z
        .strictObject({ id, version, status: z.enum(['PROVISIONAL', 'CONFIRMED']) })
        .nullable(),
      transfer: z
        .strictObject({ id, version, state: z.enum(['PENDING_COUNTERPART', 'LINKED']) })
        .nullable(),
      periodClosed: z.boolean(),
    }),
  })
  .refine((value) => value.transaction.id === value.identity.transactionId)
  .refine((value) =>
    value.identity.canonicalId === value.transaction.id
      ? value.effectiveTransaction === null
      : value.effectiveTransaction?.id === value.identity.canonicalId,
  );
export type DuplicateSide = z.infer<typeof duplicateSideSchema>;
export function effectiveDuplicateTransaction(side: DuplicateSide): ReviewTransaction {
  return side.effectiveTransaction ?? side.transaction;
}
export const duplicateCandidateSchema = z
  .strictObject({
    id,
    householdId: id,
    accountId: id,
    version,
    state,
    effectiveState: state,
    first: duplicateSideSchema,
    second: duplicateSideSchema,
    matchKind: z.enum(['ATTRIBUTES', 'PROVIDER_ID', 'BANK_REFERENCE']),
    matchedValue: z.string().min(1).max(200).nullable(),
    mergeId: nullableId,
    decidedBy: nullableId,
    decidedAt: instant.nullable(),
    decisionReason: reason.nullable(),
    createdAt: instant,
  })
  .refine((value) => value.first.transaction.id !== value.second.transaction.id)
  .refine(
    (value) =>
      value.first.transaction.accountId === value.accountId &&
      value.second.transaction.accountId === value.accountId,
  )
  .refine((value) => (value.matchKind === 'ATTRIBUTES') === (value.matchedValue === null));
export type DuplicateCandidate = z.infer<typeof duplicateCandidateSchema>;
export const duplicateMergePreviewSchema = z
  .strictObject({
    candidateId: id,
    version,
    canonicalId: id,
    shadowId: id,
    first: duplicateSideSchema,
    second: duplicateSideSchema,
    affectedCandidates: z
      .array(z.strictObject({ id, version, state }))
      .min(1)
      .max(1000)
      .refine((values) => new Set(values.map((value) => value.id)).size === values.length),
    activeCountBefore: z.literal(2),
    activeCountAfter: z.literal(1),
    hiddenCash: z
      .strictObject({
        transactionId: id,
        accountId: id,
        status: z.enum(['PENDING', 'POSTED']),
        centsSigned: z
          .string()
          .regex(/^(0|-?[1-9]\d{0,14})$/)
          .nullable(),
      })
      .nullable(),
    warnings,
    blocked,
  })
  .refine(
    (value) =>
      value.affectedCandidates.some((candidate) => candidate.state === 'DISTINCT') ===
      value.warnings.includes('PREVIOUS_DISTINCT'),
  );
export type DuplicateMergePreview = z.infer<typeof duplicateMergePreviewSchema>;
export const duplicateMergeReversalPreviewSchema = z.strictObject({
  id,
  version,
  canonical: duplicateSideSchema,
  shadow: duplicateSideSchema,
  activeCountBefore: z.literal(1),
  activeCountAfter: z.literal(2),
  dependencies: z
    .array(
      z.strictObject({
        kind: z.enum(['OBLIGATION', 'PAYMENT', 'TRANSFER', 'PERIOD_CLOSURE']),
        id,
        version,
      }),
    )
    .max(1000),
  warnings,
  blocked,
});
export type DuplicateMergeReversalPreview = z.infer<typeof duplicateMergeReversalPreviewSchema>;
export const duplicateMergeRecordSchema = z
  .strictObject({
    id,
    householdId: id,
    candidateId: id,
    canonicalId: id,
    shadowId: id,
    state: z.enum(['ACTIVE', 'REVERSED']),
    version,
    approvedPreview: duplicateMergePreviewSchema,
    createdBy: id,
    createdAt: instant,
    reason,
    reversedBy: nullableId,
    reversedAt: instant.nullable(),
    reversalReason: reason.nullable(),
  })
  .refine(
    (value) =>
      value.approvedPreview.candidateId === value.candidateId &&
      value.approvedPreview.canonicalId === value.canonicalId &&
      value.approvedPreview.shadowId === value.shadowId,
  )
  .refine((value) =>
    value.state === 'ACTIVE'
      ? value.reversedBy === null && value.reversedAt === null && value.reversalReason === null
      : value.reversedBy !== null && value.reversedAt !== null && value.reversalReason !== null,
  );
export type DuplicateMergeRecord = z.infer<typeof duplicateMergeRecordSchema>;
export const duplicateFiltersSchema = z.strictObject({
  page: z.number().int().min(1).max(100000),
  state: state.optional(),
  accountId: id.optional(),
  transactionId: id.optional(),
});
export type DuplicateFilters = z.infer<typeof duplicateFiltersSchema>;
export const duplicateMergeFiltersSchema = z.strictObject({
  page: z.number().int().min(1).max(100000),
  transactionId: id.optional(),
  state: z.enum(['ACTIVE', 'REVERSED']).optional(),
});
export type DuplicateMergeFilters = z.infer<typeof duplicateMergeFiltersSchema>;

export function validateDuplicateMergePreview(
  payloadInput: unknown,
  previewInput: unknown,
): DuplicateMergePreview {
  const payload = duplicateMergePayloadSchema.parse(payloadInput);
  const preview = duplicateMergePreviewSchema.parse(previewInput);
  const physical = [preview.first.transaction, preview.second.transaction];
  const effective = [
    effectiveDuplicateTransaction(preview.first),
    effectiveDuplicateTransaction(preview.second),
  ];
  const pointers = [payload.first, payload.second, payload.effectiveFirst, payload.effectiveSecond];
  if (
    [...physical, ...effective].some(
      (transaction, index) =>
        transaction.id !== pointers[index].id || transaction.version !== pointers[index].version,
    ) ||
    preview.candidateId !== payload.candidateId ||
    preview.canonicalId !== payload.canonicalId ||
    effective[0].id === effective[1].id ||
    preview.shadowId !== effective.find((row) => row.id !== payload.canonicalId)?.id ||
    !preview.affectedCandidates.some(
      (candidate) => candidate.id === preview.candidateId && candidate.version === preview.version,
    )
  )
    throw new RangeError(
      'A identidade ou a base revisada mudou. Recarregue sem perder seus campos.',
    );
  const shadow = effective.find((row) => row.id === preview.shadowId)!;
  const cash = preview.hiddenCash;
  if (
    shadow.accountType === 'CREDIT_CARD'
      ? cash !== null
      : !cash ||
        cash.transactionId !== shadow.id ||
        cash.accountId !== shadow.accountId ||
        cash.status !== shadow.status ||
        cash.centsSigned !==
          (shadow.cents === null
            ? null
            : shadow.direction === 'OUT' && shadow.cents !== '0'
              ? `-${shadow.cents}`
              : shadow.cents)
  )
    throw new RangeError(
      'O efeito nas origens ativas precisa corresponder ao movimento preservado.',
    );
  return preview;
}
export function validateDuplicateMergeReversal(
  identityInput: unknown,
  previewInput: unknown,
): DuplicateMergeReversalPreview {
  const identity = duplicateIdentitySchema.parse(identityInput);
  const preview = duplicateMergeReversalPreviewSchema.parse(previewInput);
  if (
    identity.id !== preview.id ||
    identity.version !== preview.version ||
    preview.canonical.transaction.id !== preview.canonical.identity.canonicalId ||
    preview.shadow.identity.canonicalId !== preview.canonical.transaction.id ||
    preview.shadow.identity.shadowMergeId !== identity.id ||
    preview.shadow.identity.shadowMergeVersion !== identity.version
  )
    throw new RangeError(
      'Revise a associação e as dependências atuais antes de separar as origens.',
    );
  return preview;
}
