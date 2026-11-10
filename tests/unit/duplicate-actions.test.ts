import { beforeEach, expect, test, vi } from 'vitest';
import {
  previewDuplicateMerge,
  mergeDuplicates,
  markDuplicateDistinct,
  previewDuplicateMergeReversal,
  reverseDuplicateMerge,
  reloadDuplicate,
} from '@/app/app/lancamentos/duplicate-actions';
import {
  duplicatePair,
  duplicateMergePayload,
  duplicatePreview,
  duplicateReversal,
  duplicateCandidate,
  duplicateMergeRecord,
  duplicateId,
  mergeId,
  familyId,
} from '../fixtures/transaction-duplicates';
const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  rpc: vi.fn(),
  candidate: vi.fn(),
  merge: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/transaction-duplicates', () => ({
  readDuplicateCandidate: mocks.candidate,
  readDuplicateMerge: mocks.merge,
}));
const response = (data: unknown) => ({
  error: null,
  data: { ok: true, data, version: 1, correlationId: mergeId },
});
const envelope = { version: 1, key: mergeId, reason: 'Mesma origem conferida pelo casal' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({
    client: { rpc: mocks.rpc },
    membership: {
      household_id: familyId,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
  });
});
test('prévia e confirmação usam somente JWT e prévia exata sem comandar pagamentos', async () => {
  mocks.rpc.mockResolvedValue(response(duplicatePreview));
  expect(await previewDuplicateMerge(duplicateMergePayload)).toMatchObject({
    ok: true,
    data: duplicatePreview,
  });
  expect(mocks.rpc).toHaveBeenLastCalledWith('preview_duplicate_merge', {
    p_payload: duplicateMergePayload,
  });
  mocks.rpc.mockResolvedValue(response({ id: mergeId }));
  expect(
    (
      await mergeDuplicates({
        ...envelope,
        payload: duplicateMergePayload,
        preview: duplicatePreview,
      })
    ).ok,
  ).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('merge_duplicate_transactions', {
    p_payload: duplicateMergePayload,
    p_preview: duplicatePreview,
    p_version: 1,
    p_key: mergeId,
    p_reason: envelope.reason,
  });
  expect(mocks.rpc.mock.calls.every(([name]) => !String(name).includes('payment'))).toBe(true);
});
test('distinto guarda CAS físico+efetivo sem replicar decisão pelo navegador', async () => {
  mocks.rpc.mockResolvedValue(response({ id: duplicateId }));
  expect((await markDuplicateDistinct({ ...envelope, payload: duplicatePair })).ok).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('mark_duplicate_distinct', {
    p_payload: duplicatePair,
    p_version: 1,
    p_key: mergeId,
    p_reason: envelope.reason,
  });
  mocks.rpc.mockClear();
  expect(
    (
      await markDuplicateDistinct({
        ...envelope,
        payload: { ...duplicatePair, affectedCandidates: [{ id: mergeId, version: 1 }] },
      })
    ).ok,
  ).toBe(false);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
test('impedimento ou CAS adulterado são recusados antes de escrever', async () => {
  expect(
    await mergeDuplicates({
      ...envelope,
      payload: duplicateMergePayload,
      preview: {
        ...duplicatePreview,
        blocked: { code: 'PERIOD_CLOSED', reason: 'Competência fechada' },
      },
    }),
  ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(
    (
      await mergeDuplicates({
        ...envelope,
        version: 2,
        payload: duplicateMergePayload,
        preview: duplicatePreview,
      })
    ).ok,
  ).toBe(false);
  expect(
    (await previewDuplicateMerge({ ...duplicateMergePayload, householdId: familyId })).ok,
  ).toBe(false);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
test('reversão não restaura classificações e valida identidade/version da associação', async () => {
  mocks.rpc.mockResolvedValue(response(duplicateReversal));
  expect((await previewDuplicateMergeReversal({ id: mergeId, version: 1 })).ok).toBe(true);
  mocks.rpc.mockResolvedValue(response({ id: mergeId }));
  expect(
    (await reverseDuplicateMerge({ ...envelope, id: mergeId, preview: duplicateReversal })).ok,
  ).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('reverse_duplicate_merge', {
    p_id: mergeId,
    p_preview: duplicateReversal,
    p_version: 1,
    p_key: mergeId,
    p_reason: envelope.reason,
  });
});
test('recarga busca o mesmo candidato/merge sem refazer lista ou escolher outro canônico', async () => {
  mocks.candidate.mockResolvedValue(duplicateCandidate);
  mocks.merge.mockResolvedValue(duplicateMergeRecord);
  expect(await reloadDuplicate({ candidateId: duplicateId, mergeId })).toMatchObject({
    ok: true,
    data: { candidate: duplicateCandidate, merge: duplicateMergeRecord },
  });
  expect(mocks.candidate).toHaveBeenCalledWith(expect.anything(), familyId, duplicateId);
  expect(mocks.merge).toHaveBeenCalledWith(expect.anything(), familyId, mergeId);
  mocks.merge.mockResolvedValue(null);
  expect(await reloadDuplicate({ candidateId: duplicateId, mergeId })).toMatchObject({
    ok: false,
    code: 'FORBIDDEN',
  });
});
test.each(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])(
  'recuperação estável %s em leitura e gravação',
  async (code) => {
    mocks.access.mockRejectedValue(new Error(code));
    expect(await previewDuplicateMerge(duplicateMergePayload)).toMatchObject({ ok: false, code });
    expect(await reloadDuplicate({ candidateId: duplicateId, mergeId: null })).toMatchObject({
      ok: false,
      code,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  },
);
test('nega aceite vencido e neutraliza exceção/retorno sem vazar SQL ou dados', async () => {
  mocks.access.mockResolvedValue({ membership: { shared_policy_accepted_at: null } });
  expect(await previewDuplicateMerge(duplicateMergePayload)).toMatchObject({
    ok: false,
    code: 'FORBIDDEN',
  });
  mocks.access.mockRejectedValue(new Error('SQL CPF bruto'));
  expect(JSON.stringify(await previewDuplicateMerge(duplicateMergePayload))).not.toContain(
    'SQL CPF',
  );
});
