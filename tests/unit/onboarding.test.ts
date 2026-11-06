import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
it('US-02-04: preparação mantém ausências e valida renda/competência/data sem confirmar renda', async () => {
  expect(existsSync('src/domain/onboarding.ts')).toBe(true);
  const { onboardingFields } = await import('@/domain/onboarding');
  const empty = { name: ' A ', income: '', period: '', cutoff: '' };
  expect(onboardingFields.parse(empty)).toEqual({
    name: 'A',
    income: null,
    period: null,
    cutoff: null,
  });
  expect(
    onboardingFields.parse({
      ...empty,
      income: '1.234,56',
      period: '11/2026',
      cutoff: '06/11/2026',
    }),
  ).toEqual({ name: 'A', income: '123456', period: '2026-11-01', cutoff: '2026-11-06' });
  for (const values of [
    { income: '12,345' },
    { income: '0,00' },
    { period: '13/2026' },
    { period: '11/2026' },
    { cutoff: '31/02/2026' },
    { name: '' },
  ])
    expect(onboardingFields.safeParse({ ...empty, ...values }).success).toBe(false);
});
