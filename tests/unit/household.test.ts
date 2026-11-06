import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
it('US-02-02: nome e motivo têm a mesma validação no formulário e servidor', async () => {
  expect(existsSync('src/domain/household.ts')).toBe(true);
  const { householdNameFields } = await import('../../src/domain/household');
  expect(householdNameFields.parse({ name: ' Casa ', reason: ' Ajuste combinado ' })).toEqual({
    name: 'Casa',
    reason: 'Ajuste combinado',
  });
  for (const input of [
    { name: '', reason: 'Motivo' },
    { name: 'Casa', reason: 'ab' },
    { name: 'a'.repeat(101), reason: 'Motivo' },
    { name: 'Casa', reason: 'a'.repeat(501) },
  ])
    expect(householdNameFields.safeParse(input).success).toBe(false);
});
