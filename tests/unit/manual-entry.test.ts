import { expect, it } from 'vitest';

const members: [string, string] = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
];
const account = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Conta sintética',
  type: 'BANK',
  ownership: 'JOINT',
  ownerId: null,
} as const;
const category = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Consumo sintético',
  kind: 'CONSUMPTION',
  archived: false,
} as const;
const entry = {
  accountId: account.id,
  date: '2026-11-06',
  direction: 'OUT',
  cents: '80000',
  description: 'Movimento sintético',
  economicType: 'EXPENSE',
  payerId: members[0],
  operatorId: members[1],
  categoryId: category.id,
  obligationId: null,
};

it('US-03-04 / CT-45: titular, pagador e responsável operacional são papéis distintos', async () => {
  const { validateManualEntry, accountSchema } = await import('@/domain/manual-entry');
  expect(
    accountSchema.safeParse({ name: account.name, type: 'CASH', ownership: 'JOINT', ownerId: null })
      .success,
  ).toBe(true);
  expect(
    accountSchema.safeParse({
      name: account.name,
      type: 'BANK',
      ownership: 'JOINT',
      ownerId: members[0],
    }).success,
  ).toBe(false);
  expect(
    accountSchema.safeParse({
      name: account.name,
      type: 'BANK',
      ownership: 'INDIVIDUAL',
      ownerId: null,
    }).success,
  ).toBe(false);
  expect(validateManualEntry(entry, account, category, members)).toMatchObject({
    payerId: members[0],
    operatorId: members[1],
  });
  expect(() =>
    validateManualEntry({ ...entry, payerId: null }, account, category, members),
  ).toThrow();
  expect(() =>
    validateManualEntry(
      { ...entry, payerId: null },
      { ...account, ownership: 'INDIVIDUAL', ownerId: members[1] },
      category,
      members,
    ),
  ).toThrow();
  expect(() =>
    validateManualEntry(
      { ...entry, payerId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
      account,
      category,
      members,
    ),
  ).toThrow();
});

it('US-03-04: categoria arquivada é preservada mas não entra em novo registro', async () => {
  const { validateManualEntry } = await import('@/domain/manual-entry');
  expect(() =>
    validateManualEntry(entry, account, { ...category, archived: true }, members),
  ).toThrow();
  expect(() => validateManualEntry(entry, account, null, members)).toThrow();
  expect(
    validateManualEntry({ ...entry, categoryId: null }, account, null, members).categoryId,
  ).toBeNull();
});

it('US-03-04 / FIN-14–19: tipos econômicos não confundem caixa, crédito e consumo', async () => {
  const { validateManualEntry } = await import('@/domain/manual-entry');
  for (const economicType of ['INCOME', 'LOAN_RECEIPT', 'REFUND']) {
    expect(
      validateManualEntry(
        { ...entry, economicType, direction: 'IN', payerId: null, categoryId: null },
        account,
        null,
        members,
      ).economicType,
    ).toBe(economicType);
    expect(() =>
      validateManualEntry({ ...entry, economicType }, account, category, members),
    ).toThrow();
  }
  for (const economicType of [
    'CARD_PAYMENT',
    'LOAN_REPAYMENT',
    'COUPLE_SETTLEMENT',
    'OWN_TRANSFER',
    'UNCLASSIFIED',
  ])
    expect(
      validateManualEntry({ ...entry, economicType, categoryId: null }, account, null, members)
        .economicType,
    ).toBe(economicType);
  const card = {
    ...account,
    type: 'CREDIT_CARD' as const,
    ownership: 'INDIVIDUAL' as const,
    ownerId: members[1],
  };
  expect(
    validateManualEntry({ ...entry, payerId: null }, card, category, members).payerId,
  ).toBeNull();
  expect(() => validateManualEntry(entry, card, category, members)).toThrow();
  expect(
    validateManualEntry(
      { ...entry, economicType: 'CARD_PAYMENT', direction: 'IN', payerId: null, categoryId: null },
      card,
      null,
      members,
    ).direction,
  ).toBe('IN');
  expect(() =>
    validateManualEntry(
      { ...entry, economicType: 'CARD_PAYMENT', payerId: null, categoryId: null },
      card,
      null,
      members,
    ),
  ).toThrow();
  expect(() =>
    validateManualEntry(
      { ...entry, economicType: 'INCOME', direction: 'IN', payerId: null },
      card,
      category,
      members,
    ),
  ).toThrow();
  expect(() =>
    validateManualEntry(
      {
        ...entry,
        economicType: 'OWN_TRANSFER',
        obligationId: '33333333-3333-4333-8333-333333333333',
      },
      account,
      category,
      members,
    ),
  ).toThrow();
});

it('US-03-04: valor, data, conta e atribuições inválidas são recusados', async () => {
  const { validateManualEntry } = await import('@/domain/manual-entry');
  for (const cents of ['0', '-1', '1.1', 'NaN', '1000000000000000'])
    expect(() => validateManualEntry({ ...entry, cents }, account, category, members)).toThrow();
  expect(() =>
    validateManualEntry({ ...entry, date: '2026-02-30' }, account, category, members),
  ).toThrow();
  expect(() =>
    validateManualEntry({ ...entry, accountId: category.id }, account, category, members),
  ).toThrow();
  expect(() =>
    validateManualEntry(
      { ...entry, operatorId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
      account,
      category,
      members,
    ),
  ).toThrow();
});
