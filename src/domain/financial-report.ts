import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod } from './money/income';
import { monthlyPlanSchema } from './monthly-plan';
import { closureCheckSchema } from './period-closure';

const id = z.uuid();
const count = z.number().int().nonnegative();
const amount = z.string().regex(/^(0|[1-9]\d*)$/);
const signed = z.string().regex(/^(0|-?[1-9]\d*)$/);
const basis = z.enum(['LIVE', 'CLOSED', 'LEGACY']);
const pageFields = { page: count.positive(), pageSize: z.literal(20), total: count };
const category = { id: id.nullable(), name: z.string().min(1) };
const description = z.string().min(1);
const knownRow = { id, description, openCents: amount.nullable() };

const summary = z.object({
  competence: z.object({
    expensesCents: signed,
    expectedCents: amount,
    paidCents: amount,
    unpaidCents: amount,
    notLocatedCents: amount,
    unknownCount: count,
    avoidableCents: amount,
    discountCents: amount,
    adjustmentCents: signed,
    unexplainedCount: count,
    unexplainedCents: amount,
  }),
  cash: z.object({
    inCents: amount,
    outCents: amount,
    netCents: signed,
    inCount: count,
    outCount: count,
    internalInCents: amount,
    internalOutCents: amount,
  }),
  income: z.object({
    status: z.enum(['CONFIRMED', 'PROJECTED', 'ZERO', 'MISSING']),
    consideredCents: amount.nullable(),
    confirmedCents: amount.nullable(),
    sourcePeriod: incomePeriod.nullable(),
    committedBasisPoints: amount.nullable(),
  }),
  projection: monthlyPlanSchema.shape.cash.extend({ expectedIncomeCents: amount }),
  punctuality: z.object({ onTime: count, eligible: count }),
  settlement: z
    .object({
      members: z.tuple([id, id]),
      endingCredit: z.tuple([signed, signed]),
      externalOpenCents: amount,
    })
    .nullable(),
  pending: z.array(closureCheckSchema).max(11),
  upcoming: z.object({
    total: count,
    rows: z
      .array(
        z.object({
          ...knownRow,
          kind: z.enum(['OBLIGATION', 'OCCURRENCE', 'CARD_BILL']),
          dueDate: civilDate,
        }),
      )
      .max(20),
  }),
  ending: z.object({
    total: count,
    rows: z
      .array(
        z.object({
          ...knownRow,
          kind: z.enum(['CARD_PURCHASE', 'CASH_LOAN', 'THIRD_PARTY_CARD', 'RECURRENCE']),
          lastDueDate: civilDate,
        }),
      )
      .max(20),
  }),
});
const report = summary.refine(
  ({ cash, income, projection, punctuality, settlement, upcoming, ending }) =>
    BigInt(cash.inCents) - BigInt(cash.outCents) === BigInt(cash.netCents) &&
    punctuality.onTime <= punctuality.eligible &&
    (settlement === null ||
      (settlement.members[0] !== settlement.members[1] &&
        BigInt(settlement.endingCredit[0]) + BigInt(settlement.endingCredit[1]) === 0n)) &&
    upcoming.rows.length <= upcoming.total &&
    ending.rows.length <= ending.total &&
    projection.committedBasisPoints === income.committedBasisPoints &&
    (income.committedBasisPoints === null ||
      (income.status === 'CONFIRMED' &&
        income.confirmedCents !== null &&
        income.confirmedCents !== '0')),
  { when: ({ value }) => summary.safeParse(value).success },
);

export const financialReportSchema = z
  .object({
    period: incomePeriod,
    basis,
    report: report.nullable(),
    categories: z.object({
      ...pageFields,
      rows: z
        .array(
          z.object({
            ...category,
            limitCents: amount.nullable(),
            expenseCents: signed,
            knownCents: signed,
            estimatedCents: amount,
            unknownCount: count,
          }),
        )
        .max(20),
    }),
  })
  .refine(
    ({ basis, report, categories }) =>
      categories.rows.length <= categories.total &&
      (basis === 'LEGACY' ? report === null && categories.total === 0 : report !== null),
  );

export const financialCategoryPageSchema = z
  .object({
    ...category,
    ...pageFields,
    period: incomePeriod,
    basis,
    rows: z
      .array(
        z.object({
          id,
          kind: z.enum(['OBLIGATION', 'OCCURRENCE', 'TRANSACTION', 'CARD_REFUND']),
          description,
          date: civilDate,
          cents: signed,
          billId: id.optional(),
        }),
      )
      .max(20),
  })
  .refine(({ basis, rows, total }) => rows.length <= total && (basis !== 'LEGACY' || total === 0));

export type FinancialReport = z.infer<typeof financialReportSchema>;
export type FinancialCategoryPage = z.infer<typeof financialCategoryPageSchema>;
