import { expect, test } from 'vitest';
import {
  bankReconciliationReversalPayloadSchema,
  bankReconciliationReversalPreviewSchema,
} from '@/domain/bank-reconciliation-reversal';

const id = (suffix: number) => 'b6000000-0000-4000-8000-' + String(suffix).padStart(12, '0');
const payload = {
  paymentId: id(1),
  paymentVersion: 7,
  postingDate: '2055-05-02',
  allocations: [{ obligationId: id(2), cents: '15000' }],
};
const affected = {
  obligationId: id(2),
  description: 'Primeira obrigação sintética',
  appliedBeforeCents: '40000',
  unappliedCents: '15000',
  appliedAfterCents: '25000',
  remainingCents: '15000',
  reportAction: 'RELEASED',
};
const retained = {
  obligationId: id(3),
  description: 'Segunda obrigação sintética',
  appliedBeforeCents: '40000',
  unappliedCents: '0',
  appliedAfterCents: '40000',
  remainingCents: '0',
  reportAction: 'RETAINED',
};
const preview = {
  payload,
  paidOn: '2055-04-16',
  previousPostingDate: '2055-04-16',
  sourceNeedsReview: true,
  previousPeriodClosed: true,
  resultPaymentVersion: 9,
  resultStatus: 'CONFIRMED',
  members: [id(4), id(5)],
  amountCents: '80000',
  pendingBeforeCents: '0',
  pendingAfterCents: '15000',
  creditsBefore: ['40000', '-40000'],
  creditsAfter: ['32500', '-32500'],
  creditsDelta: ['-7500', '7500'],
  allocations: [affected, retained],
};

test('exige montante explícito e uma escolha por obrigação', () => {
  expect(bankReconciliationReversalPayloadSchema.parse(payload)).toEqual(payload);
  expect(
    bankReconciliationReversalPayloadSchema.safeParse({
      ...payload,
      allocations: [{ ...payload.allocations[0], cents: '1.50' }],
    }).success,
  ).toBe(false);
  expect(
    bankReconciliationReversalPayloadSchema.safeParse({
      ...payload,
      allocations: [payload.allocations[0], payload.allocations[0]],
    }).success,
  ).toBe(false);
});

test('estorno parcial preserva a origem, o outro rateio e o acerto bilateral', () => {
  expect(bankReconciliationReversalPreviewSchema.parse(preview)).toEqual(preview);
  for (const invalid of [
    { ...preview, pendingAfterCents: '14999' },
    { ...preview, creditsDelta: ['-7501', '7501'] },
    { ...preview, allocations: [{ ...affected, appliedAfterCents: '25001' }, retained] },
    { ...preview, allocations: [{ ...affected, reportAction: 'RETAINED' }, retained] },
  ]) {
    expect(bankReconciliationReversalPreviewSchema.safeParse(invalid).success).toBe(false);
  }
});

test('a prévia preserva origem em espécie no histórico de reversão', () => {
  const cash = { ...preview, accountType: 'CASH' };
  expect(bankReconciliationReversalPreviewSchema.parse(cash)).toEqual(cash);
});

test('reversão total zera o crédito ativo, libera a origem inteira e avança só uma versão', () => {
  const full = {
    ...preview,
    payload: {
      ...payload,
      allocations: [
        { obligationId: affected.obligationId, cents: '40000' },
        { obligationId: retained.obligationId, cents: '40000' },
      ],
    },
    resultPaymentVersion: 8,
    resultStatus: 'REVERSED',
    pendingAfterCents: '80000',
    creditsAfter: ['0', '0'],
    creditsDelta: ['-40000', '40000'],
    allocations: [affected, retained].map((row) => ({
      ...row,
      unappliedCents: '40000',
      appliedAfterCents: '0',
      remainingCents: '40000',
      reportAction: 'RELEASED',
    })),
  };
  expect(bankReconciliationReversalPreviewSchema.parse(full)).toEqual(full);
  expect(
    bankReconciliationReversalPreviewSchema.safeParse({
      ...full,
      resultPaymentVersion: 9,
    }).success,
  ).toBe(false);
});
