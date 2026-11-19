import { beforeEach, expect, test, vi } from 'vitest';
import { POST as webhook } from '@/app/api/webhooks/pluggy/[slot]/route';
import { POST as resume } from '@/app/api/sync/jobs/[id]/resume/route';
import { POST as requestSync } from '@/app/api/sync/connections/[id]/request/route';
import { GET as daily } from '@/app/api/cron/daily/route';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  service: vi.fn(),
  after: vi.fn(),
  worker: vi.fn(),
  removeEvidence: vi.fn(),
  access: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/server', () => ({ after: mocks.after }));
vi.mock('@/server/db/service', () => ({ createServiceClient: mocks.service }));
vi.mock('@/server/pluggy/worker', () => ({ runSyncSlice: mocks.worker }));
vi.mock('@/server/evidence', () => ({ finishReadyFinancialEvidenceRemoval: mocks.removeEvidence }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/lib/env/server', () => ({
  env: {
    APP_ENV: 'test',
    PLUGGY_MODE: 'mock',
    APP_BASE_URL: 'http://127.0.0.1:3000',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_SECRET_KEY: 'synthetic-service-key',
    PLUGGY_A_WEBHOOK_SECRET: 'synthetic-private-webhook-A-123456789',
    PLUGGY_B_WEBHOOK_SECRET: 'synthetic-private-webhook-B-123456789',
    CRON_SECRET: 'synthetic-private-cron-123456789',
  },
}));
const id = '11111111-1111-4111-8111-111111111111';
const envelope = (data: unknown) => ({
  error: null,
  data: { ok: true, data, version: 2, correlationId: id },
});
const event = { event: 'item/updated', eventId: 'external-event', itemId: id, clientId: 'mock-A' };
const payload = (value: unknown, headers: Record<string, string> = {}) =>
  new Request('http://127.0.0.1:3000/api/webhooks/pluggy/A', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Pluggy-Secret': 'synthetic-private-webhook-A-123456789',
      ...headers,
    },
    body: JSON.stringify(value),
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.service.mockImplementation(() => ({ rpc: mocks.rpc }));
  mocks.rpc.mockReturnValue({
    abortSignal: async () => envelope({ jobId: id, receiptId: id, duplicate: false }),
  });
  mocks.access.mockResolvedValue({
    membership: {
      user_id: id,
      household_id: id,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
    claims: { aal: 'aal2' },
  });
});
test('US-04-04: webhook só responde ACK após persistência e after não bloqueia a entrega', async () => {
  let complete: (value: unknown) => void = () => {};
  mocks.rpc.mockReturnValue({
    abortSignal: (signal: AbortSignal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      return new Promise((resolve) => {
        complete = resolve;
      });
    },
  });
  const pending = webhook(payload(event), { params: Promise.resolve({ slot: 'A' }) });
  await vi.waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
  expect(mocks.after).not.toHaveBeenCalled();
  complete(envelope({ jobId: id, receiptId: id, duplicate: false }));
  const result = await pending;
  expect(result.status).toBe(202);
  expect(await result.json()).toEqual({ accepted: true });
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect(mocks.rpc).toHaveBeenCalledWith(
    'receive_pluggy_event',
    expect.objectContaining({
      p_slot: 'A',
      p_mode: 'mock',
      p_item_id: id,
      p_event_id: 'external-event',
    }),
  );
  expect(mocks.after).toHaveBeenCalledTimes(1);
  expect(mocks.worker).not.toHaveBeenCalled();
  await mocks.after.mock.calls[0][0]();
  expect(mocks.worker).toHaveBeenCalledWith(id);
});
test('US-04-04: segredo, slot, Client ID e schema são conferidos antes de agendar', async () => {
  expect(
    (
      await webhook(payload(event, { 'X-Pluggy-Secret': 'wrong' }), {
        params: Promise.resolve({ slot: 'A' }),
      })
    ).status,
  ).toBe(401);
  expect((await webhook(payload(event), { params: Promise.resolve({ slot: 'C' }) })).status).toBe(
    404,
  );
  expect(
    (
      await webhook(payload({ ...event, clientId: 'other-app' }), {
        params: Promise.resolve({ slot: 'A' }),
      })
    ).status,
  ).toBe(202);
  expect(
    (
      await webhook(payload({ event: 'payment_request/updated', clientId: 'mock-A' }), {
        params: Promise.resolve({ slot: 'A' }),
      })
    ).status,
  ).toBe(202);
  expect(
    (
      await webhook(payload({ ...event, itemId: 'bad' }), {
        params: Promise.resolve({ slot: 'A' }),
      })
    ).status,
  ).toBe(400);
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.after).not.toHaveBeenCalled();
});
test('US-04-04: falha de persistência é temporária e não confirma receipt inexistente', async () => {
  mocks.rpc.mockReturnValue({
    abortSignal: async () => ({ error: { message: 'SQL segredo' }, data: null }),
  });
  const result = await webhook(payload(event), { params: Promise.resolve({ slot: 'A' }) });
  expect(result.status).toBe(503);
  expect(await result.text()).not.toMatch(/SQL|segredo/);
  expect(mocks.after).not.toHaveBeenCalled();
});
test('US-04-04: RPC interrompido pelo orçamento total retorna 503 sem ACK falso', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds: number) => {
    expect(milliseconds).toBe(8000);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Aborted', 'AbortError')), 5);
    return controller.signal;
  });
  mocks.rpc.mockReturnValue({
    abortSignal: (signal: AbortSignal) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
  });
  try {
    const result = await webhook(payload(event), { params: Promise.resolve({ slot: 'A' }) });
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ accepted: false });
    expect(mocks.after).not.toHaveBeenCalled();
  } finally {
    timeout.mockRestore();
  }
});
test('US-04-04: cron valida Bearer e nunca aceita token na URL', async () => {
  expect(
    (
      await daily(
        new Request('http://127.0.0.1:3000/api/cron/daily?token=synthetic-private-cron-123456789'),
      )
    ).status,
  ).toBe(401);
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
    abortSignal: async () => envelope(dailyWork[name]),
  }));
  expect(
    (
      await daily(
        new Request('http://127.0.0.1:3000/api/cron/daily', {
          headers: { Authorization: 'Bearer synthetic-private-cron-123456789' },
        }),
      )
    ).status,
  ).toBe(202);
  expect(mocks.rpc).toHaveBeenCalledWith('enqueue_daily_sync', { p_mode: 'mock' });
});
test('US-07-02: cron único drena lotes restantes mesmo sem novas linhas no primeiro lote', async () => {
  const remaining = [true, true, false];
  const calendar = vi.fn();
  mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
    abortSignal: async () => {
      if (name !== 'advance_recurrence_horizons') return envelope(dailyWork[name]);
      calendar();
      return envelope({ generated: 0, hasMore: remaining.shift() });
    },
  }));
  const result = await daily(
    new Request('http://127.0.0.1:3000/api/cron/daily', {
      headers: { Authorization: 'Bearer synthetic-private-cron-123456789' },
    }),
  );
  expect(result.status).toBe(202);
  expect(calendar).toHaveBeenCalledTimes(3);
  expect(mocks.after).toHaveBeenCalledTimes(1);
});
test('US-07-02: cron avança os vencimentos e preserva a sincronização já agendada em caso de erro', async () => {
  const request = () =>
    new Request('http://127.0.0.1:3000/api/cron/daily', {
      headers: { Authorization: 'Bearer synthetic-private-cron-123456789' },
    });
  mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
    abortSignal: async () => envelope(dailyWork[name]),
  }));
  expect((await daily(request())).status).toBe(202);
  expect(mocks.rpc).toHaveBeenCalledWith('advance_recurrence_horizons');
  expect(mocks.after).toHaveBeenCalledTimes(1);

  mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
    abortSignal: async () =>
      name === 'advance_recurrence_horizons'
        ? { error: { code: 'TIMEOUT' }, data: null }
        : envelope(dailyWork[name]),
  }));
  expect((await daily(request())).status).toBe(503);
  expect(mocks.after).toHaveBeenCalledTimes(2);
});
test('US-04-04: retomada rejeita Origin divergente antes de usar sessão; AAL2 e aceite são obrigatórios', async () => {
  const request = (origin: string) =>
    new Request('http://127.0.0.1:3000/api/sync/jobs/one/resume', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 2, key: id }),
    });
  expect(
    (await resume(request('https://evil.test'), { params: Promise.resolve({ id }) })).status,
  ).toBe(403);
  expect(mocks.access).not.toHaveBeenCalled();
  mocks.access.mockRejectedValueOnce(new Error('MFA_REQUIRED'));
  expect(
    (await resume(request('http://127.0.0.1:3000'), { params: Promise.resolve({ id }) })).status,
  ).toBe(403);
  mocks.rpc.mockReturnValue({ abortSignal: async () => envelope({ jobId: id, state: 'PENDING' }) });
  const result = await resume(request('http://127.0.0.1:3000'), {
    params: Promise.resolve({ id }),
  });
  expect(result.status).toBe(202);
  expect(mocks.rpc).toHaveBeenCalledWith('resume_sync_job', {
    p_actor_user_id: id,
    p_session_aal: 'aal2',
    p_job_id: id,
    p_version: 2,
    p_key: id,
  });
});
test('US-04-04: dono agenda busca autenticada com versão, chave e intervalo explícitos', async () => {
  mocks.rpc.mockReturnValue({ abortSignal: async () => envelope({ jobId: id, state: 'PENDING' }) });
  const request = new Request('http://127.0.0.1:3000/api/sync/connections/one/request', {
    method: 'POST',
    headers: { Origin: 'http://127.0.0.1:3000', 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 3, key: id, from: '2026-01-01', to: '2026-11-10' }),
  });
  expect((await requestSync(request, { params: Promise.resolve({ id }) })).status).toBe(202);
  expect(mocks.rpc).toHaveBeenCalledWith('request_connection_sync', {
    p_actor_user_id: id,
    p_session_aal: 'aal2',
    p_connection_id: id,
    p_version: 3,
    p_key: id,
    p_from: '2026-01-01',
    p_to: '2026-11-10',
  });
});
test('US-04-04: retomada interrompida é falha transitória; dados inválidos são corrigíveis pelo usuário', async () => {
  const request = (value: unknown) =>
    new Request('http://127.0.0.1:3000/api/sync/jobs/one/resume', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:3000', 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
  mocks.rpc.mockReturnValue({
    abortSignal: async () => {
      throw new DOMException('Aborted', 'AbortError');
    },
  });
  const interrupted = await resume(request({ version: 2, key: id }), {
    params: Promise.resolve({ id }),
  });
  expect(interrupted.status).toBe(503);
  expect(await interrupted.json()).toEqual({ code: 'PROVIDER_UNAVAILABLE' });
  const invalid = await resume(request({ version: 0, key: id }), {
    params: Promise.resolve({ id }),
  });
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ code: 'VALIDATION_ERROR' });
});

