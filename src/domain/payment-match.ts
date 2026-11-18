import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomeSchema } from './money/income';

const cents = incomeSchema.shape.cents;
const positiveCents = cents.refine((value) => value !== '0');
const count = z.number().int().nonnegative();
const version = z.number().int().positive();
export const evidenceKindSchema = z.enum(['REFERENCE', 'BENEFICIARY', 'ALIAS']);
const factorKind = z.enum([
  ...evidenceKindSchema.options,
  'ACCOUNT',
  'DATE_NEAR',
  'DATE_WINDOW',
  'AMOUNT',
]);

export type EvidenceKind = z.infer<typeof evidenceKindSchema>;

export const evidenceLabels: Readonly<Record<EvidenceKind, string>> = {
  REFERENCE: 'Referência bancária',
  BENEFICIARY: 'Identificação do beneficiário',
  ALIAS: 'Alias de descrição',
};

const obligation = z.object({
  id: z.uuid(),
  commitmentId: z.uuid(),
  version,
  description: z.string().min(1),
  dueDate: civilDate,
  openCents: positiveCents,
  targetKind: z.enum(['CASH_LOAN', 'THIRD_PARTY_CARD']).optional(),
  expectedAccountId: z.uuid().nullable(),
  reported: z.object({ paidOn: civilDate, cents: positiveCents, version }).nullable(),
  status: z.enum(['OPEN', 'PARTIAL', 'REPORTED']),
});

const page = z.object({ page: z.number().int().positive(), pageSize: z.literal(20), total: count });
export const reconciliationTargetsSchema = page
  .extend({ rows: z.array(obligation).max(20) })
  .refine(({ total, rows }) => rows.length <= total);

const candidateShape = z.object({
  id: z.uuid(),
  version,
  date: civilDate,
  description: z.string().min(1),
  accountId: z.uuid(),
  accountName: z.string().min(1),
  accountType: z.literal('CASH').optional(),
  requiresCashConfirmation: z.literal(true).optional(),
  debtOnly: z.literal(true).optional(),
  cents: positiveCents,
  availableCents: positiveCents,
  lockedContributions: z.tuple([cents, cents]).nullable().optional(),
  score: count.max(100),
  factors: z.array(z.object({ kind: factorKind, points: z.number().int().positive().max(40) })),
  dateDistance: count,
  amountDistance: cents,
  tied: z.boolean(),
  evidenceKinds: z.array(evidenceKindSchema).max(3),
  blockedReason: z.literal('NOT_POSTED').nullable(),
});
const candidate = candidateShape.refine(
  ({
    availableCents,
    cents: amount,
    lockedContributions,
    score,
    factors,
    evidenceKinds,
    tied,
    blockedReason,
    accountType,
    requiresCashConfirmation,
  }) =>
    BigInt(availableCents) <= BigInt(amount) &&
    score === factors.reduce((total, factor) => total + factor.points, 0) &&
    (blockedReason === null || (score === 0 && evidenceKinds.length === 0 && !tied)) &&
    (!requiresCashConfirmation || (accountType === 'CASH' && blockedReason === null)) &&
    (!lockedContributions ||
      (blockedReason === null &&
        BigInt(lockedContributions[0]) + BigInt(lockedContributions[1]) === BigInt(amount))),
  { when: ({ value }) => candidateShape.safeParse(value).success },
);

export const candidatesSchema = page
  .extend({
    obligation,
    mode: z.enum(['INITIAL', 'EXPANDED']),
    pageSize: z.union([z.literal(5), z.literal(20)]),
    rows: z.array(candidate).max(20),
  })
  .refine(
    ({ mode, page, pageSize, total, rows, obligation }) =>
      rows.length <= Math.min(total, pageSize) &&
      rows.every(
        (row) =>
          (row.accountType !== 'CASH' && !row.debtOnly) || obligation.targetKind !== undefined,
      ) &&
      (mode === 'EXPANDED'
        ? pageSize === 20
        : page === 1 &&
          pageSize === 5 &&
          total <= 5 &&
          rows.every((row) => row.blockedReason === null && row.score >= 30)),
  );

export const evidencePayloadSchema = z.strictObject({
  obligationId: z.uuid(),
  obligationVersion: version,
  transactionId: z.uuid(),
  transactionVersion: version,
  kind: evidenceKindSchema,
});
export const evidencePreviewSchema = z.strictObject({
  payload: evidencePayloadSchema,
  commitmentId: z.uuid(),
  evidenceVersion: count,
  proofLabel: z.string().min(1).max(200),
  proofStamp: z.string().regex(/^[0-9a-f]{64}$/),
});

export type ReconciliationTargets = z.infer<typeof reconciliationTargetsSchema>;
export type Candidates = z.infer<typeof candidatesSchema>;
export type EvidencePayload = z.infer<typeof evidencePayloadSchema>;
export type EvidencePreview = z.infer<typeof evidencePreviewSchema>;
