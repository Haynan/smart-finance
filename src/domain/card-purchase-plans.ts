import { z } from 'zod';
import { installmentDates } from './dates/calendar';
import { civilDate } from './dates/civil';
import { MAX_INSTALLMENTS } from './installments';
import { allocate } from './money/allocate';
import { installmentAmounts } from './money/calculations';
import type { IncomeBasis } from './money/income';
import {
  approvePurchase,
  obligationApprovalSchema,
  policySchema,
  purchaseSchema,
} from './money/responsibility';
import { transactionBasisSchema } from './card-bills';

export const cardPurchasePlanTermsSchema = z.strictObject({
  accountId: z.uuid(),
  description: purchaseSchema.shape.description,
  categoryId: z.uuid(),
  contractDate: civilDate,
  totalCents: purchaseSchema.shape.total,
  installmentCount: z.number().int().min(1).max(MAX_INSTALLMENTS),
  firstPeriod: purchaseSchema.shape.period,
  firstDueDate: civilDate,
  responsibility: policySchema,
});
export type CardPurchasePlanTerms = z.infer<typeof cardPurchasePlanTermsSchema>;

const adoptionInputSchema = z.strictObject({
  number: z.number().int().min(1).max(MAX_INSTALLMENTS),
  transactionId: z.uuid(),
  transactionVersion: z.number().int().positive(),
  obligationId: z.uuid(),
  obligationVersion: z.number().int().positive(),
});
export const cardPurchasePlanPayloadSchema = cardPurchasePlanTermsSchema
  .extend({
    adoptOccurrences: z.array(adoptionInputSchema).max(MAX_INSTALLMENTS),
  })
  .refine(
    ({ adoptOccurrences, installmentCount }) =>
      adoptOccurrences.every((a) => a.number <= installmentCount) &&
      new Set(adoptOccurrences.map((a) => a.number)).size === adoptOccurrences.length &&
      new Set(adoptOccurrences.map((a) => a.transactionId)).size === adoptOccurrences.length &&
      new Set(adoptOccurrences.map((a) => a.obligationId)).size === adoptOccurrences.length,
  );
export type CardPurchasePlanPayload = z.infer<typeof cardPurchasePlanPayloadSchema>;
export const cardPurchaseAdoptionSchema = adoptionInputSchema.extend({
  approval: obligationApprovalSchema,
  transaction: transactionBasisSchema,
});

export function previewCardPurchasePlan(
  input: unknown,
  basis: IncomeBasis,
  members: readonly [string, string],
) {
  const terms = cardPurchasePlanTermsSchema.parse(input);
  const { contractDate, description, totalCents, categoryId, responsibility, installmentCount } =
    terms;
  const contractPeriod = `${contractDate.slice(0, 7)}-01`;
  const total = BigInt(totalCents);
  if (total < BigInt(installmentCount))
    throw new RangeError('O total deve cobrir ao menos um centavo por parcela.');
  if (
    responsibility.mode === 'INCOME_RATIO' &&
    (basis.status !== 'confirmed' ||
      basis.period !== contractPeriod ||
      basis.sourcePeriod !== contractPeriod)
  )
    throw new RangeError('Confirme rendas válidas para o mês da contratação.');

  const approved = approvePurchase(
    {
      description,
      period: contractPeriod,
      dueDate: terms.firstDueDate,
      total: totalCents,
      components: [{ description, kind: 'BASE', cents: totalCents, policy: responsibility }],
    },
    basis,
    members,
  );
  const component = { ...approved.components[0], categoryId };
  const approval = { ...approved, components: [component] };
  const [weightA, weightB] = component.snapshot.weights;
  const weights = [BigInt(weightA), BigInt(weightB)] as const;
  const periods = installmentDates(terms.firstPeriod, installmentCount);
  const dueDates = installmentDates(terms.firstDueDate, installmentCount);
  const contract = { kind: 'CARD_PURCHASE', contractDate } as const;
  let cumulative = 0n;
  let previousShares: [bigint, bigint] = [0n, 0n];
  const occurrences = installmentAmounts(total, installmentCount).map((amount, index) => {
    cumulative += amount;
    const nextShares = allocate(cumulative, weights);
    // Os deltas dos acumulados conservam o rateio aprovado apesar dos arredondamentos mensais.
    const shares: [string, string] = [
      (nextShares[0] - previousShares[0]).toString(),
      (nextShares[1] - previousShares[1]).toString(),
    ];
    previousShares = nextShares;
    const cents = amount.toString();
    const policy =
      component.policy.mode === 'CUSTOM_AMOUNT'
        ? { mode: 'CUSTOM_AMOUNT' as const, amounts: shares }
        : component.policy;
    return {
      sequence: index + 1,
      approval: {
        ...approval,
        contract,
        period: periods[index],
        dueDate: dueDates[index],
        total: cents,
        shares,
        components: [{ ...component, policy, cents, signedCents: cents, shares }],
      },
    };
  });
  return { ...terms, contractPeriod, approval, occurrences };
}

export type CardPurchasePlanPreview = ReturnType<typeof previewCardPurchasePlan> & {
  adoptOccurrences?: z.infer<typeof cardPurchaseAdoptionSchema>[];
};
