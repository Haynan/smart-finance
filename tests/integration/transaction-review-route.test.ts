import { beforeEach, expect, test, vi } from 'vitest';
import { GET } from '@/app/api/transactions/route';
import { reviewId } from '../fixtures/transaction-review';

const mocks = vi.hoisted(() => ({ access: vi.fn(), read: vi.fn() }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/transaction-review', () => ({ readTransactionReview: mocks.read }));
const request = (query = '') => new Request(`http://127.0.0.1:3000/api/transactions${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({
    client: { session: 'JWT verificado' },
    membership: {
      household_id: reviewId,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
  });
  mocks.read.mockResolvedValue({ rows: [], count: 52, lastPage: 2 });
});

test('GET usa família da sessão, filtros validados e paginação de 50 sem cache', async () => {
  const result = await GET(request('?periodo=2026-11&pagina=2&origem=CSV'));
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(mocks.access).toHaveBeenCalledWith();
  expect(mocks.read).toHaveBeenCalledWith(
    { session: 'JWT verificado' },
    reviewId,
    expect.objectContaining({ period: '2026-11-01', page: 2, source: 'CSV' }),
  );
  expect(await result.json()).toMatchObject({
    ok: true,
    rows: [],
    count: 52,
    page: 2,
    lastPage: 2,
    pageSize: 50,
  });
});

test.each([
  '?pagina=0',
  '?periodo=2026-13',
  '?origem=CSV&origem=OFX',
  '?householdId=outra-familia',
])('GET rejeita query inválida sem consultar dados: %s', async (query) => {
  const result = await GET(request(query));
  expect(result.status).toBe(400);
  expect(await result.json()).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(mocks.read).not.toHaveBeenCalled();
});

test.each([
  ['AUTH_REQUIRED', 401],
  ['MFA_REQUIRED', 403],
  ['FORBIDDEN', 403],
  ['detalhe SQL privado', 503],
])('GET nega sessão inadequada ou falha segura: %s', async (reason, status) => {
  mocks.access.mockRejectedValue(new Error(String(reason)));
  const result = await GET(request());
  expect(result.status).toBe(status);
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect(await result.text()).not.toContain('detalhe SQL privado');
  expect(mocks.read).not.toHaveBeenCalled();
});

test('GET exige política compartilhada aceita e não transforma falha em fila vazia', async () => {
  mocks.access.mockResolvedValue({
    membership: {
      household_id: reviewId,
      shared_policy_accepted_at: null,
      accepted_policy_version: null,
      shared_policy_version: 'v1',
    },
  });
  expect((await GET(request())).status).toBe(403);
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.access.mockResolvedValue({
    client: {},
    membership: {
      household_id: reviewId,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
  });
  mocks.read.mockResolvedValue(null);
  const result = await GET(request());
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({ ok: false, code: 'PROVIDER_UNAVAILABLE' });
});
