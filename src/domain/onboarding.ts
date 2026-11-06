import { z } from 'zod';
import { parseBRL } from './money/format';
import { parseCivil, parsePeriod } from './dates/civil';

export const onboardingSteps = ['profile', 'income', 'cutoff', 'integrations', 'ready'] as const;
export const onboardingFields = z
  .object({
    name: z.string().trim().min(1, 'Informe seu nome.').max(100, 'Use até 100 caracteres.'),
    income: z.string().transform((value, ctx) => {
      if (!value.trim()) return null;
      try {
        return parseBRL(value);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Informe um valor válido em reais.' });
        return z.NEVER;
      }
    }),
    period: z.string().transform((value, ctx) => {
      if (!value.trim()) return null;
      try {
        return `${parsePeriod(value)}-01`;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Use MM/aaaa.' });
        return z.NEVER;
      }
    }),
    cutoff: z.string().transform((value, ctx) => {
      if (!value.trim()) return null;
      try {
        return parseCivil(value);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Informe uma data válida em dd/MM/aaaa.' });
        return z.NEVER;
      }
    }),
  })
  .superRefine((value, ctx) => {
    if ((value.income === null) !== (value.period === null))
      ctx.addIssue({
        code: 'custom',
        path: [value.income === null ? 'income' : 'period'],
        message: 'Preencha renda e competência juntas, ou deixe ambas para depois.',
      });
  });
