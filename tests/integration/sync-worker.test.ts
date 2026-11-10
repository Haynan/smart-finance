import { beforeEach, expect, test, vi } from 'vitest';
import { runSyncSlice } from '@/server/pluggy/worker';
import { PluggyError, PluggyRateLimitError } from '@/server/pluggy/client';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), api: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/db/service', () => ({ createServiceClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/server/pluggy/client', async (original) => ({
  ...(await original<typeof import('@/server/pluggy/client')>()),
  createPluggyClient: mocks.api,
}));
vi.mock('@/lib/env/server', () => ({ env: { PLUGGY_MODE: 'mock' } }));

const id = '11111111-1111-4111-8111-111111111111';
const accountId = '33333333-3333-4333-8333-333333333333';
const context = {
  id,
  version: 1,
  leaseToken: id,
  leaseUntil: '2099-01-01T00:00:00Z',
  connection: { id, slot: 'A', mode: 'mock', itemId: id, connectorId: 10, version: 1 },
  task: {
    id,
    aliasId: id,
    aliasVersion: 1,
    accountId,
    externalAccountId: accountId,
    type: 'BANK',
    currency: 'BRL',
    kind: 'WINDOW',
    ids: [],
    cursor: { after: null },
    from: '2026-08-12',
    to: '2026-11-10',
    createdAtFrom: null,
  },
};
const account = {
  id: accountId,
  itemId: id,
  type: 'BANK',
  currencyCode: 'BRL',
  balance: '100.00',
  updatedAt: '2026-11-10T10:00:00Z',
};
const transaction = {
  id: 'source-one',
  accountId,
  description: 'Compra sintética',
  amount: '-10.00',
  currencyCode: 'BRL',
  type: 'DEBIT',
  status: 'POSTED',
  date: '2026-11-09',
  updatedAt: '2026-11-10T10:00:00Z',
};
let nextContext: unknown;
const api = {
  getItem: vi.fn(),
  getConnector: vi.fn(),
  listAccounts: vi.fn(),
  listTransactions: vi.fn(),
  listBills: vi.fn(),
};
const envelope = (data: unknown) => ({
  data: { ok: true, data, version: 1, correlationId: id },
  error: null,
});
beforeEach(() => {
  vi.clearAllMocks();
  nextContext = null;
  api.getItem.mockResolvedValue({
    id,
    connector: { id: 10 },
    status: 'UPDATED',
    executionStatus: 'SUCCESS',
  });
  api.getConnector.mockResolvedValue({ id: 10, name: 'Banco sintético', isSandbox: true });
  api.listAccounts.mockResolvedValue([account]);
  api.listTransactions.mockResolvedValue({ results: [transaction], nextAfter: null });
  mocks.api.mockReturnValue(api);
  mocks.rpc.mockImplementation((name: string) => ({
    abortSignal: async () =>
      envelope(
        name === 'claim_sync_job' || name === 'observe_sync_connection'
          ? context
          : name === 'commit_sync_batch'
            ? nextContext
            : { id, state: 'RETRY' },
      ),
  }));
});

test('US-05-02: worker substitui documento transitório por fingerprint antes do ingresso durável', async () => {
  api.listTransactions.mockResolvedValue({
    results: [{ ...transaction, counterpartyDocument: { type: 'CPF', value: '01234567890' } }],
    nextAfter: null,
  });
  mocks.rpc.mockImplementation((name: string) => ({
    abortSignal: async () =>
      envelope(
        name === 'claim_sync_job' || name === 'observe_sync_connection'
          ? context
          : name === 'fingerprint_transaction_counterparties'
            ? { fingerprints: ['a'.repeat(64)] }
            : null,
      ),
  }));
  expect(await runSyncSlice(id)).toMatchObject({ batches: 1, finished: true });
  expect(mocks.rpc).toHaveBeenCalledWith('fingerprint_transaction_counterparties', {
    p_connection_id: id,
    p_documents: [{ type: 'CPF', value: '01234567890' }],
  });
  const written = mocks.rpc.mock.calls.find(([name]) => name === 'commit_sync_batch')?.[1];
  expect(written.p_payload.transactions[0]).toHaveProperty('counterpartyKey', 'a'.repeat(64));
  expect(JSON.stringify(written)).not.toMatch(/01234567890|counterpartyDocument|paymentData/);
});

