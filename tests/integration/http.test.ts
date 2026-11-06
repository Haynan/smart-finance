import { expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { server } from '../setup';

it('CT-58: simula a fronteira HTTP sem acessar a Pluggy', async () => {
  server.use(
    http.get('https://pluggy.invalid/accounts', () =>
      HttpResponse.json({ results: [], synthetic: true }),
    ),
  );
  const result = await fetch('https://pluggy.invalid/accounts');
  expect(await result.json()).toEqual({ results: [], synthetic: true });
});

it('CT-58: bloqueia uma chamada externa não simulada', async () => {
  let contacted = false;
  const target = createServer((_request, response) => {
    contacted = true;
    response.end('Não deveria chegar aqui');
  });
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  try {
    const address = target.address();
    if (!address || typeof address === 'string') throw new Error('Servidor de prova sem porta');
    await expect(fetch(`http://127.0.0.1:${address.port}/unmocked`)).rejects.toThrow();
    expect(contacted).toBe(false);
  } finally {
    target.close();
  }
});
