import { expect, it } from 'vitest';

it('US-03-05: saldo inicial é explícito, bilateral e soma zero, inclusive acordo sem saldo', async () => {
  const { openingCredits, openingPayloadSchema } = await import('@/domain/money/opening');
  expect(openingCredits('43000', 'a')).toEqual(['43000', '-43000']);
  expect(openingCredits('43000', 'b')).toEqual(['-43000', '43000']);
  expect(openingCredits('0', 'none')).toEqual(['0', '0']);
  for (const credits of [
    ['43000', '-43000'],
    ['-999999999999999', '999999999999999'],
    ['0', '0'],
  ])
    expect(openingPayloadSchema.parse({ date: '2044-03-01', credits }).credits).toEqual(credits);
});

it('US-03-05: saldo inicial rejeita diferença, sinais ambíguos e atribuição presumida', async () => {
  const { openingCredits, openingPayloadSchema } = await import('@/domain/money/opening');
  for (const [amount, creditor] of [
    ['0', 'a'],
    ['1', 'none'],
    ['-1', 'b'],
    ['1000000000000000', 'a'],
    ['1', ''],
  ])
    expect(() => openingCredits(amount, creditor)).toThrow();
  for (const credits of [
    ['43000', '-42999'],
    ['inválido', '0'],
    ['01', '-1'],
    ['-0', '0'],
    [1, '-1'],
    ['1'],
  ])
    expect(openingPayloadSchema.safeParse({ date: '2044-03-01', credits }).success).toBe(false);
  expect(openingPayloadSchema.safeParse({ date: '2044-02-30', credits: ['0', '0'] }).success).toBe(
    false,
  );
});

it('US-03-05: formulário converte BRL/data e mantém escolha explícita de saldo zero', async () => {
  const { openingFields } = await import('@/domain/opening-fields');
  const { openingSchema } = await import('@/domain/money/opening');
  const fields = {
    date: '01/04/2045',
    amount: '0,00',
    creditor: 'none',
    reason: 'Saldo sintético',
  };
  expect(openingFields.parse(fields)).toMatchObject({ date: '2045-04-01', amount: '0' });
  for (const changed of [{ creditor: '' }, { creditor: 'a' }, { amount: '1,00' }])
    expect(openingFields.safeParse({ ...fields, ...changed }).success).toBe(false);
  const entry = {
    id: '11111111-1111-4111-8111-111111111111',
    date: '2045-04-01',
    postingDate: '2045-04-01',
    credits: ['0', '0'],
    members: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
    proposedBy: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    acceptedBy: null,
    status: 'PENDING',
    version: 1,
  };
  expect(openingSchema.parse(entry).status).toBe('PENDING');
  expect(
    openingSchema.safeParse({ ...entry, members: [entry.members[0], entry.members[0]] }).success,
  ).toBe(false);
});
