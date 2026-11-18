import Decimal from 'decimal.js';
import { z } from 'zod';
import { civilDate } from './dates/civil';
import { sourceDate } from './dates/calendar';
import { centsValue, MAX_CENTS } from './money/amount';

const Money = Decimal.clone({ precision: 40 });
const decimal = z.union([z.string().max(80), z.number().finite()]).transform((raw, ctx) => {
  const text = String(raw);
  if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) {
    ctx.addIssue({ code: 'custom', message: 'Valor decimal inválido.' });
    return z.NEVER;
  }
  const value = new Money(text);
  const cents = value.times(100);
  if (!cents.isInteger() || cents.abs().greaterThan(MAX_CENTS.toString())) {
    ctx.addIssue({ code: 'custom', message: 'Valor ou precisão fora do limite.' });
    return z.NEVER;
  }
  return value.toFixed();
});
const identifier = z.string().min(1).max(200);
const currency = z.string().regex(/^[A-Z]{3}$/);
const instant = z.iso.datetime({ offset: true });
const date = z.union([civilDate, instant]);
const optionalDate = date.nullable().default(null);
const optionalDecimal = decimal.nullable().default(null);
export const providerAccountSchema = z
  .object({
    id: z.uuid(),
    itemId: z.uuid(),
    name: z.string().min(1).max(200).nullable().default(null),
    type: z.enum(['BANK', 'CREDIT']),
    subtype: z.string().nullable().default(null),
    currencyCode: currency,
    balance: optionalDecimal,
    updatedAt: instant.nullable().default(null),
    creditData: z
      .object({
        balanceDueDate: optionalDate,
        balanceCloseDate: optionalDate,
        availableCreditLimit: optionalDecimal,
        creditLimit: optionalDecimal,
      })
      .nullable()
      .default(null),
  })
  .refine((account) => account.type !== 'CREDIT' || account.subtype === 'CREDIT_CARD', {
    message: 'Subtipo de cartão não suportado.',
  });
export const providerTransactionSchema = z.object({
  id: identifier,
  accountId: z.uuid(),
  description: z.string().trim().min(1).max(1000),
  amount: decimal,
  currencyCode: currency,
  amountInAccountCurrency: optionalDecimal,
  date,
  type: z.enum(['DEBIT', 'CREDIT']),
  status: z.enum(['PENDING', 'POSTED']),
  updatedAt: instant.nullable().default(null),
  providerId: identifier.nullable().default(null),
  providerCode: identifier.nullable().default(null),
  operationType: z.string().max(120).nullable().default(null),
  creditCardMetadata: z
    .object({
      billId: identifier.nullable().default(null),
      installmentNumber: z.number().int().positive().nullable().default(null),
      totalInstallments: z.number().int().positive().nullable().default(null),
      totalAmount: optionalDecimal,
      purchaseDate: optionalDate,
      billPostDate: civilDate.nullable().default(null),
    })
    .nullable()
    .default(null),
});
export const providerBillSchema = z.object({
  id: identifier,
  dueDate: optionalDate,
  billClosingDate: optionalDate,
  totalAmount: optionalDecimal,
  totalAmountCurrencyCode: currency,
  minimumPaymentAmount: optionalDecimal,
  allowsInstallments: z.boolean().nullable().default(null),
  financeCharges: z
    .array(
      z.object({
        id: identifier,
        type: z.string().min(1).max(120),
        amount: decimal,
        currencyCode: currency,
      }),
    )
    .nullable()
    .default(null),
  payments: z
    .array(
      z.object({
        id: identifier,
        valueType: z.string().min(1).max(120),
        paymentDate: date,
        amount: decimal,
        currencyCode: currency,
        paymentMode: z.string().max(120).nullable().default(null),
      }),
    )
    .nullable()
    .default(null),
});

function cents(decimal: string) {
  return centsValue(new Money(decimal).times(100).toFixed(0)).toString();
}
function transactionDate(raw: string) {
  return sourceDate(raw, civilDate.safeParse(raw).success ? 'civil' : 'instant');
}
// Vencimento/fechamento são campos civis de cobrança, mesmo quando codificados em ISO.
function billingDate(raw: string) {
  return civilDate.parse(date.parse(raw).slice(0, 10));
}

