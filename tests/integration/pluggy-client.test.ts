import { test, expect, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { readEnv } from '../../src/lib/env/schema';
import { createPluggyClient, type PluggyCallBudget } from '../../src/server/pluggy/client';

vi.mock('server-only', () => ({}));
const itemId = '11111111-1111-4111-8111-111111111111';
const config = readEnv({
  PLUGGY_MODE: 'sandbox',
  PLUGGY_A_CLIENT_ID: 'synthetic-id',
  PLUGGY_A_CLIENT_SECRET: 'synthetic-secret',
});
const allowedBudget = { reserve: async () => {}, defer: async () => {} };
function client(mode = config, budget: PluggyCallBudget = allowedBudget) {
  return createPluggyClient('A', mode, budget);
}

test('US-05-02: paymentData opcional fica apenas transitório e não depende de enriquecimento', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/v2/transactions', () =>
      HttpResponse.json({
        results: [
          {
            id: 'one',
            accountId,
            description: 'Compra sintética',
            amount: '-10.00',
            currencyCode: 'BRL',
            date: '2026-11-10',
            type: 'DEBIT',
            status: 'POSTED',
            paymentData: {
              receiver: {
                name: 'Nome igual',
                accountNumber: 'não guardar',
                documentNumber: { type: 'CPF', value: '012.345.678-90' },
              },
            },
          },
          {
            id: 'two',
            accountId,
            description: 'Compra sintética',
            amount: '-10.00',
            currencyCode: 'BRL',
            date: '2026-11-10',
            type: 'DEBIT',
            status: 'POSTED',
            paymentData: {
              receiver: {
                name: 'Nome igual',
                documentNumber: { type: 'CPF', value: '123.456.789-09' },
              },
            },
          },
          {
            id: 'three',
            accountId,
            description: 'Compra sintética',
            amount: '-10.00',
            currencyCode: 'BRL',
            date: '2026-11-10',
            type: 'DEBIT',
            status: 'POSTED',
            paymentData: { receiver: { documentNumber: { type: 'CPF', value: '***.456.789-**' } } },
          },
        ],
        next: null,
      }),
    ),
  );
  const result = await client().listTransactions(accountId, {});
  expect(result.results[0]).toHaveProperty('counterpartyDocument', {
    type: 'CPF',
    value: '01234567890',
  });
  expect(result.results[1]).toHaveProperty('counterpartyDocument', {
    type: 'CPF',
    value: '12345678909',
  });
  expect(result.results[2]).toHaveProperty('counterpartyDocument', null);
  expect(JSON.stringify(result)).not.toMatch(/paymentData|Nome igual|não guardar/);
});

test('US-04-05 / CT-20: fixture expirada é somente sintética e mock ignora orçamento e credenciais', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const reserve = vi.fn(async () => {
    throw new Error('must not call');
  });
  const defer = vi.fn(async () => {
    throw new Error('must not call');
  });
  try {
    const api = client({ ...config, PLUGGY_MODE: 'mock' }, { reserve, defer });
    const expired = '33333333-3333-4333-8333-333333333331';
    expect(await api.getItem(expired)).toMatchObject({
      id: expired,
      status: 'UPDATED',
      executionStatus: 'SUCCESS',
      consentExpiresAt: '2020-01-01T00:00:00Z',
    });
    expect(await api.listAccounts(expired)).toEqual([]);
    await expect(
      createPluggyClient('B', { ...config, PLUGGY_MODE: 'mock' }, { reserve, defer }).getItem(
        expired,
      ),
    ).rejects.toThrow('PROVIDER_UNAVAILABLE');
    await api.authenticate();
    await api.getItem(itemId);
    await api.getConnector(10);
    const accounts = await api.listAccounts(itemId);
    await api.listTransactions(accounts[0].id, {});
    await api.listBills(accounts[1].id, 1);
    expect(reserve).not.toHaveBeenCalled();
    expect(defer).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-05: reserva cada HTTP antes de autenticar, ler e reautenticar uma única vez', async () => {
  const calls: string[] = [];
  let reads = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () => {
      calls.push('auth');
      return HttpResponse.json({ apiKey: 'synthetic-key' });
    }),
    http.get(`https://api.pluggy.ai/items/${itemId}`, () => {
      calls.push('item');
      return ++reads === 1
        ? new HttpResponse(null, { status: 401 })
        : HttpResponse.json({ id: itemId, connector: { id: 10 }, status: 'UPDATED' });
    }),
  );
  const api = client(config, {
    reserve: async () => {
      calls.push('reserve');
    },
    defer: async () => {},
  });
  expect((await api.getItem(itemId)).id).toBe(itemId);
  expect(calls).toEqual([
    'reserve',
    'auth',
    'reserve',
    'item',
    'reserve',
    'auth',
    'reserve',
    'item',
  ]);
});

