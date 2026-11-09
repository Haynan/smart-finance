import { expect, it } from 'vitest';

it('US-03-04: formulário converte BRL/data e seleções vazias sem inferir papéis', async () => {
  const { manualFields, accountFields } = await import('@/domain/manual-fields');
  const value = {
    accountId: '11111111-1111-4111-8111-111111111111',
    date: '15/03/2039',
    cents: '800,01',
    description: 'Espécie sintética',
    direction: 'OUT',
    economicType: 'EXPENSE',
    payerId: '',
    operatorId: '',
    categoryId: '',
    obligationId: '',
    reason: 'Registro sintético',
  };
  expect(manualFields.parse(value)).toMatchObject({
    cents: '80001',
    date: '2039-03-15',
    payerId: null,
    categoryId: null,
  });
  expect(manualFields.safeParse({ ...value, cents: '1.1' }).success).toBe(false);
  expect(manualFields.safeParse({ ...value, date: '30/02/2039' }).success).toBe(false);
  expect(manualFields.safeParse({ ...value, payerId: 'estranho' }).success).toBe(false);
  expect(
    accountFields.parse({
      name: 'Conta conjunta',
      type: 'CASH',
      ownership: 'JOINT',
      ownerId: '',
      reason: 'Conta sintética',
    }).ownerId,
  ).toBeNull();
  expect(
    accountFields.safeParse({
      name: 'Conta sem titular',
      type: 'BANK',
      ownership: 'INDIVIDUAL',
      ownerId: '',
      reason: 'Conta sintética',
    }).success,
  ).toBe(false);
});