test('US-05-02: HMAC indisponível para documento presente adia worker e impede regra menor por falsa ausência', async () => {
  api.listTransactions.mockResolvedValue({
    results: [{ ...transaction, counterpartyDocument: { type: 'CPF', value: '01234567890' } }],
    nextAfter: null,
  });
  mocks.rpc.mockImplementation((name: string) => ({
    abortSignal: async () =>
      name === 'fingerprint_transaction_counterparties'
        ? { data: null, error: { message: 'falha privada' } }
        : envelope(
            name === 'claim_sync_job' || name === 'observe_sync_connection' ? context : null,
          ),
  }));
  expect(await runSyncSlice(id)).toMatchObject({ batches: 0, finished: false });
  expect(mocks.rpc.mock.calls.some(([name]) => name === 'commit_sync_batch')).toBe(false);
  expect(mocks.rpc).toHaveBeenCalledWith(
    'release_sync_job',
    expect.objectContaining({ p_error_code: 'PROVIDER_UNAVAILABLE' }),
  );
  expect(
    JSON.stringify(
      mocks.rpc.mock.calls.filter(([name]) => name !== 'fingerprint_transaction_counterparties'),
    ),
  ).not.toContain('01234567890');
});

test('US-04-04: worker importa lote e avança cursor somente pelo commit atômico, sem forjar AAL2', async () => {
  let commits = 0;
  const continued = {
    ...context,
    version: 2,
    task: { ...context.task, cursor: { after: 'opaque?&#cursor' } },
  };
  mocks.rpc.mockImplementation((name: string) => ({
    abortSignal: async () =>
      envelope(
        name === 'claim_sync_job' || name === 'observe_sync_connection'
          ? context
          : name === 'commit_sync_batch' && commits++ === 0
            ? continued
            : null,
      ),
  }));
  api.listTransactions
    .mockResolvedValueOnce({ results: [transaction], nextAfter: 'opaque?&#cursor' })
    .mockResolvedValue({ results: [transaction], nextAfter: null });
  expect(await runSyncSlice(id)).toMatchObject({ batches: 2, finished: true });
  expect(api.listTransactions.mock.calls[1][1]).toMatchObject({
    after: 'opaque?&#cursor',
    from: '2026-08-12',
    to: '2026-11-10',
  });
  const writes = mocks.rpc.mock.calls.filter(([name]) => name === 'commit_sync_batch');
  expect(writes[0][1]).toMatchObject({
    p_job_id: id,
    p_task_id: id,
    p_version: 1,
    p_done: false,
    p_next_cursor: { after: 'opaque?&#cursor' },
    p_payload: { transactions: [{ externalId: 'source-one', cents: '1000' }] },
  });
  expect(writes[1][1]).toMatchObject({ p_version: 2, p_done: true, p_next_cursor: null });
  expect(
    writes.every(
      ([, args]) =>
        !Object.hasOwn(args, 'p_session_aal') && !Object.hasOwn(args, 'p_actor_user_id'),
    ),
  ).toBe(true);
});
test('US-04-04: 429 persiste Retry-After e encerra sem sleep ou repetição imediata', async () => {
  api.listTransactions.mockRejectedValue(new PluggyRateLimitError(7200));
  expect(await runSyncSlice(id)).toMatchObject({ batches: 0, finished: false });
  expect(mocks.rpc).toHaveBeenCalledWith(
    'release_sync_job',
    expect.objectContaining({ p_error_code: 'RATE_LIMITED', p_retry_after_seconds: 7200 }),
  );
  expect(api.listTransactions).toHaveBeenCalledTimes(1);
  expect(mocks.rpc.mock.calls.some(([name]) => name === 'commit_sync_batch')).toBe(false);
});
test('US-04-04: modo divergente ou produto indisponível nunca escreve dados financeiros', async () => {
  api.getItem.mockResolvedValue({
    id,
    connector: { id: 10 },
    status: 'LOGIN_ERROR',
    executionStatus: null,
  });
  await runSyncSlice(id);
  expect(api.listTransactions).not.toHaveBeenCalled();
  expect(mocks.rpc).toHaveBeenCalledWith(
    'release_sync_job',
    expect.objectContaining({ p_error_code: 'AUTHORIZATION_REQUIRED' }),
  );
});
test('US-04-04: fatia de vinte lotes cede lease sem consumir orçamento de falhas', async () => {
  let commits = 0;
  mocks.rpc.mockImplementation((name: string) => ({
    abortSignal: async () =>
      envelope(
        name === 'claim_sync_job' || name === 'observe_sync_connection'
          ? context
          : name === 'commit_sync_batch'
            ? {
                ...context,
                version: ++commits + 1,
                task: { ...context.task, cursor: { after: `next-${commits}` } },
              }
            : { id, state: 'PENDING' },
      ),
  }));
  api.listTransactions.mockImplementation(async () => ({
    results: [transaction],
    nextAfter: `next-${commits + 1}`,
  }));
  expect(await runSyncSlice(id)).toEqual({ batches: 20, finished: false });
  expect(mocks.rpc).toHaveBeenCalledWith('release_sync_job', {
    p_job_id: id,
    p_lease_token: id,
    p_version: 21,
    p_error_code: undefined,
    p_retry_after_seconds: undefined,
  });
});
test('US-04-04: ausência observada por IDs é entregue ao commit final sem apagar movimentos', async () => {
  mocks.rpc.mockImplementation((name: string) => ({
    abortSignal: async () =>
      envelope(
        name === 'claim_sync_job' || name === 'observe_sync_connection'
          ? {
              ...context,
              task: {
                ...context.task,
                kind: 'DELETE_IDS',
                ids: ['older-source-id'],
                from: null,
                to: null,
              },
            }
          : null,
      ),
  }));
  api.listTransactions.mockResolvedValue({ results: [], nextAfter: null });
  await runSyncSlice(id);
  expect(api.listTransactions).toHaveBeenCalledWith(accountId, { ids: ['older-source-id'] });
  expect(mocks.rpc).toHaveBeenCalledWith(
    'commit_sync_batch',
    expect.objectContaining({
      p_done: true,
      p_payload: expect.objectContaining({ transactions: [], bills: [] }),
    }),
  );
});
test('US-04-04: cron avança entre jobs sem reiniciar o orçamento global de tempo', async () => {
  const secondId = '22222222-2222-4222-8222-222222222222';
  const secondAccountId = '55555555-5555-4555-8555-555555555555';
  const second = {
    ...context,
    id: secondId,
    connection: { ...context.connection, id: secondId, itemId: secondId },
    task: { ...context.task, id: secondId, externalAccountId: secondAccountId },
  };
  let claims = 0;
  mocks.rpc.mockImplementation((name: string, args: { p_job_id?: string }) => ({
    abortSignal: async () =>
      envelope(
        name === 'observe_sync_connection'
          ? args.p_job_id === secondId
            ? second
            : context
          : name === 'claim_sync_job'
            ? claims++ === 0
              ? context
              : claims === 2
                ? second
                : null
            : null,
      ),
  }));
  api.getItem.mockImplementation(async (itemId: string) => ({
    id: itemId,
    connector: { id: 10 },
    status: 'UPDATED',
    executionStatus: 'SUCCESS',
  }));
  api.listAccounts.mockImplementation(async (itemId: string) => [
    { ...account, id: itemId === id ? accountId : secondAccountId, itemId },
  ]);
  api.listTransactions.mockResolvedValue({ results: [], nextAfter: null });
  expect(await runSyncSlice()).toEqual({ batches: 2, finished: true });
  expect(claims).toBe(3);
  const clock = vi.spyOn(Date, 'now');
  let elapsed = 0;
  claims = 0;
  clock.mockImplementation(() => elapsed);
  api.listTransactions.mockImplementation(async () => {
    elapsed += 196000;
    return { results: [], nextAfter: null };
  });
  try {
    expect(await runSyncSlice()).toEqual({ batches: 1, finished: false });
    expect(claims).toBe(1);
  } finally {
    clock.mockRestore();
  }
});

