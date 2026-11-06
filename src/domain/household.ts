import { z } from 'zod';
export const householdNameFields = z.object({
  name: z.string().trim().min(1, 'Informe o nome da família.').max(100, 'Use até 100 caracteres.'),
  reason: z
    .string()
    .trim()
    .min(3, 'Explique o motivo com pelo menos três caracteres.')
    .max(500, 'Use até 500 caracteres.'),
});
