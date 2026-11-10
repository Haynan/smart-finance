import { beforeEach, expect, test, vi } from 'vitest';
import {
  availableAccounts,
  pauseConnection,
  refreshConnection,
} from '@/app/app/configuracoes/conexoes/actions';
import { PluggyError } from '@/server/pluggy/client';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  rpc: vi.fn(),
  api: vi.fn(),
  budget: vi.fn(),
  getItem: vi.fn(),
  getConnector: vi.fn(),
  cached: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/db/service', () => ({ createServiceClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/server/pluggy/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/pluggy/client')>()),
  createPluggyClient: mocks.api,
}));
vi.mock('@/server/pluggy/budget', () => ({ createPluggyBudget: mocks.budget }));
vi.mock('@/lib/env/server', () => ({ env: { PLUGGY_MODE: 'mock' } }));

const id = '11111111-1111-4111-8111-111111111111';
const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const input = { connectionId: id, reason: 'Revisar autorização sintética', version: 3, key: id };
let connection: Record<string, unknown>;
beforeEach(() => {
  vi.clearAllMocks();
  connection = {
    id,
    household_id: id,
    owner_id: ownerId,
    slot: 'A',
    mode: 'mock',
    item_id: id,
    connector_id: 10,
    connector_name: null,
    status: 'PAUSED',
    provider_status: 'UPDATED',
    consent_expires_at: '2020-01-01T00:00:00Z',
    last_attempt_at: '2026-11-10T00:00:00Z',
    last_success_at: null,
    last_error_code: null,
    failure_kind: null,
    version: 3,
  };
  mocks.access.mockResolvedValue({
    membership: {
      user_id: ownerId,
      household_id: id,
      member_order: 0,
      active: true,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
    claims: { aal: 'aal2' },
    client: {
      from: (table: string) => {
        const query = {
          select: () => query,
          eq: () => query,
          single: async () => ({
            error: null,
            data:
              table === 'connection_context'
                ? {
                    member_id: ownerId,
                    slot: 'A',
                    pluggy_family_status: 'UNVERIFIED',
                    has_other_personal_owner: false,
                  }
                : connection,
          }),
        };
        return query;
      },
    },
  });
  mocks.getItem.mockResolvedValue({
    id,
    connector: { id: 10 },
    status: 'UPDATED',
    executionStatus: 'SUCCESS',
    consentExpiresAt: '2099-01-01T00:00:00Z',
  });
  mocks.getConnector.mockResolvedValue({ id: 10, name: 'Banco sintético', isSandbox: true });
  mocks.api.mockReturnValue({ getItem: mocks.getItem, getConnector: mocks.getConnector });
  mocks.budget.mockReturnValue({ reserve: vi.fn(), defer: vi.fn() });
  mocks.cached.mockResolvedValue({ error: null, data: null });
  const response = {
    error: null,
    data: {
      ok: true,
      data: { id, status: 'PAUSED', blockedCode: null },
      version: 4,
      correlationId: id,
    },
  };
  mocks.rpc.mockImplementation((name: string) =>
    name === 'read_cached_connection_refresh' ? mocks.cached() : Promise.resolve(response),
  );
});

test('US-04-05: comandos estritos rejeitam identidade forjada antes de autenticar', async () => {
  expect(await pauseConnection({ ...input, itemId: id })).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(await refreshConnection({ ...input, resume: false, mode: 'sandbox' })).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(mocks.access).not.toHaveBeenCalled();
});
test('US-04-05: conexão de outro titular, espaço, modo, arquivada ou versão antiga não consulta provedor', async () => {
  for (const change of [
    { owner_id: id },
    { slot: 'B' },
    { mode: 'sandbox' },
    { status: 'ARCHIVED' },
    { version: 4 },
  ]) {
    const previous = connection;
    connection = { ...connection, ...change };
    expect(await refreshConnection({ ...input, resume: true })).toMatchObject({ ok: false });
    connection = previous;
  }
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.rpc.mock.calls.every(([name]) => name === 'read_cached_connection_refresh')).toBe(
    true,
  );
});
test('US-04-05 / CT-20: autorização antiga vencida e pausa permitem conferir metadata fresca sem listar ou importar', async () => {
  expect(await refreshConnection({ ...input, resume: false })).toMatchObject({
    ok: true,
    data: { status: 'PAUSED' },
  });
  expect(mocks.getItem).toHaveBeenCalledWith(id);
  expect(mocks.rpc).toHaveBeenCalledWith(
    'refresh_bank_connection',
    expect.objectContaining({
      p_actor_user_id: ownerId,
      p_session_aal: 'aal2',
      p_version: 3,
      p_key: id,
      p_reason: input.reason,
      p_resume: false,
      p_payload: {
        connectionId: id,
        slot: 'A',
        mode: 'mock',
        itemId: id,
        connectorId: 10,
        isSandbox: true,
        status: 'UPDATED',
        consentExpiresAt: '2099-01-01T00:00:00Z',
        executionStatus: 'SUCCESS',
        accountsUpdated: true,
      },
    }),
  );
  expect(mocks.api).toHaveBeenCalledWith(
    'A',
    expect.anything(),
    expect.objectContaining({ reserve: expect.any(Function) }),
  );
});
test('US-04-05: retomada valida prova fresca e pausa não faz HTTP', async () => {
  await refreshConnection({ ...input, resume: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith(
    'refresh_bank_connection',
    expect.objectContaining({ p_resume: true }),
  );
  mocks.api.mockClear();
  await pauseConnection(input);
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.rpc).toHaveBeenLastCalledWith('pause_bank_connection', {
    p_actor_user_id: ownerId,
    p_session_aal: 'aal2',
    p_connection_id: id,
    p_version: 3,
    p_key: id,
    p_reason: input.reason,
  });
});
test('US-04-05: falha HTTP/quota é observada sem reativar, mensagem externa não vaza', async () => {
  for (const code of [
    'PROVIDER_UNAVAILABLE',
    'QUOTA_BLOCKED',
    'CREDENTIALS_REQUIRED',
    'PROVIDER_REJECTED',
  ] as const) {
    mocks.getItem.mockRejectedValueOnce(new PluggyError(code));
    await refreshConnection({ ...input, resume: true });
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      'refresh_bank_connection',
      expect.objectContaining({
        p_resume: true,
        p_payload: { connectionId: id, errorCode: code },
      }),
    );
  }
});
test('US-04-05: prova ainda vencida é observada sem autorizar retomada', async () => {
  mocks.getItem.mockResolvedValueOnce({
    id,
    connector: { id: 10 },
    status: 'UPDATED',
    executionStatus: 'SUCCESS',
    consentExpiresAt: '2020-01-01T00:00:00Z',
  });
  await refreshConnection({ ...input, resume: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith(
    'refresh_bank_connection',
    expect.objectContaining({
      p_resume: true,
      p_payload: expect.objectContaining({ consentExpiresAt: '2020-01-01T00:00:00Z' }),
    }),
  );
});

test('US-04-05: repetição de verificação recupera resultado salvo antes de versão e HTTP', async () => {
  connection = { ...connection, version: 4 };
  const saved = {
    ok: true,
    data: { id, status: 'PAUSED', blockedCode: null },
    version: 4,
    correlationId: id,
  };
  mocks.cached.mockResolvedValue({ error: null, data: saved });
  expect(await refreshConnection({ ...input, resume: false })).toEqual(saved);
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});
test('US-04-05: conflito da chave e falha da leitura de replay não fazem HTTP nem mutação', async () => {
  mocks.cached.mockResolvedValueOnce({
    error: null,
    data: {
      ok: false,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'A chave já foi usada.',
      correlationId: id,
    },
  });
  expect(await refreshConnection({ ...input, resume: true })).toMatchObject({
    ok: false,
    code: 'IDEMPOTENCY_CONFLICT',
  });
  mocks.cached.mockResolvedValueOnce({ error: { message: 'detalhe privado' }, data: null });
  expect(await refreshConnection({ ...input, resume: true })).toMatchObject({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
  });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.rpc.mock.calls.every(([name]) => name === 'read_cached_connection_refresh')).toBe(
    true,
  );
});
test('US-04-05: repetição da pausa chega ao cache SQL mesmo com estado e versão alterados', async () => {
  connection = { ...connection, status: 'PAUSED', version: 4 };
  expect(await pauseConnection(input)).toMatchObject({ ok: true, version: 4 });
  expect(mocks.rpc).toHaveBeenCalledWith(
    'pause_bank_connection',
    expect.objectContaining({ p_version: 3, p_key: id }),
  );
  expect(mocks.api).not.toHaveBeenCalled();
});
test('US-04-05: observação conserva espera da quota diária sem conceder retomada', async () => {
  mocks.getItem.mockRejectedValueOnce(new PluggyError('QUOTA_BLOCKED', 3600));
  await refreshConnection({ ...input, resume: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith(
    'refresh_bank_connection',
    expect.objectContaining({
      p_resume: true,
      p_payload: { connectionId: id, errorCode: 'QUOTA_BLOCKED', retryAfterSeconds: 3600 },
    }),
  );
});

test('US-04-05: AAL2 e contrato de leitura completo são exigidos antes de HTTP', async () => {
  mocks.access.mockRejectedValueOnce(new Error('MFA_REQUIRED'));
  expect(await refreshConnection({ ...input, resume: true })).toMatchObject({
    ok: false,
    code: 'MFA_REQUIRED',
  });
  for (const field of ['last_error_code', 'failure_kind']) {
    const previous = connection;
    connection = { ...connection };
    delete connection[field];
    expect(await refreshConnection({ ...input, resume: true })).toMatchObject({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
    });
    connection = previous;
  }
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
test('US-04-05: consultas existentes preservam código e Retry-After privados sem ecoar resposta do provedor', async () => {
  connection = { ...connection, status: 'ACTIVE' };
  mocks.getItem.mockRejectedValueOnce(new PluggyError('QUOTA_BLOCKED', 3600));
  expect(await availableAccounts(id)).toMatchObject({
    ok: false,
    code: 'QUOTA_BLOCKED',
    retryAfterSeconds: 3600,
    message: expect.stringContaining('orçamento local'),
  });
});
