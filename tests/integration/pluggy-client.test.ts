import { test, expect, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { readEnv } from '../../src/lib/env/schema';
import { createPluggyClient } from '../../src/server/pluggy/client';

vi.mock('server-only', () => ({}));
const itemId = '11111111-1111-4111-8111-111111111111';
const config = readEnv({
  PLUGGY_MODE: 'sandbox',
  PLUGGY_A_CLIENT_ID: 'synthetic-id',
  PLUGGY_A_CLIENT_SECRET: 'synthetic-secret',
});
function client(mode = config) {
  return createPluggyClient('A', mode);
}

test('US-04-03: mock de reconexão muda IDs externos e preserva identidade bancária forte sem HTTP', async () => {
  const { mockReconnectionItems } = await import('../../src/domain/connections');
  expect(mockReconnectionItems).toBeDefined();
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    for (const slot of ['A', 'B'] as const) {
      const api = createPluggyClient(slot, readEnv({ PLUGGY_MODE: 'mock' }));
      const originalId = slot === 'A' ? itemId : '22222222-2222-4222-8222-222222222222';
      const original = await api.listAccounts(originalId);
      const renewedItem = await api.getItem(mockReconnectionItems[slot]);
      const renewed = await api.listAccounts(renewedItem.id);
      expect(renewed[0].id).not.toBe(original[0].id);
      const before = (await api.listTransactions(original[0].id, { page: 1 })).results;
      const after = (await api.listTransactions(renewed[0].id, { page: 1 })).results;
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
    expect((await api.listTransactions(accounts[0].id, { page: 1 })).results).toHaveLength(1);
    expect((await api.listBills(accounts[1].id, 1)).results).toHaveLength(1);
    expect(
      (await api.listTransactions(accounts[0].id, { page: 1, from: '2027-01-01' })).results,
    ).toEqual([]);
    await expect(api.listTransactions(accounts[0].id, { page: 2 })).rejects.toThrow(
      'PROVIDER_UNAVAILABLE',
    );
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
  await expect(createPluggyClient('B', config).authenticate()).rejects.toThrow(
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

test('US-04-02: páginas de transações e faturas usam cursor/intervalo e preservam decimais JSON exatos', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/transactions', ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.get('accountId')).toBe(accountId);
      expect(query.get('pageSize')).toBe('500');
      expect(query.get('from')).toBe('2025-11-09');
      expect(query.get('to')).toBe('2026-11-09');
      const page = Number(query.get('page'));
      return new HttpResponse(
        `{"page":${page},"total":3,"totalPages":3,"results":[{"id":"txn-${page}","accountId":"${accountId}","description":"Compra sintética","amount":-9999999999999.99,"currencyCode":"BRL","type":"DEBIT","status":"POSTED","date":"2026-11-09"}]}`,
        { headers: { 'Content-Type': 'application/json' } },
      );
    }),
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
  const ids: string[] = [];
  let page: number | null = 1;
  while (page !== null) {
    const value = await api.listTransactions(accountId, {
      page,
      from: '2025-11-09',
      to: '2026-11-09',
    });
    expect(value.results[0].amount).toBe('-9999999999999.99');
    ids.push(...value.results.map((t) => t.id));
    page = value.nextPage;
  }
  expect(ids).toEqual(['txn-1', 'txn-2', 'txn-3']);
  expect((await api.listBills(accountId, 1)).results[0].totalAmount).toBe('12.34');
  server.use(
    http.get(
      'https://api.pluggy.ai/transactions',
      () =>
        new HttpResponse(
          `{"page":1,"total":1,"totalPages":1,"results":[{"id":"subcentavo","accountId":"${accountId}","description":"Precisão inválida","amount":-9999999999999.991,"currencyCode":"BRL","type":"DEBIT","status":"POSTED","date":"2026-11-09"}]}`,
          { headers: { 'Content-Type': 'application/json' } },
        ),
    ),
  );
  await expect(api.listTransactions(accountId, { page: 1 })).rejects.toThrow(
    /^PROVIDER_UNAVAILABLE$/,
  );
});

test('US-04-02: 429 mantém Retry-After sem retry imediato; páginas inválidas falham sem truncar', async () => {
  const accountId = '33333333-3333-4333-8333-333333333333';
  let calls = 0;
  server.use(
    http.post('https://api.pluggy.ai/auth', () => HttpResponse.json({ apiKey: 'synthetic-key' })),
    http.get('https://api.pluggy.ai/transactions', () => {
      calls++;
      return HttpResponse.json(
        { message: 'não repassar corpo externo' },
        { status: 429, headers: { 'Retry-After': '120' } },
      );
    }),
  );
  const api = await client();
  expect(api).toHaveProperty('listTransactions');
  await expect(api.listTransactions(accountId, { page: 1 })).rejects.toMatchObject({
    message: 'PROVIDER_UNAVAILABLE',
    retryAfterSeconds: 120,
  });
  expect(calls).toBe(1);
  for (const body of [
    { page: 2, total: 0, totalPages: 0, results: [] },
    { page: 1, total: 3, totalPages: 2, results: [] },
    { page: 1, total: 1, totalPages: 0, results: [{}] },
  ]) {
    server.use(http.get('https://api.pluggy.ai/transactions', () => HttpResponse.json(body)));
    await expect(api.listTransactions(accountId, { page: 1 })).rejects.toThrow(
      /^PROVIDER_UNAVAILABLE$/,
    );
  }
  await expect(api.listTransactions(accountId, { page: 0 })).rejects.toThrow();
  await expect(
    api.listTransactions(accountId, { page: 1, from: '2026-11-10', to: '2026-11-09' }),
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
      ['invalid', null],
      ['-1', null],
      [null, null],
    ] as const) {
      server.use(
        http.get(
          'https://api.pluggy.ai/transactions',
          () =>
            new HttpResponse(null, {
              status: 429,
              headers: header ? { 'Retry-After': header } : {},
            }),
        ),
      );
      await expect(api.listTransactions(accountId, { page: 1 })).rejects.toMatchObject({
        retryAfterSeconds: seconds,
      });
    }
    server.use(
      http.get('https://api.pluggy.ai/transactions', ({ request }) => {
        expect(request.signal).toBeDefined();
        return HttpResponse.json({
          page: 1,
          total: 1,
          totalPages: 1,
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
    await expect(api.listTransactions(accountId, { page: 1 })).rejects.toThrow(
      /^PROVIDER_UNAVAILABLE$/,
    );
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
      await expect(api.listTransactions(accountId, { page: 1 })).rejects.toThrow(
        /^PROVIDER_UNAVAILABLE$/,
      );
    } finally {
      timeout.mockRestore();
    }
  } finally {
    clock.mockRestore();
  }
});