test('US-04-05 / CT-20: observa consentimento vencido antes de contas vazias e preserva dados financeiros', async () => {
  api.getItem.mockResolvedValue({
    id,
    connector: { id: 10 },
    status: 'UPDATED',
    executionStatus: 'SUCCESS',
    consentExpiresAt: '2020-01-01T00:00:00Z',
  });
  api.listAccounts.mockResolvedValue([]);
  expect(await runSyncSlice(id)).toEqual({ batches: 0, finished: false });
  expect(mocks.rpc).toHaveBeenCalledWith('observe_sync_connection', {
    p_job_id: id,
    p_lease_token: id,
    p_version: 1,
    p_proof: {
      connectionId: id,
      slot: 'A',
      mode: 'mock',
      itemId: id,
      connectorId: 10,
      isSandbox: true,
      status: 'UPDATED',
      executionStatus: 'SUCCESS',
      accountsUpdated: false,
      consentExpiresAt: '2020-01-01T00:00:00Z',
    },
  });
  expect(api.listAccounts).not.toHaveBeenCalled();
  expect(mocks.rpc.mock.calls.some(([name]) => name === 'commit_sync_batch')).toBe(false);
  expect(mocks.rpc).toHaveBeenCalledWith(
    'release_sync_job',
    expect.objectContaining({ p_error_code: 'CONSENT_EXPIRED' }),
  );
});

