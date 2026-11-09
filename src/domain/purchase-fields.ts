import { z } from 'zod';
import { parseBRL } from './money/format';
import { parseCivil } from './dates/civil';
import { componentSchema, purchaseSchema } from './money/responsibility';

export const moneyInput = z.string().transform((value, ctx) => {
  try {
    return parseBRL(value);
  } catch {
    ctx.addIssue({
      code: 'custom',
      message: 'Informe um valor válido com até duas casas decimais.',
    });
    return z.NEVER;
  }
});
const positive = moneyInput.refine((value) => value !== '0', 'Informe um valor maior que zero.');
const percent = moneyInput.pipe(
  z.string().refine((value) => BigInt(value) <= 10000n, 'Use um percentual entre 0 e 100.'),
);
export const purchaseFields = z.object({
  description: purchaseSchema.shape.description,
  period: purchaseSchema.shape.period,
  dueDate: z.string().transform((value, ctx) => {
    try {
      return parseCivil(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Informe uma data válida no formato dd/MM/aaaa.' });
      return z.NEVER;
    }
  }),
  total: positive,
  reason: z
    .string()
    .trim()
    .min(3, 'Informe o motivo com pelo menos três caracteres.')
    .max(500, 'Use até 500 caracteres.'),
  components: z
    .array(
      z.object({
        description: componentSchema.shape.description,
        kind: componentSchema.shape.kind,
        cents: positive,
        policy: z.discriminatedUnion('mode', [
          z.object({ mode: z.enum(['PERSONAL_A', 'PERSONAL_B', 'INCOME_RATIO', 'HALF']) }),
          z.object({ mode: z.literal('CUSTOM_PERCENT'), points: z.tuple([percent, percent]) }),
          z.object({
            mode: z.literal('CUSTOM_AMOUNT'),
            amounts: z.tuple([moneyInput, moneyInput]),
          }),
        ]),
      }),
    )
    .min(1)
    .max(100),
});
