import { beforeEach, expect, test, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { readEnv } from '@/lib/env/schema';
import { createPluggyClient } from '@/server/pluggy/client';
import { createPluggyBudget, PluggyBudgetYield } from '@/server/pluggy/budget';

const mocks = vi.hoisted(() => ({ service: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/db/service', () => ({ createServiceClient: mocks.service }));
const id = '11111111-1111-4111-8111-111111111111';
const config = readEnv({
  PLUGGY_MODE: 'sandbox',
  PLUGGY_A_CLIENT_ID: 'synthetic-id',
  PLUGGY_A_CLIENT_SECRET: 'synthetic-secret',
  PLUGGY_DAILY_CALL_LIMIT: '5',
});
const envelope = (data: unknown) => ({
  data: { ok: true, data, version: 1, correlationId: id },
  error: null,
});
const failure = (code: string, retryAfterSeconds?: number) => ({
  data: {
    ok: false,
    code,
    message: 'Não repassar detalhes externos.',
    correlationId: id,
    retryAfterSeconds,
  },
  error: null,
});
const reserved = { used: 1, limit: 5, remaining: 4 };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.service.mockReturnValue({ rpc: mocks.rpc });
  mocks.rpc.mockReturnValue({ abortSignal: async () => envelope(reserved) });
});

test('US-04-05: mock ignora configuração e não inicia cliente de banco ou chamadas externas', async () => {
  const budget = createPluggyBudget('A', { ...config, PLUGGY_MODE: 'mock' });
  await budget.reserve();
  await budget.defer(60);
  expect(mocks.service).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

test('US-04-05: falta de guardrail externo bloqueia antes de banco e fetch', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    const unset = { ...config, PLUGGY_DAILY_CALL_LIMIT: undefined };
    const api = createPluggyClient('A', unset, createPluggyBudget('A', unset));
    await expect(api.getItem(id)).rejects.toMatchObject({
      code: 'QUOTA_BLOCKED',
      retryable: false,
      retryAfterSeconds: null,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-05: capability é lida a cada reserva; null cede execução sem omitir a lease', async () => {
  let version = 1;
  const budget = createPluggyBudget('A', config, { rpc: mocks.rpc }, () =>
    version === 3 ? null : { jobId: id, leaseToken: id, version },
  );
  await budget.reserve();
  version = 2;
  await budget.reserve();
  expect(mocks.rpc.mock.calls[0]).toEqual([
    'reserve_pluggy_call',
    {
      p_mode: 'sandbox',
      p_slot: 'A',
      p_daily_limit: 5,
      p_job_id: id,
      p_lease_token: id,
      p_version: 1,
    },
  ]);
  expect(mocks.rpc.mock.calls[1][1]).toMatchObject({ p_version: 2 });
  version = 3;
  await expect(budget.reserve()).rejects.toBeInstanceOf(PluggyBudgetYield);
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
});

test('US-04-05: quota/cooldown e falha de persistência fecham antes do HTTP', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    for (const [code, seconds] of [
      ['QUOTA_BLOCKED', 3600],
      ['RATE_LIMITED', 120],
    ] as const) {
      mocks.rpc.mockReturnValue({ abortSignal: async () => failure(code, seconds) });
      const budget = createPluggyBudget('A', config);
      await expect(createPluggyClient('A', config, budget).getItem(id)).rejects.toMatchObject({
        code,
        retryable: true,
        retryAfterSeconds: seconds,
      });
    }
    for (const result of [
      { data: null, error: { message: 'do not expose' } },
      envelope({ used: -1 }),
      null,
    ]) {
      mocks.rpc.mockReturnValue({ abortSignal: async () => result });
      await expect(
        createPluggyClient('A', config, createPluggyBudget('A', config)).getItem(id),
      ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    }
    mocks.rpc.mockReturnValue({
      abortSignal: async () => {
        throw new Error('synthetic-private-database-error');
      },
    });
    await expect(
      createPluggyClient('A', config, createPluggyBudget('A', config)).getItem(id),
    ).rejects.toMatchObject({ message: 'PROVIDER_UNAVAILABLE' });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-05: reserva conserva bloqueios e perda de capability sem consumir HTTP', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    for (const code of [
      'CREDENTIALS_REQUIRED',
      'AUTHORIZATION_REQUIRED',
      'PROVIDER_REJECTED',
      'FORBIDDEN',
      'CONSENT_EXPIRED',
      'LEASE_LOST',
      'VERSION_CONFLICT',
    ]) {
      mocks.rpc.mockReturnValue({ abortSignal: async () => failure(code) });
      const operation = createPluggyClient('A', config, createPluggyBudget('A', config)).getItem(
        id,
      );
      if (['CREDENTIALS_REQUIRED', 'AUTHORIZATION_REQUIRED', 'PROVIDER_REJECTED'].includes(code))
        await expect(operation).rejects.toMatchObject({ code, retryable: false });
      else await expect(operation).rejects.toThrow(code);
    }
    expect(fetch).not.toHaveBeenCalled();
    mocks.rpc.mockReturnValue({
      abortSignal: async () => ({ data: null, error: { message: 'private-database-detail' } }),
    });
    await expect(createPluggyBudget('A', config).defer(120)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      message: 'PROVIDER_UNAVAILABLE',
    });
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-05: 429 compartilha cooldown entre itens e execuções do mesmo slot', async () => {
  let now = Date.parse('2026-11-10T12:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  let blockedUntil = 0;
  let used = 0;
  let auth = 0;
  let reads = 0;
  mocks.rpc.mockImplementation((name: string, args: { p_retry_after_seconds?: number }) => ({
    abortSignal: async () => {
      if (name === 'defer_pluggy_calls') {
        blockedUntil = Math.max(blockedUntil, now + args.p_retry_after_seconds! * 1000);
        return envelope({});
      }
      if (now < blockedUntil)
        return failure('RATE_LIMITED', Math.ceil((blockedUntil - now) / 1000));
      return envelope({ used: ++used, limit: 5, remaining: 5 - used });
    },
  }));
  server.use(
    http.post('https://api.pluggy.ai/auth', () => {
      auth++;
      return HttpResponse.json({ apiKey: 'synthetic-key' });
    }),
    http.get('https://api.pluggy.ai/items/:id', ({ params }) => {
      reads++;
      return reads === 1
        ? new HttpResponse(null, { status: 429, headers: { 'Retry-After': '7200' } })
        : HttpResponse.json({ id: params.id, connector: { id: 10 }, status: 'UPDATED' });
    }),
  );
  try {
    await expect(
      createPluggyClient('A', config, createPluggyBudget('A', config)).getItem(id),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 7200 });
    const secondId = '77777777-7777-4777-8777-777777777777';
    await expect(
      createPluggyClient('A', config, createPluggyBudget('A', config)).getItem(secondId),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 7200 });
    expect(auth).toBe(1);
    expect(reads).toBe(1);
    expect(used).toBe(2);
    now += 7200000;
    expect(
      (await createPluggyClient('A', config, createPluggyBudget('A', config)).getItem(secondId)).id,
    ).toBe(secondId);
    expect(used).toBe(4);
    expect(mocks.rpc).toHaveBeenCalledWith('defer_pluggy_calls', {
      p_mode: 'sandbox',
      p_slot: 'A',
      p_retry_after_seconds: 7200,
    });
  } finally {
    clock.mockRestore();
  }
});