test('US-04-05: observação retorna versão atual e não fabrica sessão humana', async () => {
  mocks.rpc.mockImplementation((name: string) => ({
    abortSignal: async () =>
      envelope(
        name === 'claim_sync_job'
          ? context
          : name === 'observe_sync_connection'
            ? { ...context, version: 2, connection: { ...context.connection, version: 2 } }
            : null,
      ),
  }));
  expect(await runSyncSlice(id)).toEqual({ batches: 1, finished: true });
  expect(mocks.rpc).toHaveBeenCalledWith(
    'commit_sync_batch',
    expect.objectContaining({ p_version: 2 }),
  );
  const observed = mocks.rpc.mock.calls.find(([name]) => name === 'observe_sync_connection')![1];
  expect(observed).not.toHaveProperty('p_session_aal');
  expect(observed).not.toHaveProperty('p_actor_user_id');
});

test('US-04-05: indisponibilidade do banco, consentimento revogado e quota nunca escrevem lote', async () => {
  for (const [status, executionStatus, code] of [
    ['OUTDATED', 'SITE_NOT_AVAILABLE', 'PROVIDER_UNAVAILABLE'],
    ['LOGIN_ERROR', 'INVALID_CREDENTIALS', 'AUTHORIZATION_REQUIRED'],
    ['OUTDATED', 'USER_AUTHORIZATION_REVOKED', 'AUTHORIZATION_REQUIRED'],
  ] as const) {
    mocks.rpc.mockClear();
    api.getItem.mockResolvedValue({ id, connector: { id: 10 }, status, executionStatus });
    await runSyncSlice(id);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'release_sync_job',
      expect.objectContaining({ p_error_code: code }),
    );
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'commit_sync_batch')).toBe(false);
  }
  for (const seconds of [null, 3600]) {
    api.getItem.mockRejectedValue(new PluggyError('QUOTA_BLOCKED', seconds));
    await runSyncSlice(id);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'release_sync_job',
      expect.objectContaining({
        p_error_code: 'QUOTA_BLOCKED',
        p_retry_after_seconds: seconds ?? undefined,
      }),
    );
  }
  for (const code of ['CREDENTIALS_REQUIRED', 'PROVIDER_REJECTED'] as const) {
    api.getItem.mockRejectedValue(new PluggyError(code));
    await runSyncSlice(id);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'release_sync_job',
      expect.objectContaining({ p_error_code: code }),
    );
  }
  expect(api.listAccounts).not.toHaveBeenCalled();
});

test('US-04-05: margem menor que trinta segundos cede antes de nova chamada sem marcar falha', async () => {
  let elapsed = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => elapsed);
  api.getItem.mockImplementation(async () => {
    elapsed = 211000;
    await mocks.api.mock.calls.at(-1)![2].reserve();
    return { id, connector: { id: 10 }, status: 'UPDATED', executionStatus: 'SUCCESS' };
  });
  try {
    expect(await runSyncSlice(id)).toEqual({ batches: 0, finished: false });
    expect(mocks.rpc).toHaveBeenCalledWith(
      'release_sync_job',
      expect.objectContaining({ p_error_code: undefined, p_retry_after_seconds: undefined }),
    );
    expect(api.getConnector).not.toHaveBeenCalled();
    expect(api.listAccounts).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test('US-04-05: lease perdida na reserva encerra sem liberar posse de outro worker', async () => {
  api.getItem.mockRejectedValue(new Error('LEASE_LOST'));
  expect(await runSyncSlice(id)).toEqual({ batches: 0, finished: false });
  expect(mocks.rpc.mock.calls.some(([name]) => name === 'release_sync_job')).toBe(false);
  expect(api.listAccounts).not.toHaveBeenCalled();
});

test('US-04-05: 429 encerra a fatia sem adquirir outro job do mesmo slot', async () => {
  api.getItem.mockRejectedValue(new PluggyRateLimitError(7200));
  expect(await runSyncSlice()).toEqual({ batches: 0, finished: false });
  expect(api.getItem).toHaveBeenCalledTimes(1);
  expect(mocks.rpc.mock.calls.filter(([name]) => name === 'claim_sync_job')).toHaveLength(1);
  expect(mocks.rpc).toHaveBeenCalledWith(
    'release_sync_job',
    expect.objectContaining({ p_error_code: 'RATE_LIMITED', p_retry_after_seconds: 7200 }),
  );
});
