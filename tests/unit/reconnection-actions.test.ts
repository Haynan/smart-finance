import { beforeEach, expect, test, vi } from 'vitest';
import { reconnectAccount } from '@/app/app/configuracoes/conexoes/actions';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), api: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/db/service', () => ({ createServiceClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/server/pluggy/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/pluggy/client')>()),
  createPluggyClient: mocks.api,
}));
vi.mock('@/server/pluggy/budget', () => ({
  createPluggyBudget: () => ({ reserve: vi.fn(), defer: vi.fn() }),
}));
vi.mock('@/lib/env/server', () => ({ env: { PLUGGY_MODE: 'mock' } }));

const id = '11111111-1111-4111-8111-111111111111';
const oldAliasId = '33333333-3333-4333-8333-333333333333';
const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const input = {
  connectionId: id,
  oldAliasId,
  oldAliasVersion: 1,
  externalAccountId: 'new-account',
  reason: 'Reconectar conta sintética',
  key: id,
  version: 3,
};
const connection = {
  id,
  household_id: id,
  owner_id: ownerId,
  slot: 'A',
  mode: 'mock',
  item_id: id,
  connector_id: 10,
  connector_name: null,
  status: 'ACTIVE',
  provider_status: 'UPDATED',
  consent_expires_at: null,
  last_attempt_at: '2026-11-09T00:00:00Z',
  last_success_at: null,
  last_error_code: null,
  failure_kind: null,
  version: 3,
};
let foreignOld = false;
beforeEach(() => {
  vi.clearAllMocks();
  foreignOld = false;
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
        let lookupId = '';
        const query = {
          select: () => query,
          eq: (column: string, value: string) => {
            if (column === 'id') lookupId = value;
            return query;
          },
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
                : table === 'external_account_refs_read'
                  ? foreignOld
                    ? null
                    : {
                        id: oldAliasId,
                        connection_id: '22222222-2222-4222-8222-222222222222',
                        account_id: id,
                        version: 1,
                      }
                  : { ...connection, id: lookupId },
          }),
        };
        return query;
      },
    },
  });
  mocks.api.mockReturnValue({
    getItem: async () => ({
      id,
      connector: { id: 10 },
      status: 'UPDATED',
      executionStatus: 'SUCCESS',
    }),
    getConnector: async () => ({ id: 10, name: 'Banco sintético', isSandbox: true }),
    listAccounts: async () => [
      { id: 'new-account', name: 'Conta reconectada', type: 'BANK', currencyCode: 'BRL' },
    ],
  });
  mocks.rpc.mockResolvedValue({
    error: null,
    data: { ok: true, data: { id }, version: 1, correlationId: id },
  });
});

test('US-04-03: entrada estrita rejeita conta interna e modo forjados antes de autenticar', async () => {
  expect(reconnectAccount).toBeTypeOf('function');
  expect(await reconnectAccount({ ...input, accountId: id, mode: 'personal' })).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(mocks.access).not.toHaveBeenCalled();
  expect(mocks.api).not.toHaveBeenCalled();
});
test('US-04-03: referência anterior fora do acesso não dispara consulta externa', async () => {
  foreignOld = true;
  expect(await reconnectAccount(input)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(mocks.api).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
test('US-04-03: reconexão usa identidade verificada e sessão; conta interna é derivada pelo banco', async () => {
  expect(await reconnectAccount(input)).toMatchObject({ ok: true, data: { id } });
  expect(mocks.rpc).toHaveBeenCalledWith('reconnect_external_account', {
    p_actor_user_id: ownerId,
    p_session_aal: 'aal2',
    p_version: 3,
    p_key: id,
    p_reason: input.reason,
    p_payload: {
      oldAliasId,
      oldAliasVersion: 1,
      connectionId: id,
      externalAccountId: 'new-account',
      itemId: id,
      connectorId: 10,
      isSandbox: true,
      mode: 'mock',
      type: 'BANK',
      currency: 'BRL',
    },
  });
});
