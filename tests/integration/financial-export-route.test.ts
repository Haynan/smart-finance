import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/reports/export/route';

const origin = 'http://127.0.0.1:3000';
const filters = {
  dataset: 'TRANSACTIONS',
  from: '2045-03-01',
  to: '2045-03-01',
  origin: 'CSV',
  status: 'POSTED',
};
const body = { filters, cursor: null };
const data = {
  rows: [],
  next: null,
  source: { total: 0, stamp: 'a'.repeat(64) },
};
const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), abortSignal: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/lib/env/server', () => ({ env: { APP_BASE_URL: 'http://127.0.0.1:3000' } }));

function request(value: unknown = body, requestOrigin = origin) {
  return new Request(`${origin}/api/reports/export`, {
    method: 'POST',
    headers: { origin: requestOrigin, 'content-type': 'application/json' },
    body: JSON.stringify(value),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({
    client: { rpc: mocks.rpc },
    membership: {
      shared_policy_accepted_at: '2026-11-19T00:00:00Z',
      accepted_policy_version: 1,
      shared_policy_version: 1,
    },
  });
  mocks.rpc.mockReturnValue({ abortSignal: mocks.abortSignal });
  mocks.abortSignal.mockResolvedValue({
    error: null,
    data: { ok: true, data, version: 1, correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
  });
});

it('consulta uma página com sessão privada, filtros intactos e resposta sem cache', async () => {
  const result = await POST(request());
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(await result.json()).toMatchObject({ ok: true, data });
  expect(mocks.rpc).toHaveBeenCalledWith('read_financial_export', {
    p_filters: filters,
    p_cursor: null,
  });
  expect(mocks.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
});

it('rejeita origem alheia e filtros adulterados antes de consultar o banco', async () => {
  expect((await POST(request(body, 'https://fora.example'))).status).toBe(403);
  expect(mocks.access).not.toHaveBeenCalled();
  expect(
    (await POST(request({ ...body, filters: { ...filters, householdId: 'outro' } }))).status,
  ).toBe(400);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('preserva o gate de segundo fator na API de exportação', async () => {
  mocks.access.mockRejectedValueOnce(new Error('MFA_REQUIRED'));
  const result = await POST(request());
  expect(result.status).toBe(403);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
