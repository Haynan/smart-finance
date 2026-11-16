import { beforeEach, expect, test, vi } from 'vitest';
import {
  previewReview,
  confirmReview,
  reloadReviewRecords,
} from '@/app/app/lancamentos/review-actions';
import {
  reviewId,
  reviewOtherId,
  reviewPayload,
  reviewPreview,
  reviewRow,
} from '../fixtures/transaction-review';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
const response = (data: unknown) => ({
  data: { ok: true, version: 1, correlationId: reviewOtherId, data },
  error: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ client: { rpc: mocks.rpc } });
});

test('prévia valida entrada antes da sessão e usa RPC com JWT, sem família enviada pelo cliente', async () => {
  expect((await previewReview({ ...reviewPayload, actorId: reviewId })).ok).toBe(false);
  expect(mocks.access).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValue(response(reviewPreview));
  expect((await previewReview(reviewPayload)).ok).toBe(true);
  expect(mocks.access).toHaveBeenCalledWith();
  expect(mocks.rpc).toHaveBeenCalledWith('preview_transaction_classification', {
    p_payload: reviewPayload,
  });
});

test('prévia divergente, falha SQL e ausência de sessão nunca viram aprovação', async () => {
  mocks.rpc.mockResolvedValue(response({ ...reviewPreview, count: 2 }));
  expect((await previewReview(reviewPayload)).ok).toBe(false);
  mocks.rpc.mockResolvedValue({ data: null, error: { message: 'SQL privado' } });
  expect((await previewReview(reviewPayload)).ok).toBe(false);
  mocks.access.mockRejectedValue(new Error('AUTH_REQUIRED'));
  const result = await previewReview(reviewPayload);
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain('SQL privado');
});

test('confirmação exige prévia correspondente, motivo e chave antes de RPC atômica versionada', async () => {
  const input = {
    payload: reviewPayload,
    preview: reviewPreview,
    key: reviewId,
    reason: 'Classificar entrada sintética',
  };
  expect((await confirmReview({ ...input, reason: '' })).ok).toBe(false);
  expect((await confirmReview({ ...input, preview: { ...reviewPreview, count: 2 } })).ok).toBe(
    false,
  );
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValue(response({ ids: [reviewId] }));
  const result = await confirmReview(input);
  expect(result.ok).toBe(true);
  expect(mocks.rpc).toHaveBeenCalledWith('classify_transactions', {
    p_payload: reviewPayload,
    p_preview: reviewPreview,
    p_version: 0,
    p_key: reviewId,
    p_reason: input.reason,
  });
});

test('conflito retorna sem sobrescrever e logs só contêm correlação/operação', async () => {
  const logger = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    mocks.rpc.mockResolvedValue({
      data: {
        ok: false,
        code: 'VERSION_CONFLICT',
        message: 'Recarregue sem perder seu texto.',
        correlationId: reviewOtherId,
      },
      error: null,
    });
    const result = await confirmReview({
      payload: reviewPayload,
      preview: reviewPreview,
      key: reviewId,
      reason: 'Motivo privado da família',
    });
    expect(result).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0][0]).not.toContain('Motivo privado');
    expect(logger.mock.calls[0][0]).not.toContain('10001');
  } finally {
    logger.mockRestore();
  }
});

test.each(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])(
  'erros de acesso preservam recuperação estável nas duas ações: %s',
  async (code) => {
    mocks.access.mockRejectedValue(new Error(code));
    expect(await previewReview(reviewPayload)).toMatchObject({ ok: false, code });
    expect(
      await confirmReview({
        payload: reviewPayload,
        preview: reviewPreview,
        key: reviewId,
        reason: 'Classificar entrada sintética',
      }),
    ).toMatchObject({ ok: false, code });
    expect(mocks.rpc).not.toHaveBeenCalled();
  },
);

test('recarga rejeita seleção vazia, duplicada e maior que 50 antes de autenticar', async () => {
  for (const ids of [[], [reviewId, reviewId], Array(51).fill(reviewId), ['inválido']])
    expect(await reloadReviewRecords(ids)).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(mocks.access).not.toHaveBeenCalled();
});

test('recarga usa somente IDs/família autenticada e retorna versões atuais na ordem pedida', async () => {
  const calls: unknown[][] = [];
  const query = {
    select: (...args: unknown[]) => {
      calls.push(['select', ...args]);
      return query;
    },
    eq: (...args: unknown[]) => {
      calls.push(['eq', ...args]);
      return query;
    },
    in: async (...args: unknown[]) => {
      calls.push(['in', ...args]);
      return {
        data: [
          { ...reviewRow, id: reviewOtherId, version: 5 },
          { ...reviewRow, version: 4 },
        ],
        error: null,
      };
    },
  };
  mocks.access.mockResolvedValue({
    membership: {
      household_id: reviewId,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
    client: { from: vi.fn(() => query) },
  });
  const result = await reloadReviewRecords([reviewId, reviewOtherId]);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.records.map((row) => [row.id, row.version])).toEqual([
    [reviewId, 4],
    [reviewOtherId, 5],
  ]);
  expect(calls).toContainEqual(['eq', 'household_id', reviewId]);
  expect(calls).toContainEqual(['in', 'id', [reviewId, reviewOtherId]]);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

test('recarga não publica seleção parcial, origem desfeita nem DTO monetário inválido', async () => {
  let rows: Record<string, unknown>[] = [];
  const query = {
    select: () => query,
    eq: () => query,
    in: async () => ({ data: rows, error: null }),
  };
  mocks.access.mockResolvedValue({
    membership: {
      household_id: reviewId,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
    client: { from: () => query },
  });
  expect(await reloadReviewRecords([reviewId])).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  rows = [{ ...reviewRow, import_undone_at: '2026-11-10T12:00:00Z' }];
  expect(await reloadReviewRecords([reviewId])).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  rows = [{ ...reviewRow, cents: '1.01' }];
  expect(await reloadReviewRecords([reviewId])).toMatchObject({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
  });
});

test('recarga exige aceite e preserva códigos conhecidos de sessão sem consultar banco', async () => {
  mocks.access.mockResolvedValue({
    membership: { shared_policy_accepted_at: null },
  });
  expect(await reloadReviewRecords([reviewId])).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  for (const code of ['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN']) {
    mocks.access.mockRejectedValue(new Error(code));
    expect(await reloadReviewRecords([reviewId])).toMatchObject({ ok: false, code });
  }
});
