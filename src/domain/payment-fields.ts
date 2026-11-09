import { z } from 'zod';
import { moneyInput, purchaseFields } from './purchase-fields';
import { incomeSchema } from './money/income';

export const reversalFields = z.object({
  date: purchaseFields.shape.dueDate,
  reason: purchaseFields.shape.reason,
});
export const paymentFields = reversalFields
  .extend({
    contributions: z.tuple([moneyInput, moneyInput]),
    expectedAmount: incomeSchema.shape.cents,
  })
  .refine(
    (value) =>
      incomeSchema.shape.cents.safeParse(value.expectedAmount).success &&
      BigInt(value.contributions[0]) + BigInt(value.contributions[1]) ===
        BigInt(value.expectedAmount),
    {
      path: ['contributions', 0],
      message: 'As contribuições precisam somar o valor do movimento.',
    },
  );
