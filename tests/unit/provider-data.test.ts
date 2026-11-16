import { expect, test } from 'vitest';
import {
  normalizeAccount,
  normalizeTransaction,
  normalizeBill,
} from '../../src/domain/provider-data';
import { importedBillSchema } from '@/domain/imports';
const bank = {
  id: '33333333-3333-4333-8333-333333333333',
  itemId: '11111111-1111-4111-8111-111111111111',
  name: 'Banco sintético',
  type: 'BANK',
  subtype: 'CHECKING_ACCOUNT',
  currencyCode: 'BRL',
  balance: '120.95',
  updatedAt: '2026-11-09T01:00:00Z',
};
const entry = {
  id: 'transacao-sintetica',
  accountId: bank.id,
  description: 'Compra sintética',
  amount: '-14.90',
  date: '2026-11-09T01:00:00Z',
  currencyCode: 'BRL',
  type: 'DEBIT',
  status: 'POSTED',
  updatedAt: '2026-11-09T02:00:00Z',
};

test('US-06-01: ausência de vencimento e total atravessa normalizador e DTO sem zero', () => {
  for (const missing of [{}, { dueDate: null, totalAmount: null }]) {
    const data = normalizeBill({ id: 'incompleta', totalAmountCurrencyCode: 'BRL', ...missing });
    expect(data).toMatchObject({
      dueDate: null,
      dueDateRaw: null,
      totalCents: null,
      originalTotalCents: null,
    });
    expect(importedBillSchema.safeParse({ id: bank.id, account_id: bank.id, data }).success).toBe(
      true,
    );
  }
  for (const patch of [
    { dueDate: '' },
    { dueDate: '2026-02-30' },
    { totalAmount: '' },
    { totalAmount: '1.001' },
    { totalAmount: '10000000000000' },
    { totalAmountCurrencyCode: '' },
    { id: '' },
  ]) {
    expect(() =>
      normalizeBill({ id: 'incompleta', totalAmountCurrencyCode: 'BRL', ...patch }),
    ).toThrow();
  }
});

test('US-04-02 / CT-13/49/51: origem, centavos, direção e datas não confirmam pagamento', () => {
  const account = normalizeAccount({
    ...bank,
    bankData: { overdraftContractedLimit: 99999, automaticallyInvestedBalance: 100 },
  });
  expect(account).toMatchObject({
    balanceCents: '12095',
    balanceDate: '2026-11-08',
    currency: 'BRL',
    type: 'BANK',
  });
  const value = normalizeTransaction(entry, bank);
  expect(value).toMatchObject({
    externalId: entry.id,
    sourceDateRaw: entry.date,
    dateSemantic: 'INSTANT',
    instant: '2026-11-09T01:00:00.000Z',
    civilDate: '2026-11-08',
    cents: '1490',
    originalCents: '-1490',
    direction: 'OUT',
    status: 'POSTED',
    economicType: 'UNCLASSIFIED',
  });
  expect(value).not.toHaveProperty('payerId');
  expect(value).not.toHaveProperty('confirmedAt');
  expect(
    normalizeTransaction({ ...entry, date: '2026-11-09', status: 'PENDING' }, bank),
  ).toMatchObject({
    civilDate: '2026-11-09',
    instant: null,
    dateSemantic: 'CIVIL',
    status: 'PENDING',
  });
});

test('US-04-02: cartão usa convenção própria, moeda estrangeira fica pendente sem conversão informada', () => {
  const card = { ...bank, type: 'CREDIT', subtype: 'CREDIT_CARD' };
  expect(normalizeAccount(card).balanceCents).toBeNull();
  expect(normalizeTransaction({ ...entry, amount: '14.90' }, card)).toMatchObject({
    direction: 'OUT',
    cents: '1490',
    accountType: 'CREDIT_CARD',
  });
  expect(normalizeTransaction({ ...entry, type: 'CREDIT', amount: '-14.90' }, card)).toMatchObject({
    direction: 'IN',
    cents: '1490',
  });
  expect(
    normalizeTransaction({ ...entry, currencyCode: 'USD', amount: '-10' }, bank),
  ).toMatchObject({
    cents: null,
    originalCents: '-1000',
    originalCurrency: 'USD',
    currencyPending: true,
  });
  expect(
    normalizeTransaction(
      { ...entry, currencyCode: 'USD', amount: '-10', amountInAccountCurrency: '-56.43' },
      bank,
    ),
  ).toMatchObject({
    cents: '5643',
    originalCents: '-1000',
    originalCurrency: 'USD',
    currencyPending: false,
  });
  expect(
    normalizeTransaction({ ...entry, currencyCode: 'USD' }, { ...bank, currencyCode: 'USD' }).cents,
  ).toBeNull();
  expect(() => normalizeTransaction(entry, card)).toThrow();
  expect(() =>
    normalizeTransaction({ ...entry, accountId: '55555555-5555-4555-8555-555555555555' }, bank),
  ).toThrow();
});

