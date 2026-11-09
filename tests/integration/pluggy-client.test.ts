import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test, expect, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { readEnv } from '../../src/lib/env/schema';

vi.mock('server-only', () => ({}));
const itemId = '11111111-1111-4111-8111-111111111111';
const config = readEnv({
  PLUGGY_MODE: 'sandbox',
  PLUGGY_A_CLIENT_ID: 'synthetic-id',
  PLUGGY_A_CLIENT_SECRET: 'synthetic-secret',
});
async function client(mode = config) {
  assert.ok(
    existsSync('src/server/pluggy/client.ts'),
    'US-04-01: fronteira Pluggy server-only ausente',
  );
  return (await import('../../src/server/pluggy/client')).createPluggyClient('A', mode);
}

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
    await expect(api.getItem('99999999-9999-4999-8999-999999999999')).rejects.toThrow(
      'PROVIDER_UNAVAILABLE',
    );
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('US-04-01: contas para correspondência pertencem ao item e expõem somente metadados necessários', async () => {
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
  expect(await api.listAccounts(itemId)).toEqual([account]);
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
  const pluggy = await import('../../src/server/pluggy/client');
  await expect(pluggy.createPluggyClient('B', config).authenticate()).rejects.toThrow(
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