export function normalizeAccount(input: unknown) {
  const account = providerAccountSchema.parse(input);
  const knownBalance =
    account.type === 'BANK' &&
    account.currencyCode === 'BRL' &&
    account.balance !== null &&
    account.updatedAt !== null;
  return {
    externalId: account.id,
    itemId: account.itemId,
    name: account.name,
    type: account.type === 'BANK' ? ('BANK' as const) : ('CREDIT_CARD' as const),
    currency: account.currencyCode,
    balanceCents: knownBalance ? cents(account.balance!) : null,
    balanceDate: knownBalance ? sourceDate(account.updatedAt!, 'instant').civil : null,
    reportedBalanceCents: account.balance === null ? null : cents(account.balance),
    providerUpdatedAt: account.updatedAt,
  };
}

export function normalizeTransaction(
  input: unknown,
  accountInput: unknown,
  counterpartyKey: string | null = null,
) {
  const entry = providerTransactionSchema.parse(input);
  const account = providerAccountSchema.parse(accountInput);
  if (entry.accountId !== account.id) throw new RangeError('Conta externa divergente.');
  const original = cents(entry.amount);
  const direction = entry.type === 'DEBIT' ? ('OUT' as const) : ('IN' as const);
  const negative = new Money(entry.amount).isNegative() && original !== '0';
  const expectedNegative = account.type === 'BANK' ? direction === 'OUT' : direction === 'IN';
  if (original !== '0' && negative !== expectedNegative)
    throw new RangeError('Sinal incompatível com o tipo da conta.');
  const converted =
    account.currencyCode === 'BRL'
      ? entry.currencyCode === 'BRL'
        ? entry.amount
        : entry.amountInAccountCurrency
      : null;
  if (
    converted !== null &&
    new Money(converted).isNegative() !== negative &&
    cents(converted) !== '0'
  )
    throw new RangeError('Conversão com direção divergente.');
  const normalized = transactionDate(entry.date);
  return {
    externalId: entry.id,
    externalAccountId: entry.accountId,
    providerId: entry.providerId,
    providerCode: entry.providerCode,
    description: entry.description,
    providerUpdatedAt: entry.updatedAt,
    sourceDateRaw: normalized.raw,
    dateSemantic: normalized.semantic === 'civil' ? ('CIVIL' as const) : ('INSTANT' as const),
    civilDate: normalized.civil,
    instant: normalized.instant,
    originalCents: original,
    originalCurrency: entry.currencyCode,
    cents: converted === null ? null : cents(new Money(converted).abs().toFixed()),
    currencyPending: converted === null,
    direction,
    status: entry.status,
    economicType: 'UNCLASSIFIED' as const,
    counterpartyKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .parse(counterpartyKey),
    accountType: account.type === 'BANK' ? ('BANK' as const) : ('CREDIT_CARD' as const),
    operationType: entry.operationType,
    cardMetadata: entry.creditCardMetadata,
  };
}

export function normalizeBill(input: unknown) {
  const bill = providerBillSchema.parse(input);
  return {
    externalId: bill.id,
    dueDateRaw: bill.dueDate,
    dueDate: bill.dueDate === null ? null : billingDate(bill.dueDate),
    closingDateRaw: bill.billClosingDate,
    closingDate: bill.billClosingDate === null ? null : billingDate(bill.billClosingDate),
    totalCents:
      bill.totalAmountCurrencyCode === 'BRL' && bill.totalAmount !== null
        ? cents(bill.totalAmount)
        : null,
    originalTotalCents: bill.totalAmount === null ? null : cents(bill.totalAmount),
    currency: bill.totalAmountCurrencyCode,
    minimumPaymentCents:
      bill.minimumPaymentAmount === null ? null : cents(bill.minimumPaymentAmount),
    allowsInstallments: bill.allowsInstallments,
    financeCharges:
      bill.financeCharges?.map((charge) => ({
        id: charge.id,
        type: charge.type,
        cents: cents(charge.amount),
        currency: charge.currencyCode,
      })) ?? null,
    payments:
      bill.payments?.map((payment) => ({
        id: payment.id,
        type: payment.valueType,
        dateRaw: payment.paymentDate,
        date: billingDate(payment.paymentDate),
        cents: cents(payment.amount),
        currency: payment.currencyCode,
        mode: payment.paymentMode,
      })) ?? null,
  };
}