test('US-04-02: fatura preserva vencimento civil, ausências e evidências sem inventar quitação', () => {
  expect(
    normalizeBill({
      id: 'fatura-sintetica',
      dueDate: '2026-11-10T00:00:00Z',
      totalAmount: '120.95',
      totalAmountCurrencyCode: 'BRL',
    }),
  ).toMatchObject({
    dueDate: '2026-11-10',
    dueDateRaw: '2026-11-10T00:00:00Z',
    closingDate: null,
    totalCents: '12095',
    payments: null,
    financeCharges: null,
    minimumPaymentCents: null,
  });
  expect(
    normalizeBill({
      id: 'fatura-sintetica',
      dueDate: '2026-11-10',
      totalAmount: '10',
      totalAmountCurrencyCode: 'USD',
      payments: [],
      financeCharges: [],
    }),
  ).toMatchObject({
    totalCents: null,
    originalTotalCents: '1000',
    currency: 'USD',
    payments: [],
    financeCharges: [],
  });
});

test('US-04-02: campos financeiros essenciais inválidos são recusados, nunca viram zero', () => {
  for (const amount of [
    '14.901',
    'NaN',
    'Infinity',
    '999999999999999999999999',
    '1e999',
    null,
    undefined,
  ])
    expect(() => normalizeTransaction({ ...entry, amount }, bank)).toThrow();
  expect(normalizeTransaction({ ...entry, amount: '-1.2e1' }, bank).cents).toBe('1200');
  for (const patch of [
    { date: '2026-02-30' },
    { type: null },
    { status: 'UNKNOWN' },
    { currencyCode: '' },
    { description: '' },
  ])
    expect(() => normalizeTransaction({ ...entry, ...patch }, bank)).toThrow();
  expect(() =>
    normalizeBill({ id: 'x', dueDate: 'invalid', totalAmount: 10, totalAmountCurrencyCode: 'BRL' }),
  ).toThrow();
  expect(normalizeAccount({ ...bank, balance: undefined, updatedAt: undefined })).toMatchObject({
    balanceCents: null,
    balanceDate: null,
  });
  expect(() => normalizeAccount({ ...bank, balance: 'inválido' })).toThrow();
  expect(() => normalizeAccount({ ...bank, type: 'CREDIT', subtype: 'OUTRO' })).toThrow();
  expect(() =>
    normalizeTransaction({ ...entry, amountInAccountCurrency: '12', currencyCode: 'USD' }, bank),
  ).toThrow();
  expect(normalizeTransaction({ ...entry, amount: '0' }, bank).cents).toBe('0');
  expect(normalizeTransaction({ ...entry, amount: '15', type: 'CREDIT' }, bank)).toMatchObject({
    direction: 'IN',
    cents: '1500',
  });
  expect(normalizeAccount({ ...bank, currencyCode: 'USD' }).balanceCents).toBeNull();
  expect(
    normalizeBill({
      id: 'fatura-completa',
      dueDate: '2026-11-10',
      billClosingDate: '2026-11-01T00:00:00Z',
      totalAmount: '10',
      totalAmountCurrencyCode: 'BRL',
      minimumPaymentAmount: '2',
      financeCharges: [{ id: 'iof', type: 'IOF', amount: '0.12', currencyCode: 'BRL' }],
      payments: [
        {
          id: 'pagamento-banco',
          valueType: 'FULL_PAYMENT',
          paymentDate: '2026-11-10',
          amount: '10',
          currencyCode: 'BRL',
        },
      ],
    }),
  ).toMatchObject({
    closingDate: '2026-11-01',
    minimumPaymentCents: '200',
    financeCharges: [{ cents: '12' }],
    payments: [{ cents: '1000', date: '2026-11-10', mode: null }],
  });
});