test('US-08-04: cron finaliza anexos reclamados e mantém sincronização se a remoção falhar', async () => {
  const request = () =>
    new Request('http://127.0.0.1:3000/api/cron/daily', {
      headers: { Authorization: 'Bearer synthetic-private-cron-123456789' },
    });
  const queued = {
    id,
    path: '22222222-2222-4222-8222-222222222222/' + id,
    version: 3,
  };
  mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
    abortSignal: async () =>
      envelope(name === 'claim_financial_evidence_cleanup' ? { rows: [queued] } : dailyWork[name]),
  }));
  mocks.removeEvidence.mockResolvedValueOnce({
    ok: true,
    data: { id },
    version: 4,
    correlationId: id,
  });
  expect((await daily(request())).status).toBe(202);
  expect(mocks.rpc).toHaveBeenCalledWith('claim_financial_evidence_cleanup', { p_limit: 20 });
  expect(mocks.removeEvidence).toHaveBeenCalledExactlyOnceWith(queued, expect.any(AbortSignal));
  mocks.removeEvidence.mockResolvedValueOnce({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
    message: 'Não foi possível remover.',
    correlationId: id,
  });
  expect((await daily(request())).status).toBe(503);
  expect(mocks.after).toHaveBeenCalledTimes(2);
});

const cronRequest = () =>
  new Request('http://127.0.0.1:3000/api/cron/daily', {
    headers: { Authorization: 'Bearer synthetic-private-cron-123456789' },
  });