test('US-04-05: reserva negada impede HTTP inclusive na reautenticação', async () => {
  let authCalls = 0;
  let reads = 0;
  let reservations = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () => {
      authCalls++;
      return HttpResponse.json({ apiKey: 'synthetic-key' });
    }),
    http.get(`https://api.pluggy.ai/items/${itemId}`, () => {
      reads++;
      return new HttpResponse(null, { status: 401 });
    }),
  );
  const denied = new Error('QUOTA_BLOCKED');
  await expect(
    client(config, {
      reserve: async () => {
        if (++reservations === 3) throw denied;
      },
      defer: async () => {},
    }).getItem(itemId),
  ).rejects.toBe(denied);
  expect(authCalls).toBe(1);
  expect(reads).toBe(1);
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    // @ts-expect-error orçamento ausente em um chamador antigo deve falhar fechado também em runtime.
    await expect(createPluggyClient('A', config).getItem(itemId)).rejects.toMatchObject({
      code: 'QUOTA_BLOCKED',
    });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-05: 429 persiste maior cooldown documentado antes de devolver erro neutro', async () => {
  const deferred: number[] = [];
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
  );
  const api = client(config, {
    reserve: async () => {},
    defer: async (seconds) => {
      deferred.push(seconds);
    },
  });
  for (const [headers, seconds] of [
    [{ 'Retry-After': '60', 'RateLimit-Reset': '120' }, 120],
    [{ 'Retry-After': '120', 'RateLimit-Reset': '60' }, 120],
    [{ 'Retry-After': 'invalid', 'RateLimit-Reset': 'invalid' }, 60],
    [{}, 60],
  ] as const) {
    server.use(
      http.get(
        `https://api.pluggy.ai/items/${itemId}`,
        () => new HttpResponse(null, { status: 429, headers }),
      ),
    );
    await expect(api.getItem(itemId)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
      retryAfterSeconds: seconds,
      message: 'PROVIDER_UNAVAILABLE',
    });
    expect(deferred.at(-1)).toBe(seconds);
  }
  expect(deferred).toEqual([120, 120, 60, 60]);
});

test('US-04-05: falha ao persistir cooldown conserva 429 e não repete HTTP', async () => {
  let reads = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get(`https://api.pluggy.ai/items/${itemId}`, () => {
      reads++;
      return new HttpResponse(null, { status: 429, headers: { 'Retry-After': '7200' } });
    }),
  );
  const defer = vi.fn(async () => {
    throw new Error('synthetic-private-database-detail');
  });
  await expect(
    client(config, { reserve: async () => {}, defer }).getItem(itemId),
  ).rejects.toMatchObject({
    code: 'RATE_LIMITED',
    retryAfterSeconds: 7200,
    message: 'PROVIDER_UNAVAILABLE',
  });
  expect(defer).toHaveBeenCalledWith(7200);
  expect(reads).toBe(1);
});

