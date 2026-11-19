import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod, incomeSchema } from './money/income';

const id = z.uuid();
const version = z.number().int().positive();
const fundingVersion = z.number().int().nonnegative();
const cents = incomeSchema.shape.cents;
const positive = cents.refine((amount) => amount !== '0');
const shares = z.tuple([cents, cents]);
const members = z.tuple([id, id]).refine(([a, b]) => a !== b);
const blockedReason = z
  .enum(['PERIOD_CLOSED', 'PAYMENT_HISTORY', 'PROJECTED_RESPONSIBILITY', 'PURCHASE_REVISION'])
  .nullable();
const originStatus = z.enum(['PENDING', 'LINKED', 'OWN_FUNDS', 'NOT_REQUIRED']);
const common = { obligationId: id, obligationVersion: version, fundingVersion };

export const purchaseFundingPayloadSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...common,
    action: z.literal('LINK'),
    componentId: id,
    loanId: id,
    loanVersion: version,
    cents: positive,
    confirmShareDifference: z.boolean(),
  }),
  z.strictObject({ ...common, action: z.literal('CLEAR'), componentId: id }),
  z.strictObject({ ...common, action: z.literal('OWN_FUNDS') }),
]);

const fundingShape = z.object({
  id,
  obligationVersion: version,
  fundingVersion,
  description: z.string().min(1),
  period: incomePeriod,
  totalCents: positive,
  members,
  blockedReason,
  originStatus,
  fundedCents: cents,
  ownCents: cents,
  components: z.array(z.object({ id, description: z.string().min(1), cents: positive, shares })),
  links: z.array(
    z.object({
      componentId: id,
      loanId: id,
      loanDescription: z.string().min(1),
      cents: positive,
      purchaseShares: shares,
      loanShares: shares,
    }),
  ),
  loans: z.array(
    z.object({
      id,
      version,
      description: z.string().min(1),
      receivedOn: civilDate,
      principalCents: positive,
      availableCents: cents,
    }),
  ),
});
const sumPair = ([a, b]: [string, string]) => BigInt(a) + BigInt(b);

export const purchaseFundingSchema = fundingShape.refine(
  ({ components, links, loans, fundedCents, ownCents, totalCents, originStatus }) => {
    const componentAmounts = new Map(components.map(({ id, cents }) => [id, BigInt(cents)]));
    if (
      componentAmounts.size !== components.length ||
      new Set(links.map(({ componentId }) => componentId)).size !== links.length ||
      new Set(loans.map(({ id }) => id)).size !== loans.length ||
      (originStatus === 'LINKED') !== links.length > 0 ||
      BigInt(fundedCents) + BigInt(ownCents) !== BigInt(totalCents)
    )
      return false;
    let funded = 0n;
    for (const link of links) {
      const amount = BigInt(link.cents);
      const cap = componentAmounts.get(link.componentId);
      if (
        cap === undefined ||
        amount > cap ||
        sumPair(link.purchaseShares) !== amount ||
        sumPair(link.loanShares) !== amount
      )
        return false;
      funded += amount;
    }
    return (
      funded === BigInt(fundedCents) &&
      components.every(({ shares, cents }) => sumPair(shares) === BigInt(cents)) &&
      loans.every(
        ({ availableCents, principalCents }) => BigInt(availableCents) <= BigInt(principalCents),
      )
    );
  },
  { when: ({ value }) => fundingShape.safeParse(value).success },
);

const previewShape = z.object({
  payload: purchaseFundingPayloadSchema,
  before: purchaseFundingSchema,
  after: purchaseFundingSchema,
  shareDifference: z.boolean(),
});
export const purchaseFundingPreviewSchema = previewShape.refine(
  ({ payload, before, after, shareDifference }) => {
    if (
      before.id !== payload.obligationId ||
      after.id !== before.id ||
      before.obligationVersion !== payload.obligationVersion ||
      after.obligationVersion !== before.obligationVersion ||
      before.fundingVersion !== payload.fundingVersion ||
      after.fundingVersion !== before.fundingVersion + 1 ||
      before.totalCents !== after.totalCents ||
      before.period !== after.period ||
      before.members.some((member, index) => member !== after.members[index])
    )
      return false;
    if (payload.action === 'LINK') {
      const loan = before.loans.find(({ id }) => id === payload.loanId);
      const link = after.links.find(({ componentId }) => componentId === payload.componentId);
      return (
        loan?.version === payload.loanVersion &&
        link?.loanId === payload.loanId &&
        link.cents === payload.cents &&
        shareDifference ===
          link.purchaseShares.some((share, index) => share !== link.loanShares[index])
      );
    }
    if (shareDifference) return false;
    return payload.action === 'OWN_FUNDS'
      ? after.originStatus === 'OWN_FUNDS' &&
          before.links.length === 0 &&
          before.ownCents === after.ownCents
      : before.links.some(({ componentId }) => componentId === payload.componentId) &&
          !after.links.some(({ componentId }) => componentId === payload.componentId);
  },
);

export const purchaseFundingPendingSchema = z
  .object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    rows: z.array(
      z.object({
        id,
        description: z.string().min(1),
        period: incomePeriod,
        totalCents: positive,
        blockedReason,
      }),
    ),
  })
  .refine(({ rows, pageSize, total }) => rows.length <= Math.min(pageSize, total));

export type PurchaseFunding = z.infer<typeof purchaseFundingSchema>;
export type PurchaseFundingPayload = z.infer<typeof purchaseFundingPayloadSchema>;
export type PurchaseFundingPreview = z.infer<typeof purchaseFundingPreviewSchema>;
export type PurchaseFundingPending = z.infer<typeof purchaseFundingPendingSchema>;
