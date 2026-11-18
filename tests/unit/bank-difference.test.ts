import { expect, test } from 'vitest';
import {
  bankDifferenceSchema,
  bankDifferencePayloadSchema,
  bankDifferencePreviewSchema,
} from '@/domain/bank-difference';

const id = (suffix: number) => 'b3000000-0000-4000-8000-' + String(suffix).padStart(12, '0');
const selection = {
  paymentId: id(1),
  paymentVersion: 1,
  obligationId: id(2),
  obligationVersion: 2,
  explanationVersion: 0,
};
const period = '2055-05-01';
const members = [id(3), id(4)];
const before = {
  ...selection,
  description: 'Financiamento sintético',
  period,
  members,
  originalCents: '250000',
  regularCents: '250000',
  adjustedDueCents: '250000',
  confirmedCents: '250000',
  remainingCents: '0',
  pendingMovementCents: '18000',
  differenceCents: '0',
  unexplainedCents: null,
  avoidableCents: '0',
  status: 'UNEXPLAINED',
  recurrence: { id: id(5), version: 1, nextPeriod: '2055-06-01' },
};
const fee = {
  kind: 'LATE_FEE',
  reason: 'Encargo comprovado na ocorrência sintética',
  signedCents: '5500',
  policy: { mode: 'PERSONAL_A' },
  categoryId: null,
  avoidable: true,
};
const terms = { period: '2055-06-01', version: 1, customAmounts: null };
const explained = {
  ...selection,
  decision: 'EXPLAIN',
  regularCents: '262500',
  future: terms,
  adjustments: [fee],
  applyPendingCents: '18000',
  settle: true,
};
const after = {
  ...before,
  regularCents: '262500',
  adjustedDueCents: '268000',
  confirmedCents: '268000',
  pendingMovementCents: '0',
  differenceCents: '5500',
  unexplainedCents: '0',
  avoidableCents: '5500',
  status: 'COMPLETE',
};
const revised = {
  payload: {
    id: id(5),
    period: terms.period,
    kind: 'AMOUNT',
    cents: '262500',
    customAmounts: null,
  },
  version: 1,
  currentRegularCents: '250000',
  until: null,
  occurrences: [],
};
const payment = {
  transactionId: id(6),
  transactionVersion: 1,
  paymentId: selection.paymentId,
  paymentVersion: selection.paymentVersion,
  paidOn: '2055-05-10',
  amountCents: '268000',
  members,
  contributions: ['268000', '0'],
  pendingCents: '0',
  pendingContributions: ['0', '0'],
  credits: ['78750', '-78750'],
  allocations: [
    {
      obligationId: selection.obligationId,
      obligationVersion: selection.obligationVersion,
      description: before.description,
      openBeforeCents: '268000',
      openAfterCents: '0',
      cents: '268000',
      financed: ['189250', '78750'],
      report: null,
    },
  ],
  proofStamp: 'a'.repeat(64),
};
const preview = {
  payload: explained,
  before,
  after,
  adjustments: [
    {
      kind: fee.kind,
      signedCents: fee.signedCents,
      shares: ['5500', '0'],
      avoidable: true,
      reason: fee.reason,
    },
  ],
  future: revised,
  newPayment: payment,
};

test('E02 conserva a previsão original, o regular futuro e o encargo pontual', () => {
  expect(bankDifferencePreviewSchema.parse(preview)).toEqual(preview);
  expect(
    bankDifferencePreviewSchema.safeParse({
      ...preview,
      after: { ...after, originalCents: '262500' },
    }).success,
  ).toBe(false);
  expect(
    bankDifferencePreviewSchema.safeParse({
      ...preview,
      future: { ...revised, payload: { ...revised.payload, cents: '268000' } },
    }).success,
  ).toBe(false);
});

test('o saldo de 120 menos 115 permanece cinco até aprovar desconto', () => {
  const current = {
    ...before,
    originalCents: '12000',
    regularCents: '12000',
    adjustedDueCents: '12000',
    confirmedCents: '11500',
    pendingMovementCents: '0',
    remainingCents: '500',
    differenceCents: '-500',
  };
  expect(bankDifferenceSchema.parse(current).remainingCents).toBe('500');
  expect(bankDifferenceSchema.safeParse({ ...current, remainingCents: '0' }).success).toBe(false);
  expect(bankDifferenceSchema.safeParse({ ...current, adjustedDueCents: 'inválido' }).success).toBe(
    false,
  );
  expect(
    bankDifferenceSchema.parse({
      ...current,
      adjustedDueCents: '11500',
      remainingCents: '0',
      unexplainedCents: '0',
      status: 'COMPLETE',
    }).regularCents,
  ).toBe('12000');
});

test('exige motivo, sinal e elegibilidade de custo evitável', () => {
  for (const invalid of [
    { ...fee, reason: '' },
    { ...fee, signedCents: '-5500' },
    { ...fee, kind: 'CONTRACT_INTEREST' },
    { ...fee, kind: 'DISCOUNT' },
  ]) {
    expect(
      bankDifferencePayloadSchema.safeParse({ ...explained, adjustments: [invalid] }).success,
    ).toBe(false);
  }
  expect(
    bankDifferencePayloadSchema.parse({
      ...explained,
      adjustments: [{ ...fee, kind: 'DISCOUNT', signedCents: '-500', avoidable: false }],
    }).adjustments[0]?.signedCents,
  ).toBe('-500');
});

test('a esclarecer guarda só a pendência e exige outra confirmação para aplicar excedente', () => {
  const pending = {
    ...selection,
    decision: 'NEEDS_REVIEW',
    regularCents: null,
    future: null,
    adjustments: [],
    applyPendingCents: '0',
    settle: false,
  };
  expect(bankDifferencePayloadSchema.parse(pending)).toEqual(pending);
  for (const invalid of [
    { ...pending, applyPendingCents: '18000' },
    { ...pending, settle: true },
    { ...pending, adjustments: [fee] },
  ]) {
    expect(bankDifferencePayloadSchema.safeParse(invalid).success).toBe(false);
  }
});

test('uma recorrência variável sem previsão original mantém o valor desconhecido', () => {
  const variable = {
    ...before,
    originalCents: null,
    recurrence: { ...before.recurrence, nextPeriod: null },
  };
  expect(bankDifferenceSchema.parse(variable)).toEqual(variable);
});

test('D pode chegar a zero após estorno confirmado, com previsão preservada', () => {
  const refunded = {
    ...before,
    adjustedDueCents: '0',
    remainingCents: '0',
    pendingMovementCents: '0',
    unexplainedCents: null,
  };
  expect(bankDifferenceSchema.parse(refunded)).toEqual(refunded);
});