test('US-04-05: hints fora do int32 são descartados sem truncar o limite válido', async () => {
  const now = Date.parse('2026-11-10T12:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const beyondInt32 = new Date(now + 2147483648 * 1000).toUTCString();
  const defer = vi.fn(async () => {});
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
  );
  const api = client(config, { reserve: async () => {}, defer });
  try {
    for (const [headers, expected] of [
      [{ 'Retry-After': '2147483648', 'RateLimit-Reset': '120' }, 120],
      [{ 'Retry-After': '9007199254740991', 'RateLimit-Reset': '2147483648' }, 60],
      [{ 'Retry-After': '2147483647' }, 2147483647],
      [{ 'Retry-After': beyondInt32, 'RateLimit-Reset': '180' }, 180],
      [{ 'Retry-After': beyondInt32 }, 60],
    ] as const) {
      server.use(
        http.get(
          `https://api.pluggy.ai/items/${itemId}`,
          () => new HttpResponse(null, { status: 429, headers }),
        ),
      );
      await expect(api.getItem(itemId)).rejects.toMatchObject({
        code: 'RATE_LIMITED',
        retryAfterSeconds: expected,
      });
      expect(defer).toHaveBeenLastCalledWith(expected);
    }
  } finally {
    clock.mockRestore();
  }
});

test('US-04-05: autenticação, rejeição permanente e indisponibilidade têm códigos sem conteúdo externo', async () => {
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
  );
  for (const [status, code, retryable] of [
    [401, 'CREDENTIALS_REQUIRED', false],
    [403, 'AUTHORIZATION_REQUIRED', false],
    [400, 'PROVIDER_REJECTED', false],
    [404, 'PROVIDER_REJECTED', false],
    [500, 'PROVIDER_UNAVAILABLE', true],
    [503, 'PROVIDER_UNAVAILABLE', true],
  ] as const) {
    server.use(
      http.get(`https://api.pluggy.ai/items/${itemId}`, () =>
        HttpResponse.json({ message: 'synthetic-secret-PAN-no-log' }, { status }),
      ),
    );
    await expect(client().getItem(itemId)).rejects.toMatchObject({
      code,
      retryable,
      message: 'PROVIDER_UNAVAILABLE',
    });
  }
  server.use(
    http.post('https://api.pluggy.ai/auth', () =>
      HttpResponse.json(
        { codeDescription: 'CLIENT_KEYS_UNAUTHORIZED', message: 'synthetic-secret' },
        { status: 401 },
      ),
    ),
  );
  await expect(client().authenticate()).rejects.toMatchObject({
    code: 'CREDENTIALS_REQUIRED',
    retryable: false,
    message: 'PROVIDER_UNAVAILABLE',
  });
});

test('US-04-04: IDs válidos removidos retornam lista vazia no mock sem HTTP', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    const api = client(readEnv({ PLUGGY_MODE: 'mock' }));
    const accountId = '33333333-3333-4333-8333-333333333333';
    const removedUuid = '77777777-7777-4777-8777-777777777777';
    const removedSynthetic = 'mock-A-BANK-999';
    expect(await api.listTransactions(accountId, { ids: [removedUuid] })).toEqual({
      results: [],
      nextAfter: null,
    });
    expect(await api.listTransactions(accountId, { ids: [removedSynthetic] })).toEqual({
      results: [],
      nextAfter: null,
    });
    const mixed = await api.listTransactions(accountId, {
      ids: ['mock-A-BANK-1', removedUuid, removedSynthetic],
    });
    expect(mixed.results.map((record) => record.id)).toEqual(['mock-A-BANK-1']);
    for (const id of ['desconhecido', 'mock-A-BANK-<script>', '../transactions'])
      await expect(api.listTransactions(accountId, { ids: [id] })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-04: cursor opaco decodificado é reencodado sem alterar URL ou filtros', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  const opaque = 'ab?c&d#e +/=';
  const seen: (string | null)[] = [];
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/v2/transactions', ({ request }) => {
      const url = new URL(request.url);
      expect(url.origin).toBe('https://api.pluggy.ai');
      expect(url.pathname).toBe('/v2/transactions');
      expect(url.hash).toBe('');
      expect(url.searchParams.get('accountId')).toBe(accountId);
      expect([...url.searchParams.keys()].sort()).toEqual(
        seen.length === 0 ? ['accountId'] : ['accountId', 'after'],
      );
      seen.push(url.searchParams.get('after'));
      return HttpResponse.json({
        results: [],
        next: seen.length === 1 ? `?${new URLSearchParams({ accountId, after: opaque })}` : null,
      });
    }),
  );
  const api = client();
  const first = await api.listTransactions(accountId, {});
  expect(first.nextAfter).toBe(opaque);
  expect(await api.listTransactions(accountId, { after: first.nextAfter! })).toEqual({
    results: [],
    nextAfter: null,
  });
  expect(seen).toEqual([null, opaque]);
});

