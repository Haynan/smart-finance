import { z } from 'zod';
import { moneyInput } from './purchase-fields';
import { reversalFields } from './payment-fields';

export const openingFields = reversalFields
  .extend({
    amount: moneyInput,
    creditor: z.string().pipe(z.enum(['a', 'b', 'none'], { error: 'Escolha quem tem a receber.' })),
  })
  .refine((value) => (value.amount === '0') === (value.creditor === 'none'), {
    path: ['amount'],
    message: 'Para zero, escolha sem saldo anterior; para valor positivo, escolha quem recebe.',
  });
