import { z } from 'zod';
import { debtCreditorSchema, debtScheduleSchema, MAX_LOAN_INSTALLMENTS } from './cash-loans';
import { installmentDates } from './dates/calendar';
import { civilDate } from './dates/civil';
import { allocate } from './money/allocate';
import { allocatePayment, installmentAmounts } from './money/calculations';
import { incomeBasisSchema, incomePeriod, incomeSchema } from './money/income';
import { approvePurchase, policySchema, purchaseSchema } from './money/responsibility';

const cents = incomeSchema.shape.cents;
const positive = purchaseSchema.shape.total;
const pair = z.tuple([cents, cents]);
const payloadShape = z.strictObject({
  description: purchaseSchema.shape.description,
  creditor: debtCreditorSchema,
  categoryId: z.uuid(),
  acquiredOn: civilDate,
  acquisitionCents: positive,
  chargesCents: cents,
  responsibility: policySchema,
  acquisition: debtScheduleSchema,
  repayment: debtScheduleSchema,
});

export const thirdPartyCardPayloadSchema = payloadShape.refine(
  (terms) => {
    const acquisition = BigInt(terms.acquisitionCents);
    const total = acquisition + BigInt(terms.chargesCents);
    const { responsibility } = terms;
    return (
      acquisition >= BigInt(terms.acquisition.installmentCount) &&
      total >= BigInt(terms.repayment.installmentCount) &&
      total <= 999999999999999n &&
      (responsibility.mode !== 'CUSTOM_AMOUNT' ||
        BigInt(responsibility.amounts[0]) + BigInt(responsibility.amounts[1]) === acquisition) &&
      (responsibility.mode !== 'CUSTOM_PERCENT' ||
        BigInt(responsibility.points[0]) + BigInt(responsibility.points[1]) === 10000n)
    );
  },
  { when: ({ value }) => payloadShape.safeParse(value).success },
);

const schedule = z.object({
  totalCents: positive,
  firstDueDate: civilDate,
  lastDueDate: civilDate,
  shares: pair,
  installments: z
    .array(
      z.object({
        sequence: z.number().int().positive(),
        period: incomePeriod,
        dueDate: civilDate,
        cents: positive,
        shares: pair,
        chargeCents: cents,
      }),
    )
    .min(1)
    .max(MAX_LOAN_INSTALLMENTS),
});
const previewShape = z.object({
  payload: thirdPartyCardPayloadSchema,
  members: z.tuple([z.uuid(), z.uuid()]).refine(([a, b]) => a !== b),
  incomeBasis: incomeBasisSchema.options[1].nullable(),
  acquisition: schedule,
  repayment: schedule,
});

function matchesSchedule(
  plan: z.infer<typeof schedule>,
  terms: z.infer<typeof debtScheduleSchema>,
  total: bigint,
  charges: bigint,
  weights: readonly [bigint, bigint],
) {
  const dates = installmentDates(terms.firstDueDate, terms.installmentCount);
  if (
    plan.totalCents !== total.toString() ||
    plan.firstDueDate !== dates[0] ||
    plan.lastDueDate !== dates.at(-1) ||
    plan.installments.length !== dates.length ||
    allocate(total, weights).some((share, index) => share.toString() !== plan.shares[index])
  )
    return false;
  const amounts = installmentAmounts(total, dates.length);
  let cumulative = 0n;
  let chargeTotal = 0n;
  for (const [index, row] of plan.installments.entries()) {
    const part = amounts[index];
    const rowCharges = BigInt(row.chargeCents);
    if (
      row.sequence !== index + 1 ||
      row.dueDate !== dates[index] ||
      row.period !== row.dueDate.slice(0, 7) + '-01' ||
      row.cents !== part.toString() ||
      rowCharges > part ||
      allocatePayment(cumulative, part, weights).some(
        (share, member) => share.toString() !== row.shares[member],
      )
    )
      return false;
    cumulative += part;
    chargeTotal += rowCharges;
  }
  return chargeTotal === charges;
}

export const thirdPartyCardPreviewSchema = previewShape.refine(
  (preview) => {
    const { payload, members, incomeBasis } = preview;
    const period = payload.acquiredOn.slice(0, 7) + '-01';
    if (
      payload.responsibility.mode === 'INCOME_RATIO'
        ? incomeBasis?.status !== 'confirmed' || incomeBasis.sourcePeriod !== period
        : incomeBasis !== null
    )
      return false;
    try {
      const approved = approvePurchase(
        {
          description: payload.description,
          period,
          dueDate: payload.acquisition.firstDueDate,
          total: payload.acquisitionCents,
          components: [
            {
              kind: 'BASE',
              description: payload.description,
              cents: payload.acquisitionCents,
              policy: payload.responsibility,
            },
          ],
        },
        incomeBasis ?? { status: 'unavailable', period, sourcePeriod: null, reason: 'MISSING' },
        members,
      );
      const [a, b] = approved.components[0].snapshot.weights;
      const weights = [BigInt(a), BigInt(b)] as const;
      const acquisition = BigInt(payload.acquisitionCents);
      const charges = BigInt(payload.chargesCents);
      return (
        matchesSchedule(preview.acquisition, payload.acquisition, acquisition, 0n, weights) &&
        matchesSchedule(
          preview.repayment,
          payload.repayment,
          acquisition + charges,
          charges,
          weights,
        )
      );
    } catch {
      return false;
    }
  },
  { when: ({ value }) => previewShape.safeParse(value).success },
);

export type ThirdPartyCardPayload = z.infer<typeof thirdPartyCardPayloadSchema>;
export type ThirdPartyCardPreview = z.infer<typeof thirdPartyCardPreviewSchema>;