const dailyWork = {
  begin_daily_operation: { runId: id },
  enqueue_daily_sync: { scheduled: 2 },
  advance_recurrence_horizons: { generated: 0, hasMore: false },
  claim_financial_evidence_cleanup: { rows: [] },
  clean_operational_history: { removed: 2, redacted: 3 },
  finish_daily_operation: { finished: true },
};

test('US-11-01: próximo disparo conclui o calendário após dez lotes sem novas ocorrências', async () => {
  using log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let batches = 0;
  mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
    abortSignal: async () =>
      envelope(
        name === 'advance_recurrence_horizons'
          ? { generated: 0, hasMore: ++batches <= 10 }
          : dailyWork[name],
      ),
  }));
  const partial = await daily(cronRequest());
  expect(partial.status).toBe(503);
  expect(await partial.json()).toEqual({ accepted: false });
  expect(batches).toBe(10);
  expect(mocks.rpc).toHaveBeenLastCalledWith('finish_daily_operation', {
    p_run_id: id,
    p_success: false,
  });
  expect(log).toHaveBeenCalledOnce();

  const completed = await daily(cronRequest());
  expect(completed.status).toBe(202);
  expect(await completed.json()).toEqual({ accepted: true });
  expect(batches).toBe(11);
  expect(mocks.rpc).toHaveBeenLastCalledWith('finish_daily_operation', {
    p_run_id: id,
    p_success: true,
  });
  expect(mocks.after).toHaveBeenCalledTimes(2);
});

