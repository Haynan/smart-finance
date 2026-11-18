import { z } from 'zod';
import { civilDate } from './dates/civil';
import { purchaseFields } from './purchase-fields';

const id = z.uuid(),
  nullableId = id.nullable();
const version = z.number().int().positive();
const count = z.number().int().nonnegative();
const money = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const magnitude = z.string().regex(/^(0|[1-9]\d{0,14})$/);
// More than the 15 entry digits + 19 count digits that a PostgreSQL SUM can require.
const aggregate = z
  .string()
  .max(40)
  .regex(/^(0|-?[1-9]\d*)$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const identifier = z.string().min(1).max(200);
const instant = z.iso.datetime({ offset: true });
const responsibility = z.enum(['PERSONAL_A', 'PERSONAL_B', 'SHARED', 'MIXED', 'UNASSIGNED']);
const chargeSchema = z.object({
  id: identifier,
  type: z.string().max(120).nullable(),
  cents: money,
  currency,
});
const paymentSchema = z.object({
  id: identifier,
  type: z.string().max(120).nullable(),
  date: civilDate.nullable(),
  cents: money,
  currency,
  mode: z.string().max(120).nullable(),
});
const sourceSnapshotSchema = z
  .strictObject({
    externalId: identifier,
    closingDate: civilDate.nullable(),
    dueDate: civilDate.nullable(),
    totalCents: money.nullable(),
    originalTotalCents: money.nullable(),
    currency,
    minimumPaymentCents: money.nullable(),
    allowsInstallments: z.boolean().nullable(),
    financeCharges: z.array(chargeSchema).nullable(),
    payments: z.array(paymentSchema).nullable(),
  })
  .refine((s) =>
    s.currency === 'BRL' ? s.totalCents === s.originalTotalCents : s.totalCents === null,
  );
const cardMetadataSchema = z.strictObject({
  billId: identifier.nullable().optional(),
  installmentNumber: version.nullable().optional(),
  totalInstallments: version.nullable().optional(),
  totalAmount: z
    .string()
    .regex(/^-?\d{1,13}(?:\.\d{1,2})?$/)
    .nullable()
    .optional(),
  purchaseDate: z.union([civilDate, instant]).nullable().optional(),
  billPostDate: civilDate.nullable().optional(),
});
const provenanceSchema = z
  .array(
    z
      .strictObject({
        refId: id,
        originTransactionId: id,
        accountRefId: id,
        billId: identifier.nullable(),
        cardMetadata: cardMetadataSchema.nullable(),
      })
      .refine((p) => p.billId === (p.cardMetadata?.billId ?? null)),
  )
  .refine((rows) => new Set(rows.map((row) => row.refId)).size === rows.length);
export const transactionBasisSchema = z.strictObject({
  transactionId: id,
  canonicalId: id,
  accountId: id,
  version,
  date: civilDate,
  description: z.string().min(1).max(1000),
  cents: magnitude.nullable(),
  originalCents: money.nullable(),
  originalCurrency: currency,
  direction: z.enum(['IN', 'OUT']),
  economicType: z.enum([
    'UNCLASSIFIED',
    'INCOME',
    'EXPENSE',
    'OWN_TRANSFER',
    'CARD_PAYMENT',
    'COUPLE_SETTLEMENT',
    'LOAN_RECEIPT',
    'LOAN_REPAYMENT',
    'REFUND',
    'FEE',
  ]),
  categoryId: nullableId,
  operatorId: nullableId,
  reviewState: z.enum(['UNREVIEWED', 'CONFIRMED']),
  responsibility,
  needsReview: z.boolean(),
  importUndoneAt: instant.nullable(),
  obligations: z
    .array(z.strictObject({ id, version, cents: money }))
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
  provenance: provenanceSchema,
});
const basisSchema = z.union([
  transactionBasisSchema,
  z.strictObject({ importedBillId: id, charge: chargeSchema }),
  z.strictObject({ cents: money, currency: z.literal('BRL') }),
]);
function basisCents(b: z.infer<typeof basisSchema>) {
  return 'charge' in b ? (b.charge.currency === 'BRL' ? b.charge.cents : null) : b.cents;
}
function pendingBasis(
  approved: z.infer<typeof basisSchema>,
  current: z.infer<typeof basisSchema> | null,
) {
  // Both bases are already parsed by the same schema, including deterministic key order.
  return (
    JSON.stringify(approved) !== JSON.stringify(current) ||
    (current !== null && 'needsReview' in current && current.needsReview)
  );
}
const summaryFields = {
  totalCents: money.nullable(),
  knownItemsCents: aggregate,
  unexplainedCents: aggregate.nullable(),
  itemCount: count,
  unknownItemCount: count,
  pendingReviewCount: count,
  coverageState: z.enum(['UNKNOWN', 'INCOMPLETE', 'COMPLETE']),
};
const summaryObject = z.strictObject(summaryFields);
function validSummary(s: z.infer<typeof summaryObject>) {
  // Zod refinements may run after a length/format issue; guard before expensive conversion.
  if (
    !aggregate.safeParse(s.knownItemsCents).success ||
    (s.totalCents !== null && !money.safeParse(s.totalCents).success)
  )
    return false;
  const difference =
    s.totalCents === null ? null : (BigInt(s.totalCents) - BigInt(s.knownItemsCents)).toString();
  const coverage =
    s.totalCents === null
      ? 'UNKNOWN'
      : difference !== '0' || s.unknownItemCount > 0 || s.pendingReviewCount > 0
        ? 'INCOMPLETE'
        : 'COMPLETE';
  return (
    s.unexplainedCents === difference &&
    s.coverageState === coverage &&
    s.unknownItemCount <= s.itemCount &&
    s.pendingReviewCount <= s.itemCount + 1 &&
    (s.itemCount !== 0 || s.knownItemsCents === '0')
  );
}
export const cardBillSummarySchema = summaryObject.refine(validSummary);
export type CardBillSummary = z.infer<typeof cardBillSummarySchema>;

const addItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('TRANSACTION'),
    transactionId: id,
    transactionVersion: version,
  }),
  z
    .strictObject({
      kind: z.literal('ADJUSTMENT'),
      description: z.string().trim().min(1).max(200),
      cents: money.nullable(),
      importedChargeId: identifier.nullable(),
    })
    .refine((a) => a.importedChargeId !== null || (a.cents !== null && a.cents !== '0')),
]);
export const cardBillPayloadSchema = z
  .strictObject({
    id: nullableId,
    accountId: id,
    importedBillId: nullableId,
    closingDate: civilDate.nullable(),
    dueDate: civilDate.nullable(),
    totalCents: money.nullable(),
    addItems: z.array(addItemSchema).max(50),
    removeItemIds: z.array(id).max(50),
  })
  .refine((p) => {
    const transactions = p.addItems
      .filter((i) => i.kind === 'TRANSACTION')
      .map((i) => i.transactionId);
    const charges = p.addItems.flatMap((i) =>
      i.kind === 'ADJUSTMENT' && i.importedChargeId !== null ? [i.importedChargeId] : [],
    );
    return (
      new Set(transactions).size === transactions.length &&
      new Set(charges).size === charges.length &&
      new Set(p.removeItemIds).size === p.removeItemIds.length &&
      (charges.length === 0 || p.importedBillId !== null) &&
      (p.id !== null || p.removeItemIds.length === 0)
    );
  });
