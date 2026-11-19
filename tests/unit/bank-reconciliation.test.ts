import { expect, test } from 'vitest';
import {
  bankReconciliationPayloadSchema,
  bankReconciliationPreviewSchema,
} from '@/domain/bank-reconciliation';

const transactionId = 'b1000000-0000-4000-8000-000000000121';
const obligationA = 'b1000000-0000-4000-8000-000000000122';
const obligationB = 'b1000000-0000-4000-8000-000000000123';
const memberA = 'b1000000-0000-4000-8000-000000000124';
const memberB = 'b1000000-0000-4000-8000-000000000125';
const occurrence = 'b1000000-0000-4000-8000-000000000126';
const first = {
  obligationId: obligationA,
  obligationVersion: 2,
  cents: '40000',
  reportVersion: 3,
};
const second = { ...first, obligationId: obligationB, reportVersion: null };
const payload = {
  transactionId,
  transactionVersion: 5,
  contributions: ['50000', '40000'],
  allocations: [first, second],
};
const line = {
  obligationId: obligationA,
  obligationVersion: 2,
  description: 'Obrigação sintética',
  openBeforeCents: '40000',
  openAfterCents: '0',
  cents: '40000',
  financed: ['20000', '20000'],
  report: { occurrenceId: occurrence, version: 3, paidOn: '2055-05-15', cents: '40000' },
};
const preview = {
  transactionId,
  transactionVersion: 5,
  paymentId: null,
  paymentVersion: 0,
  paidOn: '2055-05-15',
  amountCents: '90000',
  members: [memberA, memberB],
  contributions: ['50000', '40000'],
  pendingCents: '10000',
  pendingContributions: ['5556', '4444'],
  credits: ['4444', '-4444'],
  allocations: [line, { ...line, obligationId: obligationB, report: null }],
  proofStamp: 'f'.repeat(64),
};

test('exige escolhas distintas, centavos integrais e versão explícita do informe', () => {
  expect(bankReconciliationPayloadSchema.parse(payload)).toEqual(payload);
  expect(
    bankReconciliationPayloadSchema.safeParse({ ...payload, allocations: [first, first] }).success,
  ).toBe(false);
  expect(
    bankReconciliationPayloadSchema.safeParse({
      ...payload,
      allocations: [{ ...first, reportVersion: 0 }],
    }).success,
  ).toBe(false);
  expect(
    bankReconciliationPayloadSchema.safeParse({
      ...payload,
      allocations: [{ ...first, cents: '4.00' }],
    }).success,
  ).toBe(false);
});

test('conserva duas alocações no mesmo movimento e mantém o excedente fora do crédito', () => {
  expect(bankReconciliationPreviewSchema.parse(preview)).toEqual(preview);
  expect(
    bankReconciliationPreviewSchema.safeParse({ ...preview, pendingCents: '9999' }).success,
  ).toBe(false);
  expect(
    bankReconciliationPreviewSchema.safeParse({ ...preview, credits: ['10000', '-10000'] }).success,
  ).toBe(false);
  expect(
    bankReconciliationPreviewSchema.safeParse({
      ...preview,
      pendingContributions: ['5000', '5000'],
    }).success,
  ).toBe(false);
});

test('parte de R$ 250 deixa R$ 150 em aberto sem presumir desconto', () => {
  const partial = {
    ...preview,
    amountCents: '25000',
    contributions: ['25000', '0'],
    pendingCents: '0',
    pendingContributions: ['0', '0'],
    credits: ['12500', '-12500'],
    allocations: [
      {
        ...line,
        cents: '25000',
        financed: ['12500', '12500'],
        openAfterCents: '15000',
        report: null,
      },
    ],
  };
  expect(bankReconciliationPreviewSchema.parse(partial)).toEqual(partial);
  expect(
    bankReconciliationPreviewSchema.safeParse({
      ...partial,
      allocations: [{ ...partial.allocations[0], openAfterCents: '0' }],
    }).success,
  ).toBe(false);
  expect(
    bankReconciliationPreviewSchema.safeParse({ ...partial, amountCents: 'valor inválido' })
      .success,
  ).toBe(false);
});

test('US-08-05: reaplicação conserva liquidação e lançamento em datas distintas', () => {
  const reapplied = {
    ...preview,
    paymentId: 'b1000000-0000-4000-8000-000000000127',
    paymentVersion: 2,
    postingDate: '2055-06-04',
  };
  expect(bankReconciliationPreviewSchema.parse(reapplied)).toEqual(reapplied);
  expect(
    bankReconciliationPreviewSchema.safeParse({ ...reapplied, postingDate: '2055-05-14' }).success,
  ).toBe(false);
  expect(bankReconciliationPreviewSchema.parse(preview)).toEqual(preview);
});

test('espécie exige intenção explícita na promoção e conserva o formato anterior para banco', () => {
  const approved = { ...preview, accountType: 'CASH', confirmCash: true };
  expect(bankReconciliationPayloadSchema.parse({ ...payload, confirmCash: true })).toEqual({
    ...payload,
    confirmCash: true,
  });
  expect(bankReconciliationPreviewSchema.parse(approved)).toEqual(approved);
  expect(
    bankReconciliationPreviewSchema.safeParse({
      ...approved,
      accountType: undefined,
    }).success,
  ).toBe(false);
  expect(bankReconciliationPreviewSchema.parse(preview)).toEqual(preview);
});
