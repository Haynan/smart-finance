import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod, incomeSchema } from './money/income';

const cents = incomeSchema.shape.cents;
const positive = cents.refine((value) => value !== '0');
const count = z.number().int().nonnegative();
const signedTotal = z.string().regex(/^(0|-?[1-9]\d*)$/);
const total = z.string().regex(/^(0|[1-9]\d*)$/);

export const monthlyPlanEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('LIMIT'), period: incomePeriod, categoryId: z.uuid(), cents }),
  z
    .strictObject({
      kind: z.literal('INCOME'),
      id: z.uuid().nullable(),
      period: incomePeriod,
      description: z.string().trim().min(3).max(200),
      expectedOn: civilDate,
      cents: positive,
    })
    .refine(({ period, expectedOn }) => expectedOn.slice(0, 7) === period.slice(0, 7), {
      path: ['expectedOn'],
      message: 'Escolha uma data dentro do mês do planejamento.',
    }),
]);
export type MonthlyPlanEntry = z.infer<typeof monthlyPlanEntrySchema>;

export const monthlyPlanSchema = z
  .object({
    period: incomePeriod,
    confirmedIncomeCents: total.nullable(),
    expectedIncomeCents: total,
    cash: z.object({
      knownBalanceCents: signedTotal.nullable(),
      knownAccounts: count,
      totalAccounts: count,
      balanceDate: civilDate.nullable(),
      knownDueCents: total,
      estimatedDueCents: total,
      financingDueCents: total,
      financingUnknownCount: count,
      unknownDueCount: count,
      netCents: signedTotal.nullable(),
      committedBasisPoints: total.nullable(),
    }),
    categories: z.object({
      rows: z
        .array(
          z.object({
            id: z.uuid().nullable(),
            name: z.string().min(1),
            limitCents: cents.nullable(),
            limitVersion: z.number().int().positive().nullable(),
            knownCents: signedTotal,
            estimatedCents: total,
            unknownCount: count,
          }),
        )
        .max(20),
      total: count,
    }),
  })
  .refine(
    ({ confirmedIncomeCents, cash, categories }) =>
      cash.knownAccounts <= cash.totalAccounts &&
      categories.rows.length <= categories.total &&
      (cash.knownAccounts === 0) === (cash.knownBalanceCents === null) &&
      (cash.knownBalanceCents === null) === (cash.balanceDate === null) &&
      (cash.netCents === null ||
        (cash.knownAccounts > 0 &&
          cash.knownAccounts === cash.totalAccounts &&
          !cash.unknownDueCount)) &&
      (cash.committedBasisPoints === null ||
        (confirmedIncomeCents !== null && confirmedIncomeCents !== '0' && !cash.unknownDueCount)) &&
      categories.rows.every(
        ({ limitCents, limitVersion }) => (limitCents === null) === (limitVersion === null),
      ),
  );

export type MonthlyPlan = z.infer<typeof monthlyPlanSchema>;
