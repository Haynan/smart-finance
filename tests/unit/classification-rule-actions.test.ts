import { beforeEach, expect, test, vi } from 'vitest';
import {
  saveRule,
  setRuleActive,
  previewRuleApplication,
  applyRule,
  previewRuleUndo,
  undoRuleApplication,
} from '@/app/app/configuracoes/regras/actions';
import {
  rulePayload,
  ruleApplicationPreview,
  ruleUndoPreview,
} from '../fixtures/classification-rule';
import { reviewId, reviewOtherId } from '../fixtures/transaction-review';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
const response = (data: unknown) => ({
  error: null,
  data: { ok: true, data, version: 1, correlationId: reviewId },
});
const reason = 'Reutilizar decisão sintética';
const records = [{ id: reviewId, version: 3 }];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ client: { rpc: mocks.rpc } });
});

test('salvar nova regra usa versão zero e omite ID opcional; editar mantém versão e não reaplica', async () => {
  mocks.rpc.mockResolvedValue(response({ id: reviewOtherId }));
  expect(
    await saveRule({ id: null, payload: rulePayload, version: 0, key: reviewId, reason }),
  ).toMatchObject({ ok: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith('save_classification_rule', {
    p_payload: rulePayload,
    p_version: 0,
    p_key: reviewId,
    p_reason: reason,
  });
  expect(
    await saveRule({ id: reviewOtherId, payload: rulePayload, version: 2, key: reviewId, reason }),
  ).toMatchObject({ ok: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith('save_classification_rule', {
    p_id: reviewOtherId,
    p_payload: rulePayload,
    p_version: 2,
    p_key: reviewId,
    p_reason: reason,
  });
  expect(mocks.rpc.mock.calls.every(([name]) => name === 'save_classification_rule')).toBe(true);
});

test('comandos rejeitam identidade forjada, versão ausente e prévia de outra seleção antes de autenticar', async () => {
  expect(
    (await saveRule({ id: null, payload: rulePayload, version: 1, key: reviewId, reason })).ok,
  ).toBe(false);
  expect(
    (
      await saveRule({
        id: null,
        payload: { ...rulePayload, householdId: reviewId },
        version: 0,
        key: reviewId,
        reason,
      })
    ).ok,
  ).toBe(false);
  expect(
    (await setRuleActive({ id: reviewOtherId, active: false, version: 0, key: reviewId, reason }))
      .ok,
  ).toBe(false);
  expect(
    (
      await applyRule({
        ruleId: reviewId,
        records,
        preview: ruleApplicationPreview,
        key: reviewId,
        reason,
      })
    ).ok,
  ).toBe(false);
  expect(
    (
      await undoRuleApplication({
        id: reviewId,
        preview: ruleUndoPreview,
        version: 1,
        key: reviewId,
        reason,
      })
    ).ok,
  ).toBe(false);
  expect(mocks.access).not.toHaveBeenCalled();
});

test('desligar regra só altera sua vigência; aplicação retroativa exige seleção e prévia exatas', async () => {
  mocks.rpc.mockResolvedValue(response({ id: reviewOtherId }));
  expect(
    (await setRuleActive({ id: reviewOtherId, active: false, version: 2, key: reviewId, reason }))
      .ok,
  ).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('set_classification_rule_active', {
    p_id: reviewOtherId,
    p_active: false,
    p_version: 2,
    p_key: reviewId,
    p_reason: reason,
  });
  mocks.rpc.mockResolvedValue(response(ruleApplicationPreview));
  expect((await previewRuleApplication({ ruleId: reviewOtherId, records })).ok).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('preview_classification_rule_application', {
    p_rule_id: reviewOtherId,
    p_records: records,
  });
  mocks.rpc.mockResolvedValue(
    response({ ids: [reviewId], applicationIds: [reviewOtherId], count: 1 }),
  );
  expect(
    (
      await applyRule({
        ruleId: reviewOtherId,
        records,
        preview: ruleApplicationPreview,
        key: reviewId,
        reason,
      })
    ).ok,
  ).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('apply_classification_rule', {
    p_rule_id: reviewOtherId,
    p_records: records,
    p_preview: ruleApplicationPreview,
    p_version: 2,
    p_key: reviewId,
    p_reason: reason,
  });
});

test('desfazer usa prévia de reversão auditável, sem comando de pagamento', async () => {
  mocks.rpc.mockResolvedValue(response(ruleUndoPreview));
  expect((await previewRuleUndo(reviewOtherId)).ok).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('preview_undo_classification_rule_application', {
    p_id: reviewOtherId,
  });
  mocks.rpc.mockResolvedValue(response({ id: reviewOtherId, transactionId: reviewId }));
  expect(
    (
      await undoRuleApplication({
        id: reviewOtherId,
        preview: ruleUndoPreview,
        version: 1,
        key: reviewId,
        reason,
      })
    ).ok,
  ).toBe(true);
  expect(mocks.rpc).toHaveBeenLastCalledWith('undo_classification_rule_application', {
    p_id: reviewOtherId,
    p_preview: ruleUndoPreview,
    p_version: 1,
    p_key: reviewId,
    p_reason: reason,
  });
  expect(mocks.rpc.mock.calls.every(([name]) => !String(name).includes('payment'))).toBe(true);
});

test.each(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])(
  'sessão %s retorna recuperação estável e logs neutros',
  async (code) => {
    mocks.access.mockRejectedValue(new Error(code));
    expect(
      await saveRule({ id: null, payload: rulePayload, version: 0, key: reviewId, reason }),
    ).toMatchObject({ ok: false, code });
    expect(await previewRuleApplication({ ruleId: reviewOtherId, records })).toMatchObject({
      ok: false,
      code,
    });
    expect(await previewRuleUndo(reviewOtherId)).toMatchObject({ ok: false, code });
    expect(mocks.rpc).not.toHaveBeenCalled();
  },
);

test('SQL e resposta incoerente falham sem revelar dados privados', async () => {
  mocks.rpc.mockResolvedValue({ data: null, error: { message: 'SQL privado' } });
  const result = await saveRule({
    id: null,
    payload: rulePayload,
    version: 0,
    key: reviewId,
    reason,
  });
  expect(result).toMatchObject({ ok: false, code: 'PROVIDER_UNAVAILABLE' });
  expect(JSON.stringify(result)).not.toContain('SQL privado');
  mocks.rpc.mockResolvedValue(
    response({ ...ruleApplicationPreview, rule: { ...ruleApplicationPreview.rule, id: reviewId } }),
  );
  expect((await previewRuleApplication({ ruleId: reviewOtherId, records })).ok).toBe(false);
});