test('US-11-01: cron persiste início antes do trabalho e registra término para o mesmo run', async () => {
  let begin: (value: unknown) => void = () => {};
  mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
    abortSignal: async () => {
      if (name === 'begin_daily_operation') return new Promise((resolve) => (begin = resolve));
      return envelope(dailyWork[name]);
    },
  }));
  const pending = daily(cronRequest());
  await vi.waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
  expect(mocks.rpc).toHaveBeenCalledWith('begin_daily_operation');
  expect(mocks.after).not.toHaveBeenCalled();
  begin(envelope(dailyWork.begin_daily_operation));
  const response = await pending;
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ accepted: true });
  expect(mocks.rpc).toHaveBeenCalledWith('clean_operational_history', { p_limit: 100 });
  expect(mocks.rpc).toHaveBeenLastCalledWith('finish_daily_operation', {
    p_run_id: id,
    p_success: true,
  });
});

test.each([
  ['begin_daily_operation', null],
  ['clean_operational_history', false],
  ['finish_daily_operation', true],
] as const)(
  'US-11-01 / CT-19, CT-40: %s indisponível não confirma rotina e não expõe detalhes',
  async (failed, success) => {
    using log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
      abortSignal: async () => {
        if (name === failed) throw new Error('internal-sensitive-detail');
        return envelope(dailyWork[name]);
      },
    }));
    const response = await daily(cronRequest());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ accepted: false });
    expect(JSON.stringify(log.mock.calls)).not.toContain('internal-sensitive-detail');
    if (success === null) {
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(mocks.after).not.toHaveBeenCalled();
    } else {
      expect(mocks.after).toHaveBeenCalledOnce();
      expect(mocks.rpc).toHaveBeenLastCalledWith('finish_daily_operation', {
        p_run_id: id,
        p_success: success,
      });
    }
  },
);

test('US-11-01: timeout real do fetch de Storage permite persistir a falha parcial', async () => {
  const evidence = await vi.importActual<typeof import('@/server/evidence')>('@/server/evidence');
  const db = await vi.importActual<typeof import('@/server/db/service')>('@/server/db/service');
  const deadlines: AbortController[] = [];
  using timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  const fetchStorage = vi.fn<typeof fetch>((_input, init) => {
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  });
  vi.stubGlobal('fetch', fetchStorage);
  try {
    mocks.service.mockImplementation((signal?: AbortSignal) => ({
      rpc: mocks.rpc,
      storage: db.createServiceClient(signal).storage,
    }));
    mocks.removeEvidence.mockImplementationOnce(evidence.finishReadyFinancialEvidenceRemoval);
    const row = { id, path: id + '/' + id, version: 3 };
    mocks.rpc.mockImplementation((name: keyof typeof dailyWork) => ({
      abortSignal: async () =>
        envelope(name === 'claim_financial_evidence_cleanup' ? { rows: [row] } : dailyWork[name]),
    }));
    const pending = daily(cronRequest());
    await vi.waitFor(() => expect(fetchStorage).toHaveBeenCalledOnce());
    const deadline = deadlines.find(
      ({ signal }) => signal === fetchStorage.mock.calls[0][1]?.signal,
    );
    expect(deadline).toBeDefined();
    deadline?.abort();
    expect((await pending).status).toBe(503);
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      'finish_delete_financial_evidence',
      expect.anything(),
    );
    expect(mocks.rpc).toHaveBeenLastCalledWith('finish_daily_operation', {
      p_run_id: id,
      p_success: false,
    });
  } finally {
    vi.unstubAllGlobals();
    timeout.mockRestore();
  }
});
