import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod } from './money/income';

const signed = z.string().regex(/^(0|-?[1-9]\d*)$/);
const amount = z.string().regex(/^(0|[1-9]\d*)$/);
const unsignedPair = z.tuple([amount, amount]);
const signedPair = z.tuple([signed, signed]);
const count = z.number().int().nonnegative();
const id = z.uuid();
const version = z.number().int().positive();
const members = z.tuple([id, id]).refine(([first, second]) => first !== second);
const bilateralPair = signedPair.refine(([a, b]) => BigInt(a) + BigInt(b) === 0n, {
  when: ({ value }) => signedPair.safeParse(value).success,
});

const summary = z.object({
  period: incomePeriod,
  members,
  previousCredit: bilateralPair,
  confirmed: z.object({
    paid: signedPair,
    contributions: signedPair,
    responsibility: signedPair,
    advance: bilateralPair,
    opening: bilateralPair,
    reimbursed: bilateralPair,
    periodCredit: bilateralPair,
    endingCredit: bilateralPair,
  }),
  forecast: z.object({
    approvedDue: unsignedPair,
    projectedDue: unsignedPair,
    externalOpenCents: amount,
    unknownCount: count,
  }),
  provisional: z.object({ credits: bilateralPair, count }),
  pending: z.object({
    unclassified: count,
    funding: count,
    differences: count,
    reported: count,
    cardCents: amount,
    bankCents: amount,
    reimbursements: count,
    reimbursementCents: amount,
  }),
});

export const monthlySettlementSchema = summary.refine(
  ({ confirmed, previousCredit }) =>
    confirmed.advance.every((credit, i) => {
      const advance = BigInt(credit);
      const period = BigInt(confirmed.periodCredit[i]);
      return (
        BigInt(confirmed.contributions[i]) - BigInt(confirmed.responsibility[i]) === advance &&
        advance + BigInt(confirmed.opening[i]) + BigInt(confirmed.reimbursed[i]) === period &&
        BigInt(previousCredit[i]) + period === BigInt(confirmed.endingCredit[i])
      );
    }),
  { when: ({ value }) => summary.safeParse(value).success },
);

const lineDescription = z.string().min(1);
const confirmedLine = z
  .object({
    id,
    description: lineDescription,
    kind: z.enum([
      'PAYMENT_APPLY',
      'PAYMENT_REVERSE',
      'OPENING_APPLY',
      'OPENING_REVERSE',
      'REIMBURSEMENT_APPLY',
      'REIMBURSEMENT_REVERSE',
    ]),
    postingDate: civilDate,
    paidOn: civilDate.nullable(),
    referenceId: id,
    version,
    reversesId: id.nullable(),
    paid: signedPair,
    contributions: signedPair,
    responsibility: signedPair,
    credits: bilateralPair,
  })
  .refine(
    ({ kind, reversesId, paidOn, paid, contributions, responsibility }) =>
      (reversesId !== null) === kind.endsWith('_REVERSE') &&
      (paidOn === null) === kind.startsWith('OPENING_') &&
      (kind.startsWith('PAYMENT_') ||
        [...paid, ...contributions, ...responsibility].every((cents) => cents === '0')),
  );
export const settlementEventSchema = z.object({ members, line: confirmedLine });

const forecastFields = z.object({
  id,
  commitmentId: id,
  occurrenceId: id.optional(),
  kind: z.enum(['ONE_OFF', 'RECURRENCE', 'CARD_PURCHASE', 'CASH_LOAN', 'THIRD_PARTY_CARD']),
  description: lineDescription,
  period: incomePeriod,
  dueDate: civilDate,
  status: z.enum(['APPROVED', 'PROJECTED', 'UNKNOWN']),
  dueCents: amount.nullable(),
  shares: unsignedPair.nullable(),
});
const forecastLine = forecastFields.refine(
  ({ status, dueCents, shares }) =>
    status === 'UNKNOWN'
      ? shares === null
      : dueCents !== null &&
        shares !== null &&
        BigInt(shares[0]) + BigInt(shares[1]) === BigInt(dueCents),
  { when: ({ value }) => forecastFields.safeParse(value).success },
);

const provisionalLine = z.object({
  id,
  description: lineDescription,
  version,
  postingDate: civilDate,
  paidOn: civilDate,
  credits: bilateralPair,
  pendingContributions: unsignedPair,
});

function settlementPage<Row extends z.ZodType>(row: Row) {
  return z
    .object({ page: version, pageSize: z.literal(20), total: count, rows: z.array(row).max(20) })
    .refine(({ rows, total }) => rows.length <= total);
}

export const settlementBlockSchema = z.enum(['CONFIRMED', 'FORECAST', 'PROVISIONAL']);
export const settlementLinesSchemas = {
  CONFIRMED: settlementPage(confirmedLine),
  FORECAST: settlementPage(forecastLine),
  PROVISIONAL: settlementPage(provisionalLine),
};
export type MonthlySettlement = z.infer<typeof monthlySettlementSchema>;
export type SettlementBlock = z.infer<typeof settlementBlockSchema>;
export type ConfirmedSettlementLine = z.infer<typeof confirmedLine>;
export type ForecastSettlementLine = z.infer<typeof forecastLine>;
export type ProvisionalSettlementLine = z.infer<typeof provisionalLine>;