test('US-04-04: V2 percorre três lotes com filtros estáveis e centavos JSON exatos', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  const cursors = [undefined, 'cursor+um/=', 'cursor+dois/='];
  const seen: (string | null)[] = [];
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/v2/transactions', ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect([...query.keys()].sort()).toEqual(
        query.has('after')
          ? ['accountId', 'after', 'dateFrom', 'dateTo']
          : ['accountId', 'dateFrom', 'dateTo'],
      );
      expect(query.get('accountId')).toBe(accountId);
      expect(query.get('dateFrom')).toBe('2025-11-09');
      expect(query.get('dateTo')).toBe('2026-11-09');
      const cursor = query.get('after');
      seen.push(cursor);
      const index = cursors.indexOf(cursor ?? undefined);
      expect(index).toBeGreaterThanOrEqual(0);
      const next =
        index === 2 ? null : `?${new URLSearchParams({ accountId, after: cursors[index + 1]! })}`;
      return new HttpResponse(
        `{"results":[{"id":"txn-${index + 1}","accountId":"${accountId}","description":"Compra sintética","amount":-9999999999999.99,"currencyCode":"BRL","type":"DEBIT","status":"POSTED","date":"2026-11-09"}],"next":${JSON.stringify(next)}}`,
        { headers: { 'Content-Type': 'application/json' } },
      );
    }),
  );
  const api = client();
  const ids: string[] = [];
  let after: string | undefined;
  do {
    const value = await api.listTransactions(accountId, {
      after,
      from: '2025-11-09',
      to: '2026-11-09',
    });
    expect(value.results[0].amount).toBe('-9999999999999.99');
    expect(value).not.toHaveProperty('total');
    ids.push(...value.results.map((entry) => entry.id));
    after = value.nextAfter ?? undefined;
  } while (after);
  expect(ids).toEqual(['txn-1', 'txn-2', 'txn-3']);
  expect(seen).toEqual([null, 'cursor+um/=', 'cursor+dois/=']);
});

test('US-04-04: V2 preserva filtro de criação e IDs específicos, sem aceitar entrada ambígua', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  const ids = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555'];
  const queries: URLSearchParams[] = [];
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/v2/transactions', ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return HttpResponse.json({ results: [], next: null });
    }),
  );
  const api = client();
  await api.listTransactions(accountId, { createdAtFrom: '2026-11-09T02:00:00Z' });
  await api.listTransactions(accountId, { ids });
  expect(queries[0].get('createdAtFrom')).toBe('2026-11-09T02:00:00Z');
  expect(queries[1].get('ids')).toBe(ids.join(','));
  for (const input of [
    { from: '2026-11-10', to: '2026-11-09' },
    { from: '2026-11-09', createdAtFrom: '2026-11-09T02:00:00Z' },
    { ids: [] },
    { ids: Array.from({ length: 501 }, () => ids[0]) },
    { ids: ['not-an-uuid'] },
    { after: 'cursor\ninválido' },
    { page: 1 },
  ])
    await expect(api.listTransactions(accountId, input)).rejects.toThrow();
  expect(queries).toHaveLength(2);
});

