import { expect, test, vi } from 'vitest';
import { importBatch } from '@/app/app/configuracoes/conexoes/actions';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), api: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/db/service', () => ({ createServiceClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/server/pluggy/client', async (original) => ({
  ...(await original<typeof import('@/server/pluggy/client')>()),
  createPluggyClient: mocks.api,
}));
vi.mock('@/server/pluggy/budget', () => ({
  createPluggyBudget: () => ({ reserve: vi.fn(), defer: vi.fn() }),
}));
vi.mock('@/lib/env/server', () => ({ env: { PLUGGY_MODE: 'mock' } }));
const id = '11111111-1111-4111-8111-111111111111';
const aliasId = '22222222-2222-4222-8222-222222222222';
const accountId = '33333333-3333-4333-8333-333333333333';

test('US-05-02: importação humana conserva JWT/titular e persiste somente chave opaca de contraparte', async () => {
  const membership = {
    user_id: id,
    household_id: id,
    member_order: 0,
    active: true,
    shared_policy_accepted_at: 'now',
    accepted_policy_version: 'v1',
    shared_policy_version: 'v1',
  };
  const connection = {
    id,
    household_id: id,
    owner_id: id,
    slot: 'A',
    mode: 'mock',
    item_id: id,
    connector_id: 10,
    connector_name: null,
    status: 'ACTIVE',
    provider_status: 'UPDATED',
    consent_expires_at: null,
    last_attempt_at: '2026-11-10T00:00:00Z',
    last_success_at: null,
    last_error_code: null,
    failure_kind: null,
    version: 1,
  };
  mocks.access.mockResolvedValue({
    membership,
    claims: { aal: 'aal2' },
    client: {
      from: (table: string) => {
        const query = {
          select: () => query,
          eq: () => query,
          is: () => query,
          single: async () => ({
            error: null,
            data:
              table === 'connection_context'
                ? {
                    member_id: id,
                    slot: 'A',
                    pluggy_family_status: 'UNVERIFIED',
                    has_other_personal_owner: false,
                  }
                : table === 'bank_connections_read'
                  ? connection
                  : { id: aliasId, version: 1, external_account_id: accountId },
          }),
        };
        return query;
      },
    },
  });
  const account = {
    id: accountId,
    itemId: id,
    name: 'Conta sintética',
    type: 'BANK',
    currencyCode: 'BRL',
  };
  mocks.api.mockReturnValue({
    getItem: async () => ({
      id,
      connector: { id: 10 },
      status: 'UPDATED',
      executionStatus: 'SUCCESS',
    }),
    getConnector: async () => ({ id: 10, name: 'Banco sintético', isSandbox: true }),
    listAccounts: async () => [account],
    listTransactions: async () => ({
      results: [
        {
          id: 'source-one',
          accountId,
          description: 'Pagamento sintético',
          amount: '-10.00',
          currencyCode: 'BRL',
          date: '2026-11-10',
          type: 'DEBIT',
          status: 'POSTED',
          counterpartyDocument: { type: 'CPF', value: '01234567890' },
        },
      ],
      nextAfter: null,
    }),
  });
  const result = (data: unknown) => ({
    error: null,
    data: { ok: true, data, version: 1, correlationId: id },
  });
  mocks.rpc.mockImplementation((name: string) =>
    name === 'fingerprint_transaction_counterparties'
      ? { abortSignal: async () => result({ fingerprints: ['a'.repeat(64)] }) }
      : Promise.resolve(result({ inserted: 1, unchanged: 0, review: 0, bills: 0 })),
  );
  const response = await importBatch({
    connectionId: id,
    aliasId,
    version: 1,
    key: id,
    product: 'TRANSACTIONS',
    page: 1,
    after: null,
    from: '2026-11-01',
    to: '2026-11-30',
    reason: 'Importação sintética',
  });
  expect(response.ok).toBe(true);
  const written = mocks.rpc.mock.calls.find(([name]) => name === 'import_connection_batch')?.[1];
  expect(written).toMatchObject({
    p_actor_user_id: id,
    p_session_aal: 'aal2',
    p_payload: { connectionId: id, transactions: [{ counterpartyKey: 'a'.repeat(64) }] },
  });
  expect(JSON.stringify(written)).not.toMatch(/01234567890|counterpartyDocument|paymentData/);
});
