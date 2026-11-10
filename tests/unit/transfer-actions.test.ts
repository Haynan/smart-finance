import { beforeEach, expect, test, vi } from 'vitest';
import {
  previewTransfer,
  saveTransfer,
  previewTransferReversal,
  reverseTransfer,
  reloadTransfer,
  searchTransferCandidates,
} from '@/app/app/lancamentos/transfer-actions';
import {
  transferPayload,
  transferPreview,
  transferReversalPreview,
  transferRecord,
  outgoingLeg,
  incomingLeg,
  transferId,
  transferOutId,
  transferInId,
  transferMemberA,
} from '../fixtures/transfers';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  rpc: vi.fn(),
  legs: vi.fn(),
  record: vi.fn(),
  candidates: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/transfers', () => ({
  readTransferLegs: mocks.legs,
  readTransferLink: mocks.record,
  readTransferCandidates: mocks.candidates,
}));
const response = (data: unknown) => ({
  error: null,
  data: { ok: true, data, version: 1, correlationId: transferId },
});
const client = { rpc: mocks.rpc };
const reason = 'Associar pontas sintéticas';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({
    client,
    membership: {
      household_id: transferMemberA,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
  });
});

test('prévia aceita data.version zero em envelopepositivo e usa JWT, sem alterar pagamento', async () => {
  mocks.rpc.mockResolvedValue(response(transferPreview));
  const result = await previewTransfer(transferPayload);
  expect(result).toMatchObject({
    ok: true,
    version: 1,
    data: { id: null, version: 0, state: 'LINKED' },
  });
  expect(mocks.rpc).toHaveBeenCalledWith('preview_transfer_link', { p_payload: transferPayload });
  expect(mocks.rpc.mock.calls.every(([name]) => !String(name).includes('payment'))).toBe(true);
});

test('gravação exige prévia exata, chave, motivo e versão; completar conserva mesmo ID', async () => {
  const input = {
    payload: transferPayload,
    preview: transferPreview,
    version: 0,
    key: transferId,
    reason,
  };
  expect((await saveTransfer({ ...input, version: 1 })).ok).toBe(false);
  expect((await previewTransfer({ ...transferPayload, householdId: transferMemberA })).ok).toBe(
    false,
  );
  expect(mocks.access).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValue(response({ id: transferId }));
  expect((await saveTransfer(input)).ok).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('save_transfer_link', {
    p_payload: transferPayload,
    p_preview: transferPreview,
    p_version: 0,
    p_key: transferId,
    p_reason: reason,
  });
  const payload = { ...transferPayload, id: transferId };
  const preview = { ...transferPreview, id: transferId, version: 1 };
  expect(
    await saveTransfer({ payload, preview, version: 1, key: transferId, reason }),
  ).toMatchObject({ ok: true, data: { id: transferId } });
  expect(mocks.rpc).toHaveBeenLastCalledWith(
    'save_transfer_link',
    expect.objectContaining({ p_version: 1, p_payload: payload }),
  );
});

test('reversão exige ID/versão e mantém apenas associação sem estorno de dinheiro', async () => {
  mocks.rpc.mockResolvedValue(response(transferReversalPreview));
  expect((await previewTransferReversal({ id: transferId, version: 1 })).ok).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('preview_transfer_reversal', {
    p_id: transferId,
    p_version: 1,
  });
  expect(
    (
      await reverseTransfer({
        id: transferId,
        version: 2,
        preview: transferReversalPreview,
        key: transferId,
        reason,
      })
    ).ok,
  ).toBe(false);
  mocks.rpc.mockResolvedValue(response({ id: transferId }));
  expect(
    (
      await reverseTransfer({
        id: transferId,
        version: 1,
        preview: transferReversalPreview,
        key: transferId,
        reason,
      })
    ).ok,
  ).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('reverse_transfer_link', {
    p_id: transferId,
    p_preview: transferReversalPreview,
    p_version: 1,
    p_key: transferId,
    p_reason: reason,
  });
});

test('recarga busca somente vínculo/IDs escolhidos na família e conserva ordem para o rascunho', async () => {
  mocks.legs.mockResolvedValue([outgoingLeg, incomingLeg]);
  mocks.record.mockResolvedValue(transferRecord);
  expect(
    await reloadTransfer({ id: transferId, transactionIds: [transferOutId, transferInId] }),
  ).toMatchObject({ ok: true, data: { record: transferRecord, legs: [outgoingLeg, incomingLeg] } });
  expect(mocks.legs).toHaveBeenCalledWith(client, transferMemberA, [transferOutId, transferInId]);
  expect(mocks.record).toHaveBeenCalledWith(client, transferMemberA, transferId);
  mocks.legs.mockResolvedValue(null);
  expect(
    await reloadTransfer({ id: transferId, transactionIds: [transferOutId, transferInId] }),
  ).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

test('busca paginada usa somente sessão e query validada sem propagar família do navegador', async () => {
  const query = {
    sourceId: transferOutId,
    kind: 'OWN_TRANSFER',
    search: '',
    accountId: null,
    period: null,
    page: 1,
  };
  mocks.candidates.mockResolvedValue({
    source: outgoingLeg,
    rows: [incomingLeg],
    count: 1,
    lastPage: 1,
  });
  expect((await searchTransferCandidates(query)).ok).toBe(true);
  expect(mocks.candidates).toHaveBeenCalledWith(client, transferMemberA, query);
  expect((await searchTransferCandidates({ ...query, householdId: transferMemberA })).ok).toBe(
    false,
  );
});

test.each(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])(
  'ações preservam código de recuperação %s sem acesso ao banco',
  async (code) => {
    mocks.access.mockRejectedValue(new Error(code));
    expect(await previewTransfer(transferPayload)).toMatchObject({ ok: false, code });
    expect(await reloadTransfer({ id: null, transactionIds: [transferOutId] })).toMatchObject({
      ok: false,
      code,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.legs).not.toHaveBeenCalled();
  },
);

test('aceite vencido e resposta inválida falham sem exposição de SQL/origem', async () => {
  mocks.access.mockResolvedValue({
    client,
    membership: {
      household_id: transferMemberA,
      shared_policy_accepted_at: null,
      accepted_policy_version: null,
      shared_policy_version: 'v1',
    },
  });
  expect(await previewTransfer(transferPayload)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.access.mockResolvedValue({
    client,
    membership: {
      household_id: transferMemberA,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
  });
  mocks.rpc.mockResolvedValue({ error: { message: 'SQL privado' }, data: null });
  const result = await previewTransfer(transferPayload);
  expect(result).toMatchObject({ ok: false, code: 'PROVIDER_UNAVAILABLE' });
  expect(JSON.stringify(result)).not.toContain('SQL privado');
});