export type CardBillPayload = z.infer<typeof cardBillPayloadSchema>;

const additionSchema = z
  .strictObject({
    kind: z.enum(['TRANSACTION', 'ADJUSTMENT']),
    transactionId: nullableId,
    description: z.string().min(1).max(1000),
    cents: money.nullable(),
    originalCents: money.nullable(),
    originalCurrency: currency,
    importedChargeId: identifier.nullable(),
    approvedBasis: basisSchema,
    needsReview: z.boolean(),
  })
  .refine((i) => {
    const b = i.approvedBasis;
    if (i.kind === 'TRANSACTION')
      return (
        'transactionId' in b &&
        i.transactionId === b.transactionId &&
        b.canonicalId === b.transactionId &&
        i.description === b.description &&
        i.importedChargeId === null &&
        i.cents === b.cents &&
        i.originalCents === b.originalCents &&
        i.originalCurrency === b.originalCurrency &&
        i.needsReview === b.needsReview
      );
    if (i.transactionId !== null || i.needsReview) return false;
    if ('charge' in b)
      return (
        i.importedChargeId === b.charge.id &&
        i.originalCents === b.charge.cents &&
        i.originalCurrency === b.charge.currency &&
        i.cents === (b.charge.currency === 'BRL' ? b.charge.cents : null)
      );
    return (
      'currency' in b &&
      i.importedChargeId === null &&
      i.cents === b.cents &&
      i.originalCents === b.cents &&
      i.originalCurrency === 'BRL' &&
      b.cents !== '0'
    );
  });