test('US-04-04: V2 rejeita next malformado, outra origem, conta, filtros ou cursor repetido', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  const api = client();
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
  );
  const unsafe = [
    'https://foreign.invalid/transactions?accountId=outro&after=next',
    'https://api.pluggy.ai/v2/transactions?after=next',
    '/v2/transactions?after=next',
    `?accountId=${accountId}&accountId=${accountId}&after=next`,
    `?accountId=${accountId}&after=next&after=second`,
    '?accountId=55555555-5555-4555-8555-555555555555&after=next',
    `?accountId=${accountId}&after=next&dateFrom=2020-01-01`,
    `?accountId=${accountId}&after=next&createdAtFrom=2026-11-09T00:00:00Z`,
    `?accountId=${accountId}&after=next&unexpected=1`,
    `?accountId=${accountId}&after=next#fragment`,
    `?accountId=${accountId}&after=same`,
    `?accountId=${accountId}&after=`,
    '?after=next',
  ];
  for (const next of unsafe) {
    server.use(
      http.get('https://api.pluggy.ai/v2/transactions', () =>
        HttpResponse.json({ results: [], next }),
      ),
    );
    await expect(
      api.listTransactions(accountId, { after: 'same', from: '2026-11-09' }),
    ).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  }
});

test('US-04-03: mock de reconexão muda IDs externos e preserva identidade bancária forte sem HTTP', async () => {
  const { mockReconnectionItems } = await import('../../src/domain/connections');
  expect(mockReconnectionItems).toBeDefined();
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    for (const slot of ['A', 'B'] as const) {
      const api = createPluggyClient(slot, readEnv({ PLUGGY_MODE: 'mock' }), allowedBudget);
      const originalId = slot === 'A' ? itemId : '22222222-2222-4222-8222-222222222222';
      const original = await api.listAccounts(originalId);
      const renewedItem = await api.getItem(mockReconnectionItems[slot]);
      const renewed = await api.listAccounts(renewedItem.id);
      expect(renewed[0].id).not.toBe(original[0].id);
      const before = (await api.listTransactions(original[0].id, {})).results;
      const after = (await api.listTransactions(renewed[0].id, {})).results;
      expect(after).toHaveLength(2);
      expect(before).toHaveLength(1);
      expect(after[0].id).not.toBe(before[0].id);
      expect(before[0].providerId).toBeTruthy();
      expect(after[0].providerId).toBe(before[0].providerId);
      expect(after[1].providerId).not.toBe(after[0].providerId);
      expect(after[1].amount).toBe(after[0].amount);
      expect(after[1].date).toBe(after[0].date);
      expect(after[1].description).toBe(after[0].description);
      expect((await api.listBills(renewed[1].id, 1)).results).toHaveLength(1);
      const other = slot === 'A' ? mockReconnectionItems.B : mockReconnectionItems.A;
      await expect(api.getItem(other)).rejects.toThrow('PROVIDER_UNAVAILABLE');
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-01 / CT-58: mock ignora credenciais residuais e nunca acessa a API externa', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    const api = await client(
      readEnv({ PLUGGY_A_CLIENT_ID: 'residual', PLUGGY_A_CLIENT_SECRET: 'residual' }),
    );
    await api.authenticate();
    const item = await api.getItem(itemId);
    expect(item.id).toBe(itemId);
    expect((await api.getConnector(item.connector.id)).isSandbox).toBe(true);
    expect(api).toHaveProperty('listAccounts');
    expect(await api.listAccounts(itemId)).toHaveLength(2);
    const accounts = await api.listAccounts(itemId);
    const transactions = await api.listTransactions(accounts[0].id, {});
    expect(transactions.results).toHaveLength(1);
    expect(transactions.nextAfter).toBeNull();
    expect(
      (await api.listTransactions(accounts[0].id, { ids: [transactions.results[0].id] })).results,
    ).toEqual(transactions.results);
    await expect(api.listTransactions(accounts[0].id, { ids: ['desconhecido'] })).rejects.toThrow();
    expect((await api.listBills(accounts[1].id, 1)).results).toHaveLength(1);
    expect((await api.listTransactions(accounts[0].id, { from: '2027-01-01' })).results).toEqual(
      [],
    );
    expect((await api.listTransactions(accounts[0].id, { to: '2025-01-01' })).results).toEqual([]);
    expect(
      (await api.listTransactions(accounts[0].id, { createdAtFrom: '2026-11-10T00:00:00Z' }))
        .results,
    ).toEqual([]);
    expect(
      (await api.listTransactions(accounts[0].id, { createdAtFrom: '2026-11-09T00:00:00Z' }))
        .results,
    ).toEqual(transactions.results);
    await expect(
      api.listTransactions(accounts[0].id, { after: 'cursor-inexistente' }),
    ).rejects.toThrow('PROVIDER_UNAVAILABLE');
    await expect(api.listBills(accounts[0].id, 1)).rejects.toThrow('PROVIDER_UNAVAILABLE');
    await expect(api.getItem('99999999-9999-4999-8999-999999999999')).rejects.toThrow(
      'PROVIDER_UNAVAILABLE',
    );
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-01: contas pertencem ao item e descartam identificação pessoal desnecessária', async () => {
  const account = {
    id: '33333333-3333-4333-8333-333333333333',
    itemId,
    name: 'Conta sintética',
    type: 'BANK',
    subtype: 'CHECKING_ACCOUNT',
    currencyCode: 'BRL',
  };
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/accounts', ({ request }) => {
      expect(new URL(request.url).searchParams.get('itemId')).toBe(itemId);
      return HttpResponse.json({
        page: 1,
        total: 1,
        totalPages: 1,
        results: [
          { ...account, taxNumber: 'dado-descartado', number: 'dado-descartado', balance: 800 },
        ],
      });
    }),
  );
  const api = await client();
  expect(api).toHaveProperty('listAccounts');
  expect(await api.listAccounts(itemId)).toEqual([
    { ...account, balance: '800', updatedAt: null, creditData: null },
  ]);
  server.use(
    http.get('https://api.pluggy.ai/accounts', () =>
      HttpResponse.json({ page: 1, total: 2, totalPages: 2, results: [account] }),
    ),
  );
  await expect(api.listAccounts(itemId)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  server.use(
    http.get('https://api.pluggy.ai/accounts', () =>
      HttpResponse.json({
        page: 1,
        total: 1,
        totalPages: 1,
        results: [{ ...account, itemId: '99999999-9999-4999-8999-999999999999' }],
      }),
    ),
  );
  await expect(api.listAccounts(itemId)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  server.use(
    http.get('https://api.pluggy.ai/accounts', () =>
      HttpResponse.json({ page: 1, total: 0, totalPages: 0, results: [] }),
    ),
  );
  expect(await api.listAccounts(itemId)).toEqual([]);
});

