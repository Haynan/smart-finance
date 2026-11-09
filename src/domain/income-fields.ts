import { z } from 'zod';
import { parseBRL } from './money/format';
export const incomeFields = z.object({
  amount: z.string().transform((value, ctx) => {
    try {
      return parseBRL(value);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe uma renda válida em reais, inclusive zero quando aplicável.',
      });
      return z.NEVER;
    }
  }),
  reason: z
    .string()
    .trim()
    .min(3, 'Informe o motivo com pelo menos três caracteres.')
    .max(500, 'Use até 500 caracteres.'),
});
