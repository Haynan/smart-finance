import { expect, test, vi } from 'vitest';
import { boundedJson, secretMatches } from '@/server/pluggy/sync';
vi.mock('server-only', () => ({}));

test('US-04-04: autenticação falha fechada para segredo ausente, truncado ou divergente', () => {
  expect(secretMatches('synthetic-secret', 'synthetic-secret')).toBe(true);
  for (const [sent, expected] of [
    [null, 'configured'],
    ['configured', undefined],
    ['', ''],
    ['wrong', 'configured'],
    ['configured-extra', 'configured'],
  ] as const)
    expect(secretMatches(sent, expected)).toBe(false);
});
test('US-04-04: JSON respeita limite real de bytes mesmo sem Content-Length confiável', async () => {
  expect(
    await boundedJson(
      new Request('http://127.0.0.1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"event":"ok"}',
      }),
      AbortSignal.timeout(1000),
    ),
  ).toEqual({ event: 'ok' });
  const tooBig = 'x'.repeat(65537);
  const headerCases: Record<string, string>[] = [
    { 'Content-Type': 'application/json' },
    { 'Content-Type': 'application/json', 'Content-Length': '1' },
    { 'Content-Type': 'application/json', 'Content-Length': '65537' },
  ];
  for (const headers of headerCases)
    await expect(
      boundedJson(
        new Request('http://127.0.0.1', { method: 'POST', headers, body: tooBig }),
        AbortSignal.timeout(1000),
      ),
    ).rejects.toThrow('PAYLOAD_TOO_LARGE');
  await expect(
    boundedJson(
      new Request('http://127.0.0.1', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '{}',
      }),
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow('UNSUPPORTED_MEDIA_TYPE');
  await expect(
    boundedJson(
      new Request('http://127.0.0.1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      }),
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow('INVALID_PAYLOAD');
});
test('US-04-04: payload interrompido pelo orçamento não segura o ACK indefinidamente', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{'));
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = new Request('http://127.0.0.1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    duplex: 'half',
  } as RequestInit);
  await expect(boundedJson(request, AbortSignal.timeout(10))).rejects.toThrow('INGRESS_TIMEOUT');
  expect(cancelled).toBe(true);
});