const removalSchema = z
  .strictObject({
    id,
    kind: z.enum(['TRANSACTION', 'ADJUSTMENT']),
    transactionId: nullableId,
    cents: money.nullable(),
    approvedBasis: basisSchema,
    currentBasis: basisSchema.nullable(),
    needsReview: z.boolean(),
  })
  .refine(
    (i) =>
      i.cents === basisCents(i.approvedBasis) &&
      (i.kind === 'TRANSACTION'
        ? 'transactionId' in i.approvedBasis && i.transactionId === i.approvedBasis.transactionId
        : i.transactionId === null && !('transactionId' in i.approvedBasis)) &&
      i.needsReview === pendingBasis(i.approvedBasis, i.currentBasis),
  );
export const cardBillPreviewSchema = z
  .strictObject({
    id: nullableId,
    accountId: id,
    accountVersion: version,
    importedBillId: nullableId,
    closingDate: civilDate.nullable(),
    dueDate: civilDate.nullable(),
    totalCents: money.nullable(),
    sourceSnapshot: sourceSnapshotSchema.nullable(),
    additions: z.array(additionSchema).max(50),
    removals: z.array(removalSchema).max(50),
    summaryBefore: cardBillSummarySchema,
    summaryAfter: cardBillSummarySchema,
    warnings: z
      .array(z.enum(['MANUAL_METADATA', 'SOURCE_CHANGED', 'INCOMPLETE_COVERAGE']))
      .refine((v) => new Set(v).size === v.length),
  })
  .refine((p) => (p.importedBillId === null) === (p.sourceSnapshot === null));
export type CardBillPreview = z.infer<typeof cardBillPreviewSchema>;

