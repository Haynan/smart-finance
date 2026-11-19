import { z } from 'zod';
import { installmentDates } from './dates/calendar';
import { civilDate } from './dates/civil';
import { economicTypeSchema } from './manual-entry';
import { allocatePayment, installmentAmounts } from './money/calculations';
import { incomeBasisSchema, incomePeriod, incomeSchema } from './money/income';
import { approvePurchase, policySchema, purchaseSchema } from './money/responsibility';

export const MAX_LOAN_INSTALLMENTS = 360;

const cents = incomeSchema.shape.cents;
const positive = purchaseSchema.shape.total;
const signed = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const shares = z.tuple([cents, cents]);
const version = z.number().int().positive();
const name = z.string().trim().min(2).max(120);
export const debtCreditorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('EXISTING'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('NEW'), name }),
]);
export const debtScheduleSchema = z.strictObject({
  firstDueDate: civilDate,
  installmentCount: z.number().int().min(1).max(MAX_LOAN_INSTALLMENTS),
});
const receiptChoice = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('NEW'),
    transactionId: z.uuid(),
    transactionVersion: version,
    confirmCash: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('OPENING'),
    asOfDate: civilDate,
    balanceCents: positive,
    remainingPrincipalCents: cents.nullable(),
    remainingChargesCents: cents.nullable(),
    priorPaidCount: z.number().int().nonnegative().nullable(),
    priorPaidCents: cents.nullable(),
  }),
]);
const payloadShape = z.strictObject({
  description: purchaseSchema.shape.description,
  creditor: debtCreditorSchema,
  contractDate: civilDate,
  principalCents: positive.nullable(),
  chargesCents: cents.nullable(),
  totalToRepayCents: positive.nullable(),
  forgiveness: z
    .strictObject({ cents: positive, reason: z.string().trim().min(3).max(500) })
    .nullable(),
  responsibility: policySchema,
  ...debtScheduleSchema.shape,
  receipt: receiptChoice,
});

export const cashLoanPayloadSchema = payloadShape.refine(
  (loan) => {
    const {
      receipt,
      principalCents,
      chargesCents,
      totalToRepayCents,
      forgiveness,
      installmentCount,
    } = loan;
    const adjusted = principalCents !== null && chargesCents !== null && totalToRepayCents !== null;
    if (
      (receipt.kind === 'NEW' && !adjusted) ||
      (forgiveness && !adjusted) ||
      (!forgiveness &&
        principalCents !== null &&
        totalToRepayCents !== null &&
        BigInt(totalToRepayCents) < BigInt(principalCents)) ||
      (adjusted &&
        BigInt(principalCents) + BigInt(chargesCents) - BigInt(forgiveness?.cents ?? '0') !==
          BigInt(totalToRepayCents))
    )
      return false;

    if (receipt.kind === 'OPENING') {
      const { remainingPrincipalCents, remainingChargesCents, balanceCents, priorPaidCents } =
        receipt;
      const balance = BigInt(balanceCents);
      if (
        (remainingPrincipalCents === null) !== (remainingChargesCents === null) ||
        (remainingPrincipalCents !== null &&
          remainingChargesCents !== null &&
          BigInt(remainingPrincipalCents) + BigInt(remainingChargesCents) !== balance)
      )
        return false;
      if (totalToRepayCents !== null) {
        const total = BigInt(totalToRepayCents);
        if (
          balance > total ||
          (priorPaidCents !== null && BigInt(priorPaidCents) + balance !== total)
        )
          return false;
      }
    }
    const outstanding = BigInt(
      receipt.kind === 'OPENING' ? receipt.balanceCents : totalToRepayCents!,
    );
    const { responsibility } = loan;
    if (
      responsibility.mode === 'CUSTOM_AMOUNT' &&
      BigInt(responsibility.amounts[0]) + BigInt(responsibility.amounts[1]) !== outstanding
    )
      return false;
    if (
      responsibility.mode === 'CUSTOM_PERCENT' &&
      BigInt(responsibility.points[0]) + BigInt(responsibility.points[1]) !== 10000n
    )
      return false;
    return outstanding >= BigInt(installmentCount);
  },
  { when: ({ value }) => payloadShape.safeParse(value).success },
);

export const cashLoanReceiptOptionSchema = z.object({
  id: z.uuid(),
  version,
  accountId: z.uuid(),
  accountName: z.string().min(1),
  civilDate,
  description: z.string().min(1),
  cents: positive,
  economicType: economicTypeSchema,
  requiresCashConfirmation: z.boolean(),
});
const componentKind = z.enum(['PRINCIPAL', 'CHARGE', 'FORGIVENESS', 'UNDECOMPOSED_BALANCE']);
const previewShape = z.object({
  payload: cashLoanPayloadSchema,
  receipt: cashLoanReceiptOptionSchema
    .pick({ id: true, version: true, accountId: true, accountName: true })
    .extend({
      receivedOn: civilDate,
      previousEconomicType: economicTypeSchema,
    })
    .nullable(),
  outstandingCents: positive,
  composition: z.enum(['COMPLETE', 'PENDING']),
  firstDueDate: civilDate,
  lastDueDate: civilDate,
  approval: z.object({
    members: z.tuple([z.uuid(), z.uuid()]).refine(([first, second]) => first !== second),
    shares,
    incomeBasis: incomeBasisSchema.options[1].nullable(),
  }),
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
    .min(1)
    .max(MAX_LOAN_INSTALLMENTS),
  warnings: z.array(z.enum(['PAST_DUE', 'UNDECOMPOSED_BALANCE'])).max(2),
});

