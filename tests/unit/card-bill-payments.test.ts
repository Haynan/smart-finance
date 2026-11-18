import { describe, expect, it, vi } from 'vitest';
import { previewCardBillPayment, recordCardBillPayment } from '@/app/app/contas/faturas/actions';
import { reversalPreviewSchema } from '@/domain/money/payments';
import { readCardBillPaymentDetail } from '@/server/card-bill-payments';
import {
  cardBillPaymentCommandSchema,
  cardBillPaymentPayloadSchema,
  cardBillPaymentPreviewSchema,
} from '@/domain/money/card-bill-payments';

const mocks = vi.hoisted(() => ({ requireAccess: vi.fn(), rpc: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.requireAccess }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('server-only', () => ({}));

const id = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
const itemId = id('4');
const date = '2058-12-07';
const payload = {
  operation: 'RECORD',
  billId: id('1'),
  billVersion: 2,
  transferId: id('2'),
  transferVersion: 3,
  paymentId: null,
  paymentVersion: 0,
  postingDate: date,
  confirmed: true,
  contributions: ['10000', '0'],
  distribution: { mode: 'PROPORTIONAL', targets: [] },
};
const outgoing = {
  id: id('3'),
  version: 3,
  accountId: id('7'),
  accountType: 'BANK',
  source: 'CSV',
  status: 'POSTED',
  date,
  cents: '10000',
};
const allocation = {
  itemId,
  obligationId: id('6'),
  obligationVersion: 1,
  cents: '5000',
  approved: ['0', '10000'],
  fundedBefore: ['0', '0'],
  preserved: ['0', '0'],
  additional: ['0', '5000'],
  financed: ['0', '5000'],
};
const gap = { itemId: null, cents: '5000', reason: 'COVERAGE_GAP' };
const balances = { paidCents: '0', reservedCents: '0', openCents: '20000' };
const preview = {
  ...payload,
  contextBefore: null,
  transactionId: outgoing.id,
  transactionVersion: outgoing.version,
  incomingId: null,
  paidOn: date,
  amountCents: '10000',
  members: [id('8'), id('9')],
  evidence: {
    accountType: 'BANK',
    outgoing,
    incoming: null,
    proofIds: [outgoing.id],
    confirmable: true,
  },
  allocationBasis: [{ itemId, capacityCents: '10000', usedCents: '0' }],
  allocations: [allocation],
  pendingTargets: [gap],
  appliedContributions: ['5000', '0'],
  pendingContributions: ['5000', '0'],
  responsibility: ['0', '5000'],
  credits: ['5000', '-5000'],
  before: balances,
  after: { ...balances, paidCents: '10000', openCents: '10000' },
};
const explicit = (targets: { itemId: string | null; cents: string }[]) => ({
  mode: 'EXPLICIT',
  targets,
});

describe('contrato de pagamentos da fatura', () => {
  it('a prévia exclui somente a parcela emprestada que fecha entre aportes e responsabilidades', () => {
    const funding = { contributions: ['2500', '0'], responsibility: ['0', '2500'] };
    const financed = { ...preview, funding, credits: ['2500', '-2500'] };
    expect(cardBillPaymentPreviewSchema.parse(financed)).toEqual(financed);
    expect(
      cardBillPaymentPreviewSchema.safeParse({
        ...financed,
        funding: { ...funding, responsibility: ['0', '2501'] },
      }).success,
    ).toBe(false);
  });

  it('conserva o desembolso, o financiamento conhecido e a parte pendente da mesma saída', () => {
    expect(cardBillPaymentPreviewSchema.parse(preview)).toEqual(preview);
    expect(
      cardBillPaymentPreviewSchema.parse({
        ...preview,
        allocations: [],
        pendingTargets: [{ ...gap, cents: '10000' }],
        appliedContributions: ['0', '0'],
        pendingContributions: ['10000', '0'],
        responsibility: ['0', '0'],
        credits: ['0', '0'],
      }).allocations,
    ).toEqual([]);
  });

  it.each([
    { paymentId: id('b') },
    { paymentVersion: 1 },
    { operation: 'REVIEW_PENDING' },
    { distribution: { mode: 'PROPORTIONAL', targets: [{ itemId, cents: '10000' }] } },
    {
      distribution: explicit([
        { itemId, cents: '5000' },
        { itemId, cents: '5000' },
      ]),
    },
    { distribution: explicit([{ itemId: null, cents: '0' }]) },
    { contributions: ['0', '0'] },
    { contributions: ['123000000000000', '999999999999999'] },
  ])('rejeita entrada incoerente antes da RPC (%j)', (patch) => {
    expect(cardBillPaymentPayloadSchema.safeParse({ ...payload, ...patch }).success).toBe(false);
  });

  it('aceita distribuição explícita e exige pagamento confirmado para resolver pendência', () => {
    const pending = {
      ...payload,
      operation: 'REVIEW_PENDING',
      paymentId: id('b'),
      paymentVersion: 2,
      distribution: explicit([{ itemId, cents: '5000' }]),
    };
    expect(cardBillPaymentPayloadSchema.safeParse(pending).success).toBe(true);
    expect(cardBillPaymentPayloadSchema.safeParse({ ...pending, confirmed: false }).success).toBe(
      false,
    );
    expect(
      cardBillPaymentPayloadSchema.safeParse({ ...pending, distribution: payload.distribution })
        .success,
    ).toBe(false);
  });

  it.each([
    { amountCents: '10001' },
    { transactionVersion: 4 },
    { incomingId: id('a') },
    { evidence: { ...preview.evidence, confirmable: false } },
    { paidOn: '2058-12-08' },
    { members: [id('8'), id('8')] },
    { allocations: [{ ...allocation, financed: ['1', '4999'] }] },
    { pendingTargets: [{ ...gap, cents: '4999' }] },
    { pendingContributions: ['4999', '1'] },
    { responsibility: ['5000', '0'], credits: ['0', '0'] },
    { credits: ['4999', '-4999'] },
  ])('rejeita prévia que diverge da evidência ou do acerto (%j)', (patch) => {
    expect(cardBillPaymentPreviewSchema.safeParse({ ...preview, ...patch }).success).toBe(false);
  });

  it('confirma apenas a carga que foi revisada, com a versão e a chave da tentativa', () => {
    const command = {
      payload,
      preview,
      expectedVersion: 0,
      idempotencyKey: id('e'),
      reason: 'Conferência sintética do pagamento',
    };
    expect(cardBillPaymentCommandSchema.parse(command)).toEqual(command);
    expect(cardBillPaymentCommandSchema.safeParse({ ...command, expectedVersion: 1 }).success).toBe(
      false,
    );
    expect(
      cardBillPaymentCommandSchema.safeParse({
        ...command,
        payload: { ...payload, billId: id('b') },
      }).success,
    ).toBe(false);
  });
});

it('prévia e registro usam sessão humana, versão do pagamento e snapshot integral', async () => {
  const correlationId = id('e');
  const newId = id('f');
  const response = (data: unknown, version = 1) => ({
    error: null,
    data: { ok: true, data, version, correlationId },
  });
  mocks.requireAccess.mockResolvedValue({
    client: { rpc: mocks.rpc },
    membership: {
      shared_policy_accepted_at: '2058-11-01',
      shared_policy_version: 'v1',
      accepted_policy_version: 'v1',
    },
  });
  const withBasis = { ...preview, basisCode: 'FROZEN' };
  mocks.rpc
    .mockResolvedValueOnce(response(withBasis))
    .mockResolvedValueOnce(response({ id: newId }));
  expect(await previewCardBillPayment(payload)).toMatchObject({ ok: true, data: withBasis });
  const reason = 'Conferência de saída sintética';
  expect(
    await recordCardBillPayment({
      payload,
      preview: withBasis,
      expectedVersion: 0,
      idempotencyKey: correlationId,
      reason,
    }),
  ).toMatchObject({ ok: true, data: { id: newId } });
  expect(mocks.rpc.mock.calls).toEqual([
    ['preview_card_bill_payment', { p_payload: payload }],
    [
      'record_card_bill_payment',
      {
        p_payload: payload,
        p_preview: withBasis,
        p_version: 0,
        p_key: correlationId,
        p_reason: reason,
      },
    ],
  ]);

  mocks.rpc.mockResolvedValueOnce(response({ ...withBasis, billVersion: 3 }));
  expect(await previewCardBillPayment(payload)).toMatchObject({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
  });
  mocks.requireAccess.mockRejectedValueOnce(new Error('MFA_REQUIRED'));
  expect(await previewCardBillPayment(payload)).toMatchObject({ ok: false, code: 'MFA_REQUIRED' });
  expect(mocks.rpc).toHaveBeenCalledTimes(3);
  expect(mocks.revalidatePath).toHaveBeenCalledWith(`/app/contas/faturas/${payload.billId}`);
});

it('mantém a referência à fatura e o saldo pendente na prévia de reversão', () => {
  const reversing = {
    id: id('e'),
    date,
    version: 2,
    status: 'CONFIRMED',
    members: preview.members,
    confirmedDelta: ['-5000', '5000'],
    provisionalDelta: ['0', '0'],
    cardBillId: payload.billId,
    transferId: payload.transferId,
    pendingContributions: preview.pendingContributions,
  };
  expect(reversalPreviewSchema.parse(reversing)).toEqual(reversing);
});

it('mantém a geração aprovada e apresenta como pendente a parte provisória deslocada pelo estorno', async () => {
  const original = { ...preview, confirmed: false };
  const from = vi.fn((table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      maybeSingle: async () => ({
        data:
          table === 'payment_provisional_credits_read'
            ? { pending_contributions: ['10000', '0'], credits: ['0', '0'], funding: null }
            : { snapshot: original },
        error: null,
      }),
      range: async () => ({
        data:
          table === 'payment_allocations_read'
            ? [{ card_bill_item_id: itemId, financed_a: '0', financed_b: '0', cents: '5000' }]
            : [],
        error: null,
      }),
    };
    return query;
  });
  const result = await readCardBillPaymentDetail({ from } as never, id('b'), {
    id: id('f'),
    status: 'PROVISIONAL',
    version: 1,
    amount: '10000',
    posting_date: date,
    transaction_id: preview.transactionId,
  });
  expect(result).toMatchObject({
    snapshot: original,
    pendingContributions: ['10000', '0'],
    breakdown: { allocations: [], credits: ['0', '0'] },
  });
});