export function validateCardBillPreview(input: unknown, result: unknown): CardBillPreview {
  const p = cardBillPayloadSchema.parse(input),
    v = cardBillPreviewSchema.parse(result);
  const fields = [
    'id',
    'accountId',
    'importedBillId',
    'closingDate',
    'dueDate',
    'totalCents',
  ] as const;
  if (
    fields.some((key) => p[key] !== v[key]) ||
    p.addItems.length !== v.additions.length ||
    p.removeItemIds.length !== v.removals.length ||
    new Set(v.removals.map((r) => r.id)).size !== v.removals.length ||
    v.removals.some((r) => !p.removeItemIds.includes(r.id))
  )
    throw new Error('Prévia de outro agrupamento.');
  p.addItems.forEach((a, index) => {
    const b = v.additions[index];
    if (a.kind !== b.kind) throw new Error('Item diferente.');
    if (a.kind === 'TRANSACTION') {
      if (
        a.transactionId !== b.transactionId ||
        !('transactionId' in b.approvedBasis) ||
        a.transactionVersion !== b.approvedBasis.version ||
        b.approvedBasis.accountId !== p.accountId ||
        b.approvedBasis.direction !== 'OUT' ||
        !['UNCLASSIFIED', 'EXPENSE', 'FEE'].includes(b.approvedBasis.economicType) ||
        b.approvedBasis.importUndoneAt !== null
      )
        throw new Error('Origem diferente.');
    } else if (
      a.description !== b.description ||
      a.cents !== b.cents ||
      a.importedChargeId !== b.importedChargeId ||
      ('importedBillId' in b.approvedBasis && b.approvedBasis.importedBillId !== p.importedBillId)
    )
      throw new Error('Ajuste diferente.');
    if ('charge' in b.approvedBasis) {
      const charge = b.approvedBasis.charge;
      const matches = v.sourceSnapshot?.financeCharges?.filter((c) => c.id === charge.id) ?? [];
      if (matches.length !== 1 || JSON.stringify(matches[0]) !== JSON.stringify(charge))
        throw new Error('Encargo diferente da fonte.');
    }
  });
  const before = v.summaryBefore,
    after = v.summaryAfter;
  const sum = (items: { cents: string | null }[]) =>
    items.reduce((n, i) => n + (i.cents === null ? 0n : BigInt(i.cents)), 0n);
  const unknown = (items: { cents: string | null }[]) =>
    items.filter((i) => i.cents === null).length;
  const pending = (items: { needsReview: boolean }[]) => items.filter((i) => i.needsReview).length;
  if (
    after.totalCents !== p.totalCents ||
    after.pendingReviewCount > after.itemCount ||
    before.pendingReviewCount > before.itemCount + Number(v.warnings.includes('SOURCE_CHANGED')) ||
    BigInt(after.knownItemsCents) !==
      BigInt(before.knownItemsCents) + sum(v.additions) - sum(v.removals) ||
    after.itemCount !== before.itemCount + v.additions.length - v.removals.length ||
    after.unknownItemCount !==
      before.unknownItemCount + unknown(v.additions) - unknown(v.removals) ||
    after.pendingReviewCount !==
      before.pendingReviewCount +
        pending(v.additions) -
        pending(v.removals) -
        Number(v.warnings.includes('SOURCE_CHANGED')) ||
    v.warnings.includes('INCOMPLETE_COVERAGE') !== (after.coverageState !== 'COMPLETE') ||
    v.warnings.includes('MANUAL_METADATA') !==
      (v.sourceSnapshot !== null &&
        (p.closingDate !== v.sourceSnapshot.closingDate ||
          p.dueDate !== v.sourceSnapshot.dueDate ||
          p.totalCents !== v.sourceSnapshot.totalCents)) ||
    (p.id === null &&
      (before.itemCount !== 0 || before.totalCents !== null || before.pendingReviewCount !== 0)) ||
    (v.warnings.includes('SOURCE_CHANGED') && (p.id === null || p.importedBillId === null))
  )
    throw new Error('Resumo incompatível com o delta.');
  return v;
}
export const cardBillSaveSchema = z
  .strictObject({
    version: count,
    key: id,
    reason: purchaseFields.shape.reason,
    payload: cardBillPayloadSchema,
    preview: cardBillPreviewSchema,
  })
  .superRefine((value, ctx) => {
    try {
      validateCardBillPreview(value.payload, value.preview);
      if ((value.payload.id === null) !== (value.version === 0)) throw new Error();
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['preview'],
        message: 'Revise a fatura e a prévia antes de confirmar.',
      });
    }
  });

export const cardBillSchema = z
  .strictObject({
    id,
    householdId: id,
    accountId: id,
    accountName: z.string().min(1).max(100),
    ownership: z.enum(['INDIVIDUAL', 'JOINT']),
    ownerId: nullableId,
    importedBillId: nullableId,
    closingDate: civilDate.nullable(),
    dueDate: civilDate.nullable(),
    originalTotalCents: money.nullable(),
    originalCurrency: currency.nullable(),
    sourceSnapshot: sourceSnapshotSchema.nullable(),
    sourceChanged: z.boolean(),
    version,
    confirmedBy: id,
    createdAt: instant,
    updatedAt: instant,
    ...summaryFields,
  })
  .refine(validSummary)
  .refine(
    (b) =>
      (b.ownership === 'JOINT') === (b.ownerId === null) &&
      (b.importedBillId === null) === (b.sourceSnapshot === null) &&
      (b.importedBillId !== null || !b.sourceChanged) &&
      b.pendingReviewCount <= b.itemCount + Number(b.sourceChanged) &&
      b.originalTotalCents === (b.sourceSnapshot?.originalTotalCents ?? null) &&
      b.originalCurrency === (b.sourceSnapshot?.currency ?? null),
  );