test('US-04-01: autenticação usa servidor oficial e chave privada é reutilizada por execução', async () => {
  let authCalls = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', async ({ request }) => {
      expect(await request.json()).toEqual({
        clientId: 'synthetic-id',
        clientSecret: 'synthetic-secret',
      });
      authCalls++;
      return HttpResponse.json({ apiKey: 'synthetic-key' });
    }),
    http.get(`https://api.pluggy.ai/items/${itemId}`, ({ request }) => {
      expect(request.headers.get('X-API-KEY')).toBe('synthetic-key');
      return HttpResponse.json({ id: itemId, connector: { id: 10 }, status: 'UPDATED' });
    }),
    http.get('https://api.pluggy.ai/connectors/10', () =>
      HttpResponse.json({ id: 10, name: 'Banco sintético', isSandbox: true }),
    ),
  );
  const api = await client();
  expect(await api.authenticate()).toBeUndefined();
  expect((await api.getItem(itemId)).id).toBe(itemId);
  expect((await api.getConnector(10)).isSandbox).toBe(true);
  expect(authCalls).toBe(1);
});

test('US-04-01: 401 reautentica uma única vez; erro externo não vaza mensagem ou credencial', async () => {
  let authCalls = 0;
  let reads = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () => {
      authCalls++;
      return HttpResponse.json({ apiKey: 'synthetic-key' });
    }),
    http.get(`https://api.pluggy.ai/items/${itemId}`, () => {
      reads++;
      return HttpResponse.json(
        { message: 'segredo-sintetico-que-nao-pode-vazar' },
        { status: 401 },
      );
    }),
  );
  await expect((await client()).getItem(itemId)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  expect(authCalls).toBe(2);
  expect(reads).toBe(2);
});

