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
const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const reservation = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  rpc: vi.fn(),
  abortSignal: vi.fn(),
  read: vi.fn(),
  readSignal: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/lib/env/server', () => ({ env: { APP_BASE_URL: 'http://127.0.0.1:3000' } }));
vi.mock('@/server/db/service', () => ({ createServiceClient: () => ({ rpc: mocks.read }) }));

function request(value: unknown = body, requestOrigin = origin, signal?: AbortSignal) {
  return new Request(`${origin}/api/reports/export`, {
    method: 'POST',
    headers: { origin: requestOrigin, 'content-type': 'application/json' },
    body: JSON.stringify(value),
    ...(signal ? { signal } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({
    client: { rpc: mocks.rpc },
    claims: { aal: 'aal2' },
    membership: {
      user_id: actor,
      shared_policy_accepted_at: '2026-11-19T00:00:00Z',
      accepted_policy_version: 1,
      shared_policy_version: 1,
    },
  });
  mocks.rpc.mockReturnValue({ abortSignal: mocks.abortSignal });
  mocks.abortSignal.mockResolvedValue({
    error: null,
    data: { ok: true, data: { reservationId: reservation }, version: 1, correlationId: actor },
  });
  mocks.read.mockReturnValue({ abortSignal: mocks.readSignal });
  mocks.readSignal.mockResolvedValue({
    error: null,
    data: { ok: true, data, version: 1, correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
  });
});

it('consulta uma página com sessão privada, filtros intactos e resposta sem cache', async () => {
  const result = await POST(request());
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  const output = await result.json();
  expect(output).toMatchObject({ ok: true, data });
  expect(JSON.stringify(output).includes(reservation)).toBe(false);
  expect(mocks.rpc).toHaveBeenCalledWith('reserve_financial_export', {
    p_filters: filters,
    p_cursor: null,
  });
  expect(mocks.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith('read_reserved_financial_export', {
    p_actor_user_id: actor,
    p_session_aal: 'aal2',
    p_reservation_id: reservation,
  });
  expect(mocks.readSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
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

it('US-11-03: informa limite persistido e prazo sem reproduzir detalhes internos', async () => {
  mocks.abortSignal.mockResolvedValueOnce({
    error: null,
    data: {
      ok: false,
      code: 'RATE_LIMITED',
      message: 'detalhe-interno-sintetico',
      retryAfterSeconds: 95,
      correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    },
  });
  const result = await POST(request());
  expect(result.status).toBe(429);
  expect(result.headers.get('retry-after')).toBe('95');
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  const body = await result.json();
  expect(body).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryAfterSeconds: 95 });
  expect(JSON.stringify(body)).not.toContain('detalhe-interno-sintetico');
  expect(mocks.read).not.toHaveBeenCalled();
});

it('US-11-03: não usa o serviço após cancelamento ou envia uma reserva do navegador', async () => {
  const controller = new AbortController();
  mocks.abortSignal.mockImplementationOnce(async () => {
    controller.abort();
    return {
      error: null,
      data: { ok: true, data: { reservationId: reservation }, version: 1, correlationId: actor },
    };
  });
  await POST(request(body, origin, controller.signal));
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('reserve_financial_export', {
    p_filters: filters,
    p_cursor: null,
  });
  expect(mocks.read).not.toHaveBeenCalled();
  expect((await POST(request({ ...body, reservationId: reservation }))).status).toBe(400);
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(mocks.read).not.toHaveBeenCalled();
});

it('US-11-03 / CT-40: exportação não repassa propriedades internas do banco', async () => {
  const canary = 'sentinela-sintetica-resposta-privada';
  mocks.readSignal.mockResolvedValueOnce({
    error: null,
    data: {
      ok: true,
      data: { ...data, internalDetails: canary },
      internalDetails: canary,
      version: 1,
      correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    },
  });
  const result = await POST(request());
  expect(result.status).toBe(200);
  const output = await result.json();
  expect(output).toMatchObject({ ok: true, data });
  expect(JSON.stringify(output).includes(canary)).toBe(false);
});
