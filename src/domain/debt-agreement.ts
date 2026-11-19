import { z } from 'zod';
import { debtScheduleSchema, MAX_LOAN_INSTALLMENTS } from './cash-loans';
import { installmentDates } from './dates/calendar';
import { civilDate } from './dates/civil';
import { allocate } from './money/allocate';
import { allocatePayment, installmentAmounts } from './money/calculations';
import { incomePeriod, incomeSchema } from './money/income';
import { purchaseSchema } from './money/responsibility';

const cents = incomeSchema.shape.cents;
const positive = purchaseSchema.shape.total;
const version = z.number().int().positive();
const shares = z.tuple([cents, cents]);
const signed = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const identity = {
  kind: z.enum(['CASH_LOAN', 'THIRD_PARTY_CARD']),
  description: z.string().min(1).max(200),
  members: z.tuple([z.uuid(), z.uuid()]).refine(([a, b]) => a !== b),
  paidCents: cents,
};
const adjustment = { debtId: z.uuid(), debtVersion: version, adjustmentDate: civilDate };
export const debtAgreementPayloadSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...adjustment,
    action: z.literal('RENEGOTIATE'),
    ...debtScheduleSchema.shape,
    chargesCents: cents,
    discountCents: cents,
  }),
  z.strictObject({ ...adjustment, action: z.enum(['FORGIVE', 'CANCEL']) }),
]);

export const debtAgreementSchema = z
  .object({
    ...identity,
    id: z.uuid(),
    version,
    openCents: cents,
    nextDueDate: civilDate.nullable(),
  })
  .refine(({ nextDueDate, openCents }) => (nextDueDate === null) === (openCents === '0'));

const componentKind = z.enum(['TRANSFERRED_BALANCE', 'CHARGE', 'FORGIVENESS']);
const previewShape = z.object({
  ...identity,
  payload: debtAgreementPayloadSchema,
  previousOpenCents: positive,
  nextOpenCents: cents,
  previousShares: shares,
  nextShares: shares,
  replaced: z
    .array(
      z.object({
        obligationId: z.uuid(),
        version,
        dueDate: civilDate,
        paidCents: cents,
        openCents: positive,
        shares,
      }),
    )
    .min(1),
  installments: z
    .array(
      z.object({
        sequence: version,
        period: incomePeriod,
        dueDate: civilDate,
        totalCents: positive,
        shares,
        components: z
          .array(
            z.object({
              kind: componentKind,
              signedCents: signed,
              shares: z.tuple([signed, signed]),
            }),
          )
          .min(1)
          .max(3),
      }),
    )
    .max(MAX_LOAN_INSTALLMENTS),
});

export const debtAgreementPreviewSchema = previewShape.refine(
  (preview) => {
    const { payload, replaced, installments, previousShares, nextShares } = preview;
    const previous = BigInt(preview.previousOpenCents);
    const [a, b] = previousShares;
    const weights = [BigInt(a), BigInt(b)] as const;
    if (
      new Set(replaced.map((row) => row.obligationId)).size !== replaced.length ||
      weights[0] + weights[1] !== previous
    )
      return false;
    let replacedA = 0n;
    let replacedB = 0n;
    let paid = 0n;
    for (const row of replaced) {
      const [first, second] = row.shares.map(BigInt);
      if (first + second !== BigInt(row.openCents)) return false;
      replacedA += first;
      replacedB += second;
      paid += BigInt(row.paidCents);
    }
    if (replacedA !== weights[0] || replacedB !== weights[1] || paid > BigInt(preview.paidCents))
      return false;
    if (payload.action !== 'RENEGOTIATE')
      return (
        preview.nextOpenCents === '0' &&
        nextShares.every((share) => share === '0') &&
        installments.length === 0
      );

    const charges = BigInt(payload.chargesCents);
    const discount = BigInt(payload.discountCents);
    const outstanding = previous + charges - discount;
    if (
      outstanding < BigInt(payload.installmentCount) ||
      preview.nextOpenCents !== outstanding.toString() ||
      installments.length !== payload.installmentCount ||
      allocate(outstanding, weights).some(
        (share, member) => share.toString() !== nextShares[member],
      )
    )
      return false;

    let dates: string[];
    try {
      dates = installmentDates(payload.firstDueDate, payload.installmentCount);
    } catch {
      return false;
    }
    const amounts = installmentAmounts(outstanding, dates.length);
    const totals: Record<z.infer<typeof componentKind>, bigint> = {
      TRANSFERRED_BALANCE: 0n,
      CHARGE: 0n,
      FORGIVENESS: 0n,
    };
    let cumulative = 0n;
    for (const [index, row] of installments.entries()) {
      const amount = amounts[index];
      const [rowA, rowB] = allocatePayment(cumulative, amount, weights);
      cumulative += amount;
      if (
        row.sequence !== installments[0].sequence + index ||
        row.dueDate !== dates[index] ||
        row.period !== row.dueDate.slice(0, 7) + '-01' ||
        row.totalCents !== amount.toString() ||
        row.shares[0] !== rowA.toString() ||
        row.shares[1] !== rowB.toString() ||
        new Set(row.components.map((component) => component.kind)).size !== row.components.length
      )
        return false;
      let componentsA = 0n;
      let componentsB = 0n;
      for (const component of row.components) {
        const value = BigInt(component.signedCents);
        const [shareA, shareB] = component.shares.map(BigInt);
        if (
          shareA + shareB !== value ||
          (component.kind === 'FORGIVENESS'
            ? value >= 0n || shareA > 0n || shareB > 0n
            : value <= 0n || shareA < 0n || shareB < 0n)
        )
          return false;
        totals[component.kind] += value;
        componentsA += shareA;
        componentsB += shareB;
      }
      if (componentsA !== rowA || componentsB !== rowB) return false;
    }
    return (
      totals.TRANSFERRED_BALANCE === previous &&
      totals.CHARGE === charges &&
      totals.FORGIVENESS === -discount
    );
  },
  { when: ({ value }) => previewShape.safeParse(value).success },
);

export type DebtAgreement = z.infer<typeof debtAgreementSchema>;
export type DebtAgreementPayload = z.infer<typeof debtAgreementPayloadSchema>;
export type DebtAgreementPreview = z.infer<typeof debtAgreementPreviewSchema>;