test('US-04-01: item ausente, resposta malformada e slot sem credencial falham fechados', async () => {
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get(`https://api.pluggy.ai/items/${itemId}`, () =>
      HttpResponse.json({ message: 'não encontrado' }, { status: 404 }),
    ),
  );
  await expect((await client()).getItem(itemId)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  server.use(
    http.get(`https://api.pluggy.ai/items/${itemId}`, () =>
      HttpResponse.json({ id: itemId, status: 'UPDATED' }),
    ),
  );
  await expect((await client()).getItem(itemId)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  await expect(createPluggyClient('B', config, allowedBudget).authenticate()).rejects.toThrow(
    /^PROVIDER_UNAVAILABLE$/,
  );
});

test('US-04-01: renovação por 401 ou expiração recupera a leitura sem repetir indefinidamente', async () => {
  let now = 1_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  let authCalls = 0;
  let reads = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () => {
      authCalls++;
      return HttpResponse.json({ apiKey: 'synthetic-key' });
    }),
    http.get(`https://api.pluggy.ai/items/${itemId}`, () => {
      reads++;
      return reads === 1
        ? new HttpResponse(null, { status: 401 })
        : HttpResponse.json({ id: itemId, connector: { id: 10 }, status: 'UPDATED' });
    }),
  );
  try {
    const api = await client();
    expect((await api.getItem(itemId)).id).toBe(itemId);
    expect(authCalls).toBe(2);
    now += 116 * 60 * 1000;
    expect((await api.getItem(itemId)).id).toBe(itemId);
    expect(authCalls).toBe(3);
    expect(reads).toBe(3);
  } finally {
    clock.mockRestore();
  }
});

test('US-04-01 / CT-40: transporte e autenticação falham sem seguir redirects ou repassar dados externos', async () => {
  let foreignCalls = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () =>
      HttpResponse.redirect('https://foreign.invalid/key'),
    ),
    http.get('https://foreign.invalid/key', () => {
      foreignCalls++;
      return HttpResponse.json({ apiKey: 'foreign-key' });
    }),
  );
  await expect((await client()).authenticate()).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  expect(foreignCalls).toBe(0);
  server.use(http.post('https://api.pluggy.ai/auth', () => HttpResponse.error()));
  await expect((await client()).authenticate()).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  server.use(http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: null })));
  await expect((await client()).authenticate()).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  const mock = await client(readEnv({}));
  await expect(mock.getConnector(-1)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  await expect(mock.getConnector(11)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
});

test('US-04-02/04: faturas mantêm páginas; V2 rejeita decimal JSON com fração de centavo', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/bills', ({ request }) => {
      expect(new URL(request.url).searchParams.get('page')).toBe('1');
      return HttpResponse.json({
        page: 1,
        total: 1,
        totalPages: 1,
        results: [
          {
            id: 'bill-1',
            dueDate: '2026-11-10',
            totalAmount: 12.34,
            totalAmountCurrencyCode: 'BRL',
          },
        ],
      });
    }),
  );
  const api = await client();
  expect(api).toHaveProperty('listTransactions');
  expect(api).toHaveProperty('listBills');
  expect((await api.listBills(accountId, 1)).results[0].totalAmount).toBe('12.34');
  server.use(
    http.get(
      'https://api.pluggy.ai/v2/transactions',
      () =>
        new HttpResponse(
          `{"next":null,"results":[{"id":"subcentavo","accountId":"${accountId}","description":"Precisão inválida","amount":-9999999999999.991,"currencyCode":"BRL","type":"DEBIT","status":"POSTED","date":"2026-11-09"}]}`,
          { headers: { 'Content-Type': 'application/json' } },
        ),
    ),
  );
  await expect(api.listTransactions(accountId, {})).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
});

