import { z } from 'zod';
import { civilDate } from '../dates/civil';
import { allocate } from './allocate';
import { incomeBasisSchema, incomePeriod, incomeSchema, type IncomeBasis } from './income';

const cents = incomeSchema.shape.cents;
const positiveCents = cents.refine((value) => value !== '0');
const signedCents = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const points = z.string().regex(/^(0|[1-9]\d{0,3}|10000)$/);
const membersSchema = z.tuple([z.uuid(), z.uuid()]).refine(([a, b]) => a !== b);
export const policySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.enum(['PERSONAL_A', 'PERSONAL_B', 'INCOME_RATIO', 'HALF']) }),
  z.object({ mode: z.literal('CUSTOM_PERCENT'), points: z.tuple([points, points]) }),
  z.object({ mode: z.literal('CUSTOM_AMOUNT'), amounts: z.tuple([cents, cents]) }),
]);
export const componentSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, 'Descreva o componente.')
    .max(200, 'Use até 200 caracteres.'),
  kind: z.enum(['BASE', 'FEE', 'DISCOUNT']),
  cents: positiveCents,
  policy: policySchema,
});
// shortcut: até 100 componentes por compra; ampliar quando houver um fluxo de divisão em lote.
export const purchaseSchema = z.object({
  description: z
    .string()
    .trim()
    .min(3, 'Descreva a compra com pelo menos três caracteres.')
    .max(200, 'Use até 200 caracteres.'),
  period: incomePeriod,
  dueDate: civilDate,
  total: positiveCents,
  components: z.array(componentSchema).min(1).max(100),
});
export type Purchase = z.infer<typeof purchaseSchema>;
const usableIncomeSchema = incomeBasisSchema.options[1];
export const approvalSchema = purchaseSchema.extend({
  members: membersSchema,
  shares: z.tuple([cents, cents]),
  incomeBasis: usableIncomeSchema.nullable(),
  components: z
    .array(
      componentSchema.extend({
        signedCents,
        shares: z.tuple([signedCents, signedCents]),
        snapshot: z.object({
          mode: z.enum([
            'PERSONAL_A',
            'PERSONAL_B',
            'INCOME_RATIO',
            'HALF',
            'CUSTOM_PERCENT',
            'CUSTOM_AMOUNT',
          ]),
          weights: z.tuple([cents, cents]),
        }),
      }),
    )
    .min(1)
    .max(100),
});
export type PurchaseApproval = z.infer<typeof approvalSchema>;

export const obligationApprovalSchema = approvalSchema
  .extend({
    components: approvalSchema.shape.components.element
      .extend({ categoryId: z.uuid().nullable().optional() })
      .array()
      .min(1)
      .max(100),
    contract: z
      .strictObject({ kind: z.literal('CARD_PURCHASE'), contractDate: civilDate })
      .optional(),
  })
  .superRefine(({ contract, components, incomeBasis, members }, ctx) => {
    if (!contract) return;
    if (components.length !== 1 || components[0].kind !== 'BASE') {
      ctx.addIssue({
        code: 'custom',
        path: ['components'],
        message: 'A parcela gerada exige um único componente de consumo.',
      });
      return;
    }
    if (!incomeBasis && components[0].policy.mode !== 'INCOME_RATIO') return;
    const period = `${contract.contractDate.slice(0, 7)}-01`;
    if (
      !incomeBasis ||
      incomeBasis.status !== 'confirmed' ||
      incomeBasis.period !== period ||
      incomeBasis.sourcePeriod !== period ||
      incomeBasis.members[0] !== members[0] ||
      incomeBasis.members[1] !== members[1]
    )
      ctx.addIssue({
        code: 'custom',
        path: ['incomeBasis'],
        message: 'A parcela exige rendas confirmadas dos integrantes no mês da contratação.',
      });
  });
export type ObligationApproval = z.infer<typeof obligationApprovalSchema>;

export function approvePurchase(
  input: unknown,
  basis: IncomeBasis,
  members: readonly [string, string],
): PurchaseApproval {
  const purchase = purchaseSchema.parse(input);
  const people = membersSchema.parse(members);
  let income: z.infer<typeof usableIncomeSchema> | null = null;
  let total = 0n;
  const net: [bigint, bigint] = [0n, 0n];
  const components = purchase.components.map((component) => {
    const amount = BigInt(component.cents);
    const policy = component.policy;
    let weights: [bigint, bigint];
    switch (policy.mode) {
      case 'PERSONAL_A':
        weights = [1n, 0n];
        break;
      case 'PERSONAL_B':
        weights = [0n, 1n];
        break;
      case 'HALF':
        weights = [1n, 1n];
        break;
      case 'INCOME_RATIO':
        income ??= usableIncomeSchema.parse(basis);
        if (
          income.period !== purchase.period ||
          income.members[0] !== people[0] ||
          income.members[1] !== people[1]
        )
          throw new RangeError(
            'Confirme rendas válidas para esta competência e estes integrantes.',
          );
        weights = [BigInt(income.weights[0]), BigInt(income.weights[1])];
        break;
      case 'CUSTOM_PERCENT':
        weights = [BigInt(policy.points[0]), BigInt(policy.points[1])];
        if (weights[0] + weights[1] !== 10000n)
          throw new RangeError('Os percentuais devem somar 100,00%.');
        break;
      case 'CUSTOM_AMOUNT':
        weights = [BigInt(policy.amounts[0]), BigInt(policy.amounts[1])];
        if (weights[0] + weights[1] !== amount)
          throw new RangeError('Os valores definidos devem somar o componente.');
        break;
    }
    const sign = component.kind === 'DISCOUNT' ? -1n : 1n;
    const shares = allocate(amount, weights).map((value) => value * sign) as [bigint, bigint];
    total += amount * sign;
    net[0] += shares[0];
    net[1] += shares[1];
    return {
      ...component,
      signedCents: (amount * sign).toString(),
      shares: shares.map(String) as [string, string],
      snapshot: { mode: policy.mode, weights: weights.map(String) as [string, string] },
    };
  });
  if (total !== BigInt(purchase.total))
    throw new RangeError('A soma dos componentes deve ser exatamente o total informado.');
  if (net[0] < 0n || net[1] < 0n)
    throw new RangeError(
      'Desconto excede a responsabilidade de um integrante; registre o crédito separadamente.',
    );
  return {
    ...purchase,
    members: people,
    incomeBasis: income,
    shares: net.map(String) as [string, string],
    components,
  };
}
