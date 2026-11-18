import { describe, expect, it, vi } from 'vitest';
import {
  previewCardBillAdjustment,
  recordCardBillAdjustment,
} from '@/app/app/contas/faturas/actions';
import {
  cardBillAdjustmentCommandSchema,
  cardBillAdjustmentPayloadSchema,
  cardBillAdjustmentPreviewSchema,
} from '@/domain/card-bill-adjustments';

const mocks = vi.hoisted(() => ({ requireAccess: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.requireAccess }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

const id = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
const common = { billId: id('1'), billVersion: 2, postingDate: '2067-02-13' };
const original = { itemId: id('3'), cents: '2500' };
const refund = {
  ...common,
  kind: 'REFUND',
  itemId: null,
  transactionId: id('2'),
  transactionVersion: 1,
  originals: [original],
};
const fee = {
  ...common,
  kind: 'FEE',
  itemId: id('4'),
  categoryId: null,
  responsibility: { mode: 'PERSONAL_B' },
};
const carry = {
  ...common,
  kind: 'CARRY',
  itemId: null,
  priorBillId: id('5'),
  sourceItemId: original.itemId,
  cents: '2000',
};
const refundSlice = {
  itemId: original.itemId,
  obligationId: id('6'),
  amountCents: '2500',
  shares: ['-1500', '-1000'],
  components: [
    { componentId: id('b'), kind: 'BASE', cents: '-2500', shares: ['-1750', '-750'] },
    { componentId: id('c'), kind: 'FEE', cents: '-250', shares: ['0', '-250'] },
    { componentId: id('d'), kind: 'DISCOUNT', cents: '250', shares: ['250', '0'] },
  ],
  dueBefore: ['1100', '500'],
  dueAfter: ['0', '0'],
  creditReviewCents: '900',
};
const basis = { originVersion: 3, originalClosed: true, proof: ['referência sintética'] };
const refundPreview = {
  ...refund,
  amountCents: '2500',
  basis,
  effect: {
    kind: 'REFUND',
    originals: [refundSlice],
    unpaidReductionCents: '1600',
    creditReviewCents: '900',
  },
};
const feePreview = {
  ...fee,
  amountCents: '1000',
  basis,
  effect: {
    kind: 'FEE',
    itemId: fee.itemId,
    obligationId: null,
    shares: ['0', '1000'],
    reused: false,
  },
};
const carryPreview = {
  ...carry,
  amountCents: '2000',
  basis,
  effect: {
    kind: 'CARRY',
    priorBillId: carry.priorBillId,
    sourceItemId: carry.sourceItemId,
    originItemId: original.itemId,
    obligationId: refundSlice.obligationId,
    carriedCents: '2000',
    eligibleCents: '3000',
  },
};

describe('ajustes do cartão', () => {
  it.each([refundPreview, feePreview, carryPreview])(
    'carrega o efeito e conserva a prova da prévia $kind',
    (preview) => {
      expect(cardBillAdjustmentPreviewSchema.parse(preview)).toEqual(preview);
    },
  );

  it.each([
    { ...refund, originals: [] },
    { ...refund, originals: [original, original] },
    { ...carry, priorBillId: common.billId },
    { ...carry, cents: '0' },
    { ...fee, postingDate: '2067-02-30' },
  ])('rejeita origens, centavos ou período sem dados válidos (%j)', (value) => {
    expect(cardBillAdjustmentPayloadSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    { ...refundPreview, amountCents: '2400' },
    { ...refundPreview, effect: { ...refundPreview.effect, unpaidReductionCents: '1599' } },
    { ...refundPreview, effect: { ...refundPreview.effect, creditReviewCents: '999' } },
    {
      ...refundPreview,
      effect: {
        ...refundPreview.effect,
        originals: [{ ...refundSlice, shares: ['-1501', '-999'] }],
      },
    },
    {
      ...refundPreview,
      effect: { ...refundPreview.effect, originals: [{ ...refundSlice, itemId: id('a') }] },
    },
    {
      ...refundPreview,
      effect: {
        ...refundPreview.effect,
        originals: [
          { ...refundSlice, components: [{ ...refundSlice.components[0], cents: '-2501' }] },
        ],
      },
    },
    { ...feePreview, effect: { ...feePreview.effect, shares: ['0', '999'] } },
    { ...carryPreview, effect: { ...carryPreview.effect, sourceItemId: id('b') } },
  ])('recusa efeito inconsistente entre compra, centavos e lançamento (%j)', (value) => {
    expect(cardBillAdjustmentPreviewSchema.safeParse(value).success).toBe(false);
  });

  it('preserva o saldo bruto transportado e os centavos elegíveis após estorno', () => {
    const both = { ...carryPreview, effect: { ...carryPreview.effect, eligibleCents: '1700' } };
    expect(cardBillAdjustmentPreviewSchema.parse(both)).toEqual(both);
  });

  it('só confirma a versão e carga examinadas por quem fez a prévia', () => {
    const command = {
      payload: refund,
      preview: refundPreview,
      expectedVersion: 2,
      idempotencyKey: id('e'),
      reason: 'Confirmar cenário sintético',
    };
    expect(cardBillAdjustmentCommandSchema.parse(command)).toEqual(command);
    expect(
      cardBillAdjustmentCommandSchema.safeParse({ ...command, expectedVersion: 3 }).success,
    ).toBe(false);
    expect(
      cardBillAdjustmentCommandSchema.safeParse({
        ...command,
        payload: { ...refund, transactionVersion: 2 },
      }).success,
    ).toBe(false);
  });
});

it('registra estorno no aberto com referência de fatura fechada e preserva a prova SQL', async () => {
  const key = id('e');
  const eventId = id('f');
  const receipt = (data: unknown, version = 2) => ({
    error: null,
    data: { ok: true, data, version, correlationId: key },
  });
  mocks.requireAccess.mockResolvedValue({
    client: { rpc: mocks.rpc },
    membership: {
      shared_policy_accepted_at: 'hoje',
      shared_policy_version: 'v1',
      accepted_policy_version: 'v1',
    },
  });
  mocks.rpc
    .mockResolvedValueOnce(receipt(refundPreview))
    .mockResolvedValueOnce(receipt({ id: eventId }));
  expect(await previewCardBillAdjustment(refund)).toMatchObject({ ok: true, data: refundPreview });
  const reason = 'Conferir estorno em período aberto';
  expect(
    await recordCardBillAdjustment({
      payload: refund,
      preview: refundPreview,
      expectedVersion: 2,
      idempotencyKey: key,
      reason,
    }),
  ).toMatchObject({ ok: true, data: { id: eventId } });
  expect(mocks.rpc.mock.calls).toEqual([
    ['preview_card_bill_adjustment', { p_payload: refund }],
    [
      'record_card_bill_adjustment',
      { p_payload: refund, p_preview: refundPreview, p_version: 2, p_key: key, p_reason: reason },
    ],
  ]);
  expect(mocks.revalidatePath).toHaveBeenCalledWith(`/app/contas/faturas/${common.billId}`);
});