test('US-04-02: 429 mantém Retry-After sem retry imediato; páginas inválidas falham sem truncar', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  let calls = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/v2/transactions', () => {
      calls++;
      return HttpResponse.json(
        { message: 'não repassar corpo externo' },
        { status: 429, headers: { 'Retry-After': '120' } },
      );
    }),
  );
  const api = await client();
  expect(api).toHaveProperty('listTransactions');
  await expect(api.listTransactions(accountId, {})).rejects.toMatchObject({
    message: 'PROVIDER_UNAVAILABLE',
    retryAfterSeconds: 120,
  });
  expect(calls).toBe(1);
  for (const body of [{ results: [] }, { results: [], next: 2 }, { results: [{}], next: null }]) {
    server.use(http.get('https://api.pluggy.ai/v2/transactions', () => HttpResponse.json(body)));
    await expect(api.listTransactions(accountId, {})).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  }
  await expect(api.listTransactions(accountId, { after: '' })).rejects.toThrow();
  await expect(
    api.listTransactions(accountId, { from: '2026-11-10', to: '2026-11-09' }),
  ).rejects.toThrow();
});

test('US-04-02: Retry-After HTTP-date e ausente, timeout e resposta de outra conta não escondem perda', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-09T12:00:00Z'));
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
  );
  try {
    const api = await client();
    for (const [header, seconds] of [
      ['Mon, 09 Nov 2026 12:02:00 GMT', 120],
      ['invalid', 60],
      ['-1', 60],
      [null, 60],
    ] as const) {
      server.use(
        http.get(
          'https://api.pluggy.ai/v2/transactions',
          () =>
            new HttpResponse(null, {
              status: 429,
              headers: header ? { 'Retry-After': header } : {},
            }),
        ),
      );
      await expect(api.listTransactions(accountId, {})).rejects.toMatchObject({
        retryAfterSeconds: seconds,
      });
    }
    server.use(
      http.get('https://api.pluggy.ai/v2/transactions', ({ request }) => {
        expect(request.signal).toBeDefined();
        return HttpResponse.json({
          next: null,
          results: [
            {
              id: 'outra-conta',
              accountId: '55555555-5555-4555-8555-555555555555',
              description: 'Inválido',
              amount: -10,
              currencyCode: 'BRL',
              type: 'DEBIT',
              status: 'POSTED',
              date: '2026-11-09',
            },
          ],
        });
      }),
    );
    await expect(api.listTransactions(accountId, {})).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
      await expect(api.listTransactions(accountId, {})).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
    } finally {
      timeout.mockRestore();
    }
  } finally {
    clock.mockRestore();
  }
});

test('US-04-04: faturas conservam paginação e recusam metadados inconsistentes', async () => {
  const accountId = '44444444-4444-4444-8444-444444444444';
  const bill = {
    id: 'bill-1',
    dueDate: '2026-11-10',
    totalAmount: '12.34',
    totalAmountCurrencyCode: 'BRL',
  };
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/bills', ({ request }) => {
      const params = new URL(request.url).searchParams;
      const page = Number(params.get('page'));
      expect(params.get('pageSize')).toBe('500');
      expect(params.get('accountId')).toBe(accountId);
      return HttpResponse.json({ results: [bill], total: 2, totalPages: 2, page });
    }),
  );
  const api = client();
  expect((await api.listBills(accountId, 1)).nextPage).toBe(2);
  expect((await api.listBills(accountId, 2)).nextPage).toBeNull();
  for (const body of [
    { page: 2, total: 1, totalPages: 2, results: [bill] },
    { page: 1, total: 0, totalPages: 1, results: [bill] },
    { page: 1, total: 0, totalPages: 2, results: [] },
    { page: 1, total: 1, totalPages: 0, results: [bill] },
    { page: 1, total: 1, totalPages: 1, results: [] },
  ]) {
    server.use(http.get('https://api.pluggy.ai/bills', () => HttpResponse.json(body)));
    await expect(api.listBills(accountId, 1)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  }
  server.use(
    http.get('https://api.pluggy.ai/bills', () =>
      HttpResponse.json({ page: 2, total: 0, totalPages: 0, results: [] }),
    ),
  );
  await expect(api.listBills(accountId, 2)).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
  server.use(
    http.get('https://api.pluggy.ai/bills', () =>
      HttpResponse.json({ page: 1, total: 0, totalPages: 0, results: [] }),
    ),
  );
  expect((await api.listBills(accountId, 1)).results).toEqual([]);
});
