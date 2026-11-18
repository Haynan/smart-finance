import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod, incomeSchema } from './money/income';
import { policySchema } from './money/responsibility';

export const recurrenceCents = incomeSchema.shape.cents.refine((value) => value !== '0');
const responsibility = policySchema.refine(
  (value) =>
    value.mode !== 'CUSTOM_PERCENT' || BigInt(value.points[0]) + BigInt(value.points[1]) === 10000n,
  {
    message: 'Os percentuais devem somar 100,00%.',
    when: ({ value }) => policySchema.safeParse(value).success,
  },
);
const amountTerms = z.object({
  regularCents: recurrenceCents.nullable(),
  responsibility,
});

export const recurrenceSchema = z
  .strictObject({
    description: z.string().trim().min(3).max(200),
    kind: z.enum(['FIXED', 'ADJUSTABLE', 'VARIABLE']),
    categoryId: z.uuid(),
    beneficiary: z.string().trim().min(1).max(200).nullable(),
    accountId: z.uuid().nullable(),
    operationalPayerId: z.uuid(),
    expenseOwnerId: z.uuid().nullish(),
    firstPeriod: incomePeriod,
    firstDueDate: civilDate,
    intervalMonths: z.number().int().min(1).max(12),
    occurrenceCount: z.number().int().min(1).max(1200).nullable(),
    endPeriod: incomePeriod.nullish(),
    ...amountTerms.shape,
    estimatedCents: recurrenceCents.nullable(),
    adjustmentIndex: z.string().trim().min(1).max(120).nullable(),
    adjustmentIntervalMonths: z.number().int().min(1).max(120).nullish(),
    adjustmentEvidence: z.string().trim().min(1).max(500).nullish(),
    reviewMonth: z.number().int().min(1).max(12).nullable(),
    reviewDate: civilDate.nullish(),
    reminderDays: z.number().int().min(0).max(30).nullable(),
  })
  .superRefine((value, ctx) => {
    if ((value.kind === 'VARIABLE') !== (value.regularCents === null))
      ctx.addIssue({
        code: 'custom',
        path: ['regularCents'],
        message: 'Informe o valor regular para contas fixas ou reajustáveis.',
      });
    if (value.kind !== 'VARIABLE' && value.estimatedCents !== null)
      ctx.addIssue({
        code: 'custom',
        path: ['estimatedCents'],
        message: 'A estimativa é exclusiva de contas variáveis.',
      });
    if (
      value.kind !== 'ADJUSTABLE' &&
      (value.adjustmentIndex !== null ||
        value.adjustmentIntervalMonths != null ||
        value.adjustmentEvidence != null ||
        value.reviewDate != null)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['adjustmentIndex'],
        message: 'Use os dados de reajuste apenas em contas reajustáveis.',
      });
    if (value.endPeriod && (value.endPeriod < value.firstPeriod || value.occurrenceCount !== null))
      ctx.addIssue({
        code: 'custom',
        path: ['endPeriod'],
        message: 'Informe o último mês após o início ou indique uma quantidade de ocorrências.',
      });
  })
  .refine(
    ({ regularCents, responsibility }) =>
      responsibility.mode !== 'CUSTOM_AMOUNT' ||
      (regularCents !== null &&
        BigInt(responsibility.amounts[0]) + BigInt(responsibility.amounts[1]) ===
          BigInt(regularCents)),
    {
      path: ['responsibility'],
      message: 'Os valores definidos devem somar o valor regular em centavos.',
      when: ({ value }) => amountTerms.safeParse(value).success,
    },
  );

export type RecurrenceInput = z.infer<typeof recurrenceSchema>;

const revisionTarget = { id: z.uuid(), period: incomePeriod };
const sharesSchema = z.tuple([incomeSchema.shape.cents, incomeSchema.shape.cents]);
function sumShares(shares: [string, string]) {
  return BigInt(shares[0]) + BigInt(shares[1]);
}
export const recurrenceRevisionInput = z.discriminatedUnion('kind', [
  z
    .strictObject({
      ...revisionTarget,
      kind: z.literal('AMOUNT'),
      cents: recurrenceCents,
      customAmounts: sharesSchema.nullable(),
    })
    .refine(
      ({ cents, customAmounts }) => !customAmounts || sumShares(customAmounts) === BigInt(cents),
      {
        path: ['customAmounts'],
        message: 'O rateio deve somar o novo valor regular.',
        when: ({ value }) =>
          z
            .object({ cents: recurrenceCents, customAmounts: sharesSchema.nullable() })
            .safeParse(value).success,
      },
    ),
  z.strictObject({ ...revisionTarget, kind: z.literal('DUE_DATE'), dueDate: civilDate }),
  z.strictObject({ ...revisionTarget, kind: z.literal('REFRESH_SHARES') }),
]);
export type RecurrenceRevisionInput = z.infer<typeof recurrenceRevisionInput>;
export const responsibilityStatus = z.enum([
  'AWAITING_CHARGE',
  'UNAVAILABLE',
  'PROJECTED',
  'APPROVED',
]);

const occurrenceState = z
  .strictObject({
    dueDate: civilDate,
    cents: recurrenceCents.nullable(),
    shares: sharesSchema.nullable(),
    basisFingerprint: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullish(),
    responsibilityStatus,
  })
  .refine(
    ({ cents, shares, responsibilityStatus: status }) => {
      if (status === 'APPROVED' || status === 'PROJECTED')
        return cents !== null && shares !== null && sumShares(shares) === BigInt(cents);
      return shares === null;
    },
    {
      when: ({ value }) =>
        z
          .object({
            cents: recurrenceCents.nullable(),
            shares: sharesSchema.nullable(),
            basisFingerprint: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .nullish(),
            responsibilityStatus,
          })
          .safeParse(value).success,
    },
  );

const rowVersion = z.number().int().min(1).max(2147483646);
const revisionOccurrence = z
  .strictObject({
    id: z.uuid(),
    sequence: z.number().int().positive(),
    period: incomePeriod,
    originalCents: recurrenceCents.nullable(),
    originalDueDate: civilDate,
    current: occurrenceState,
    next: occurrenceState.nullable(),
    obligationVersion: rowVersion.nullable(),
    occurrenceVersion: rowVersion,
    blockedBy: z.enum(['PERIOD_CLOSED', 'PAST', 'LINKED', 'INCOME_REQUIRED']).nullable(),
  })
  .refine(({ blockedBy, next }) => (blockedBy === null) === (next !== null));

export const recurrenceRevisionPreview = z
  .strictObject({
    payload: recurrenceRevisionInput,
    version: rowVersion,
    currentRegularCents: recurrenceCents.nullable(),
    until: incomePeriod.nullable(),
    occurrences: z.array(revisionOccurrence).max(12),
  })
  .refine(
    ({ payload, until, occurrences }) =>
      occurrences.every(
        (row, index) =>
          row.period >= payload.period &&
          (until === null || row.period < until) &&
          (index === 0 ||
            (row.sequence > occurrences[index - 1].sequence &&
              row.period > occurrences[index - 1].period)),
      ) &&
      (payload.kind === 'AMOUNT' ||
        (occurrences.length === 1 && occurrences[0].period === payload.period)),
  );
export type RecurrenceRevisionPreview = z.infer<typeof recurrenceRevisionPreview>;

export function matchesRecurrenceRevision(
  payload: RecurrenceRevisionInput,
  preview: RecurrenceRevisionPreview,
) {
  return JSON.stringify(payload) === JSON.stringify(preview.payload);
}