export const cashLoanPreviewSchema = previewShape.refine(
  (preview) => {
    const { payload, receipt, approval, installments } = preview;
    const origin = payload.receipt;
    const opening = origin.kind === 'OPENING';
    const complete = !opening || origin.remainingPrincipalCents !== null;
    const amount = opening ? origin.balanceCents : payload.totalToRepayCents;
    if (
      preview.outstandingCents !== amount ||
      preview.composition !== (complete ? 'COMPLETE' : 'PENDING') ||
      preview.warnings.includes('UNDECOMPOSED_BALANCE') !== !complete ||
      new Set(preview.warnings).size !== preview.warnings.length ||
      (opening
        ? receipt !== null
        : receipt?.id !== origin.transactionId || receipt.version !== origin.transactionVersion)
    )
      return false;

    const period = payload.contractDate.slice(0, 7) + '-01';
    const basis = approval.incomeBasis;
    if (
      payload.responsibility.mode === 'INCOME_RATIO'
        ? basis?.status !== 'confirmed' || basis.sourcePeriod !== period
        : basis !== null
    )
      return false;
    try {
      const expected = approvePurchase(
        {
          description: payload.description,
          period,
          dueDate: payload.firstDueDate,
          total: amount,
          components: [
            {
              kind: 'BASE',
              description: payload.description,
              cents: amount,
              policy: payload.responsibility,
            },
          ],
        },
        basis ?? { period, status: 'unavailable', sourcePeriod: null, reason: 'MISSING' },
        approval.members,
      );
      if (approval.shares.some((share, index) => share !== expected.shares[index])) return false;

      const dates = installmentDates(payload.firstDueDate, payload.installmentCount);
      const centsByInstallment = installmentAmounts(BigInt(preview.outstandingCents), dates.length);
      if (
        installments.length !== dates.length ||
        preview.firstDueDate !== dates[0] ||
        preview.lastDueDate !== dates.at(-1)
      )
        return false;
      const componentTotals: Record<z.infer<typeof componentKind>, bigint> = {
        PRINCIPAL: 0n,
        CHARGE: 0n,
        FORGIVENESS: 0n,
        UNDECOMPOSED_BALANCE: 0n,
      };
      const [weightA, weightB] = expected.components[0].snapshot.weights;
      const weights = [BigInt(weightA), BigInt(weightB)] as const;
      let cumulative = 0n;
      for (const [index, row] of installments.entries()) {
        const installment = centsByInstallment[index];
        const [installmentA, installmentB] = allocatePayment(cumulative, installment, weights);
        cumulative += installment;
        if (
          row.sequence !== index + 1 ||
          row.dueDate !== dates[index] ||
          row.period !== row.dueDate.slice(0, 7) + '-01' ||
          row.totalCents !== installment.toString() ||
          row.shares[0] !== installmentA.toString() ||
          row.shares[1] !== installmentB.toString() ||
          new Set(row.components.map(({ kind }) => kind)).size !== row.components.length
        )
          return false;
        let rowA = 0n;
        let rowB = 0n;
        for (const component of row.components) {
          const value = BigInt(component.signedCents);
          const a = BigInt(component.shares[0]);
          const b = BigInt(component.shares[1]);
          if (
            a + b !== value ||
            (component.kind === 'FORGIVENESS'
              ? value >= 0n || a > 0n || b > 0n
              : value <= 0n || a < 0n || b < 0n)
          )
            return false;
          componentTotals[component.kind] += value;
          rowA += a;
          rowB += b;
        }
        if (rowA !== installmentA || rowB !== installmentB) return false;
      }
      return (
        componentTotals.PRINCIPAL ===
          BigInt((opening ? origin.remainingPrincipalCents : payload.principalCents) ?? '0') &&
        componentTotals.CHARGE ===
          BigInt((opening ? origin.remainingChargesCents : payload.chargesCents) ?? '0') &&
        componentTotals.FORGIVENESS ===
          -BigInt((opening ? null : payload.forgiveness?.cents) ?? '0') &&
        componentTotals.UNDECOMPOSED_BALANCE === BigInt(complete ? '0' : preview.outstandingCents)
      );
    } catch {
      return false;
    }
  },
  { when: ({ value }) => previewShape.safeParse(value).success },
);

export type CashLoanPayload = z.infer<typeof cashLoanPayloadSchema>;
export type CashLoanPreview = z.infer<typeof cashLoanPreviewSchema>;
export type CashLoanReceiptOption = z.infer<typeof cashLoanReceiptOptionSchema>;
