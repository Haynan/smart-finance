import { z } from 'zod';
import { economicTypeSchema } from './manual-entry';
import { incomeSchema } from './money/income';
import { policySchema } from './money/responsibility';
import {
  reviewPayloadSchema,
  reviewPreviewSchema,
  reviewApprovalSchema,
  validateReviewPreview,
} from './transaction-review';

const nullableId = z.uuid().nullable();
const version = z.number().int().positive();
const mode = z.enum(['SUGGESTION', 'AUTO']);
const cents = incomeSchema.shape.cents;
const priority = z.number().int().min(0).max(1000000);
const name = z
  .string()
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
  .trim()
  .min(1)
  .max(100);

export function normalizeRuleDescription(input: string): string {
  return input.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

const criteriaSchema = z.strictObject({
  description: z
    .string()
    .regex(/^[^\p{Cc}\p{Cf}]+$/u)
    .trim()
    .min(1)
    .max(200)
    .transform(normalizeRuleDescription)
    .nullable(),
  accountId: nullableId,
  counterpartyTransactionId: nullableId,
  minCents: cents.nullable(),
  maxCents: cents.nullable(),
});
const ruleBaseSchema = z.strictObject({
  name,
  priority,
  mode,
  criteria: criteriaSchema,
  classification: z.strictObject({
    economicType: economicTypeSchema.exclude(['UNCLASSIFIED']),
    categoryId: nullableId,
    operatorId: nullableId,
    policy: policySchema.nullable(),
  }),
  dateBasisConfirmed: z.boolean(),
});
function validateRule(value: z.output<typeof ruleBaseSchema>, ctx: z.RefinementCtx) {
  if (Object.values(value.criteria).every((criterion) => criterion === null))
    ctx.addIssue({ code: 'custom', path: ['criteria'], message: 'Informe ao menos um critério.' });
  const { minCents, maxCents } = value.criteria;
  if (
    minCents !== null &&
    maxCents !== null &&
    cents.safeParse(minCents).success &&
    cents.safeParse(maxCents).success &&
    BigInt(minCents) > BigInt(maxCents)
  )
    ctx.addIssue({
      code: 'custom',
      path: ['criteria', 'maxCents'],
      message: 'O máximo deve ser igual ou maior que o mínimo.',
    });
  const consumption = ['EXPENSE', 'FEE'].includes(value.classification.economicType);
  const policy = value.classification.policy;
  if (
    policy?.mode === 'CUSTOM_PERCENT' &&
    policy.points.every((point) => /^(0|[1-9]\d{0,3}|10000)$/.test(point)) &&
    BigInt(policy.points[0]) + BigInt(policy.points[1]) !== 10000n
  )
    ctx.addIssue({
      code: 'custom',
      path: ['classification', 'policy'],
      message: 'Os percentuais devem somar 100,00%.',
    });
  if (
    policy?.mode === 'CUSTOM_AMOUNT' &&
    policy.amounts.every((amount) => cents.safeParse(amount).success)
  ) {
    const total = BigInt(policy.amounts[0]) + BigInt(policy.amounts[1]);
    if (total === 0n || total > 999999999999999n)
      ctx.addIssue({
        code: 'custom',
        path: ['classification', 'policy'],
        message:
          'Informe valores fixos positivos dentro do limite monetário; a soma deve fechar cada movimento ao aplicar.',
      });
  }
  if (consumption !== (value.classification.policy !== null))
    ctx.addIssue({
      code: 'custom',
      path: ['classification', 'policy'],
      message:
        'Consumo exige uma regra de responsabilidade; demais tipos não recebem rateio de consumo.',
    });
  if (consumption && value.mode === 'AUTO' && !value.dateBasisConfirmed)
    ctx.addIssue({
      code: 'custom',
      path: ['dateBasisConfirmed'],
      message:
        'Confirme competência e vencimento derivados da data do movimento antes de automatizar.',
    });
}
export const rulePayloadSchema = ruleBaseSchema
  .extend({ mode: mode.default('SUGGESTION'), dateBasisConfirmed: z.boolean().default(false) })
  .superRefine(validateRule);
export type RulePayload = z.infer<typeof rulePayloadSchema>;
export const ruleRecordSchema = ruleBaseSchema
  .extend({
    id: z.uuid(),
    householdId: z.uuid(),
    active: z.boolean(),
    version,
    createdBy: z.uuid(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .superRefine(validateRule);
export type RuleRecord = z.infer<typeof ruleRecordSchema>;
export const ruleApplicationSchema = z.object({
  id: z.uuid(),
  householdId: z.uuid(),
  transactionId: z.uuid(),
  ruleId: nullableId,
  ruleVersion: version.nullable(),
  state: z.enum(['SUGGESTED', 'APPLIED', 'UNDONE']),
  reasonCode: z.enum([
    'SUGGESTION',
    'TIE',
    'INCOME_REQUIRED',
    'INVALID_ACTION',
    'ORIGIN_REVIEW',
    'APPLIED',
  ]),
  ruleSnapshot: rulePayloadSchema.nullable(),
  candidates: z.array(z.object({ id: z.uuid(), name, priority, mode })),
  generatedObligationId: nullableId,
  version,
  createdAt: z.iso.datetime({ offset: true }),
  undoneAt: z.iso.datetime({ offset: true }).nullable(),
});
export type RuleApplication = z.infer<typeof ruleApplicationSchema>;
export const ruleSelectionSchema = z
  .array(z.strictObject({ id: z.uuid(), version }))
  .min(1)
  .max(50)
  .refine((records) => new Set(records.map((record) => record.id)).size === records.length);
export const ruleApplicationInputSchema = z.strictObject({
  ruleId: z.uuid(),
  records: ruleSelectionSchema,
});
export const ruleApplicationPreviewSchema = z.object({
  rule: z.object({ id: z.uuid(), version, name }),
  payload: reviewPayloadSchema,
  classification: reviewPreviewSchema,
});
export type RuleApplicationPreview = z.infer<typeof ruleApplicationPreviewSchema>;
export function validateRuleApplicationPreview(
  input: unknown,
  value: unknown,
): RuleApplicationPreview {
  const selection = ruleApplicationInputSchema.parse(input);
  const preview = ruleApplicationPreviewSchema.parse(value);
  if (
    selection.ruleId !== preview.rule.id ||
    selection.records.length !== preview.payload.records.length ||
    selection.records.some(
      (record, index) =>
        record.id !== preview.payload.records[index].id ||
        record.version !== preview.payload.records[index].version,
    )
  )
    throw new RangeError('A prévia da regra não corresponde aos lançamentos selecionados.');
  validateReviewPreview(preview.payload, preview.classification);
  return preview;
}

const metadataSchema = z.object({
  economicType: economicTypeSchema,
  categoryId: nullableId,
  operatorId: nullableId,
  reviewState: z.enum(['UNREVIEWED', 'CONFIRMED']),
  reviewedBy: nullableId,
  reviewedAt: z.iso.datetime({ offset: true }).nullable(),
});
export const ruleUndoPreviewSchema = z.object({
  id: z.uuid(),
  version,
  transactionId: z.uuid(),
  transactionVersion: version,
  description: z.string().min(1).max(1000),
  cents,
  before: metadataSchema,
  after: metadataSchema,
  generatedObligationId: nullableId,
  purchase: reviewApprovalSchema.nullable(),
});
export type RuleUndoPreview = z.infer<typeof ruleUndoPreviewSchema>;
