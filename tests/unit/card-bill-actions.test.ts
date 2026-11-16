import { beforeEach, expect, test, vi } from 'vitest';
import { previewCardBill, saveCardBill } from '@/app/app/contas/faturas/actions';
import { family, bill, payload, preview } from '../fixtures/card-bills';
const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
const response = (data: unknown, version = 1) => ({
  error: null,
  data: { ok: true, data, version, correlationId: bill },
});
const command = { version: 0, key: bill, reason: 'Conferir fatura sintética', payload, preview };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({
    client: { rpc: mocks.rpc },
    membership: {
      household_id: family,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
  });
});
test('ações usam JWT, envelope validado e CAS independente da versão da prévia', async () => {
  mocks.rpc.mockResolvedValue(response(preview));
  expect(await previewCardBill(payload)).toMatchObject({ ok: true, data: preview });
  expect(mocks.rpc).toHaveBeenLastCalledWith('preview_card_bill', { p_payload: payload });
  mocks.rpc.mockResolvedValue(response({ id: bill }));
  expect(await saveCardBill(command)).toMatchObject({ ok: true, data: { id: bill } });
  expect(mocks.rpc).toHaveBeenLastCalledWith('save_card_bill', {
    p_payload: payload,
    p_preview: preview,
    p_version: 0,
    p_key: bill,
    p_reason: command.reason,
  });
  mocks.rpc.mockResolvedValue(response({ id: bill }, 5));
  expect(
    await saveCardBill({
      ...command,
      version: 4,
      payload: { ...payload, id: bill },
      preview: { ...preview, id: bill },
    }),
  ).toMatchObject({ ok: true, version: 5 });
});
test('rejeita prévia adulterada, versão de criação errada e resposta malformada', async () => {
  expect(await saveCardBill({ ...command, preview: { ...preview, additions: [] } })).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(await saveCardBill({ ...command, version: 1 })).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValue(
    response({ ...preview, summaryAfter: { ...preview.summaryAfter, knownItemsCents: 8000 } }),
  );
  expect(await previewCardBill(payload)).toMatchObject({ ok: false });
  mocks.rpc.mockResolvedValue(response({ id: bill }, 9));
  expect(await saveCardBill(command)).toMatchObject({ ok: false });
});
test.each(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN'])(
  'ação recupera %s e não expõe conteúdo financeiro',
  async (code) => {
    mocks.access.mockRejectedValue(new Error(code));
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await previewCardBill(payload)).toMatchObject({ ok: false, code });
    expect(await saveCardBill(command)).toMatchObject({ ok: false, code });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(JSON.stringify(spy.mock.calls)).not.toContain('8000');
    spy.mockRestore();
  },
);
test('aceite vencido impede RPC e falha de rede preserva envelope estável', async () => {
  mocks.access.mockResolvedValue({ membership: { shared_policy_accepted_at: null } });
  expect(await saveCardBill(command)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.access.mockRejectedValue(new Error('connection refused secret'));
  expect(await saveCardBill(command)).toMatchObject({ ok: false, code: 'PROVIDER_UNAVAILABLE' });
});