export type CardBill = z.infer<typeof cardBillSchema>;
export const cardBillItemSchema = z
  .strictObject({
    id,
    householdId: id,
    billId: id,
    kind: z.enum(['TRANSACTION', 'ADJUSTMENT']),
    transactionId: nullableId,
    canonicalId: nullableId,
    description: z.string().min(1).max(1000),
    cents: money.nullable(),
    originalCents: money.nullable(),
    originalCurrency: currency.nullable(),
    importedChargeId: identifier.nullable(),
    approvedBasis: basisSchema,
    currentBasis: basisSchema.nullable(),
    needsReview: z.boolean(),
    responsibility,
    obligationId: nullableId,
    obligationVersion: version.nullable(),
    createdAt: instant,
    removedAt: instant.nullable(),
  })
  .refine(
    (i) =>
      (i.kind === 'TRANSACTION') === (i.transactionId !== null) &&
      (i.transactionId === null) === (i.canonicalId === null) &&
      (i.obligationId === null) === (i.obligationVersion === null) &&
      additionSchema.safeParse({
        kind: i.kind,
        transactionId: i.transactionId,
        description: i.description,
        cents: i.cents,
        originalCents: i.originalCents,
        originalCurrency: i.originalCurrency,
        importedChargeId: i.importedChargeId,
        approvedBasis: i.approvedBasis,
        needsReview: 'needsReview' in i.approvedBasis ? i.approvedBasis.needsReview : false,
      }).success &&
      (i.needsReview === pendingBasis(i.approvedBasis, i.currentBasis) ||
        (i.kind === 'ADJUSTMENT' && i.needsReview)),
  );
export type CardBillItem = z.infer<typeof cardBillItemSchema>;
export const cardBillSourceSchema = z
  .strictObject({
    importedBillId: id,
    householdId: id,
    accountId: id,
    accountRefId: id,
    externalId: identifier,
    closingDate: civilDate.nullable(),
    dueDate: civilDate.nullable(),
    totalCents: money.nullable(),
    originalTotalCents: money.nullable(),
    originalCurrency: currency,
    financeCharges: z.array(chargeSchema).nullable(),
    reportedPayments: z.array(paymentSchema).nullable(),
    sourceSnapshot: sourceSnapshotSchema,
    existingBillId: nullableId,
  })
  .refine(
    (s) =>
      s.externalId === s.sourceSnapshot.externalId &&
      s.totalCents === s.sourceSnapshot.totalCents &&
      s.originalTotalCents === s.sourceSnapshot.originalTotalCents &&
      s.originalCurrency === s.sourceSnapshot.currency &&
      s.dueDate === s.sourceSnapshot.dueDate &&
      s.closingDate === s.sourceSnapshot.closingDate,
  );
export type CardBillSource = z.infer<typeof cardBillSourceSchema>;
export const cardBillCandidateSchema = z.strictObject({
  transactionId: id,
  householdId: id,
  accountId: id,
  version,
  date: civilDate,
  description: z.string().min(1).max(1000),
  cents: magnitude.nullable(),
  originalCents: money.nullable(),
  originalCurrency: currency,
  responsibility,
  needsReview: z.boolean(),
  provenance: provenanceSchema,
  activeBillId: nullableId,
});
export type CardBillCandidate = z.infer<typeof cardBillCandidateSchema>;
export function isStrongBillMatch(source: CardBillSource, candidate: CardBillCandidate) {
  const ids = new Set(
    candidate.provenance
      .filter((p) => p.accountRefId === source.accountRefId && p.billId !== null)
      .map((p) => p.billId),
  );
  return source.accountId === candidate.accountId && ids.size === 1 && ids.has(source.externalId);
}
export const cardBillPageSize = 50;
export const cardBillFiltersSchema = z.strictObject({
  accountId: id,
  page: z.number().int().min(1).max(100000),
});
export type CardBillFilters = z.infer<typeof cardBillFiltersSchema>;
