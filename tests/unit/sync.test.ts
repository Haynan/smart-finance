import { expect, test } from 'vitest';
import * as sync from '@/domain/sync';

const itemId = '11111111-1111-4111-8111-111111111111';
const accountId = '33333333-3333-4333-8333-333333333333';
const createdAtFrom = '2026-11-09T02:00:00.000Z';

test('US-04-04: sinal válido conserva evento/IDs e descarta dados externos desnecessários', () => {
  expect(
    sync.parseWebhook(
      {
        event: 'transactions/updated',
        eventId: 'event-one',
        clientId: 'mock-A',
        itemId,
        accountId,
        transactionIds: ['older-id', 'newer-id'],
        balance: 'não confiável',
      },
      'mock-A',
    ),
  ).toEqual({
    kind: 'SYNC',
    event: 'transactions/updated',
    eventId: 'event-one',
    itemId,
    filter: { accountId, ids: ['older-id', 'newer-id'] },
  });
  expect(
    sync.parseWebhook({ event: 'item/updated', clientId: 'mock-A', itemId }, 'mock-A'),
  ).toMatchObject({ kind: 'SYNC', eventId: null, itemId, filter: {} });
  expect(
    sync.parseWebhook(
      {
        event: 'transactions/deleted',
        clientId: 'mock-A',
        itemId,
        accountId,
        transactionIds: ['removed-id'],
      },
      'mock-A',
    ),
  ).toMatchObject({ kind: 'SYNC', filter: { accountId, ids: ['removed-id'], deleted: true } });
});
test('US-04-04: outros produtos e Client ID divergente não agendam importação', () => {
  for (const payload of [
    { event: 'payment_request/updated', clientId: 'mock-A' },
    { event: 'item/updated', clientId: 'other-app', itemId },
  ])
    expect(sync.parseWebhook(payload, 'mock-A').kind).toBe('IGNORED');
});
test('US-04-04: createdTransactionsLink fornece apenas filtros do host/caminho/conta permitidos', () => {
  const payload = {
    event: 'transactions/created',
    clientId: 'mock-A',
    itemId,
    accountId,
    transactionsCreatedAtFrom: createdAtFrom,
    createdTransactionsLink: `https://api.pluggy.ai/transactions?accountId=${accountId}&createdAtFrom=${createdAtFrom}`,
  };
  expect(sync.parseWebhook(payload, 'mock-A')).toMatchObject({
    kind: 'SYNC',
    filter: { accountId, createdAtFrom },
  });
  for (const link of [
    `https://evil.test/transactions?accountId=${accountId}&createdAtFrom=${createdAtFrom}`,
    `http://api.pluggy.ai/transactions?accountId=${accountId}&createdAtFrom=${createdAtFrom}`,
    `https://secret@api.pluggy.ai/transactions?accountId=${accountId}&createdAtFrom=${createdAtFrom}`,
    `https://api.pluggy.ai/items?accountId=${accountId}&createdAtFrom=${createdAtFrom}`,
    `https://api.pluggy.ai/transactions?accountId=${itemId}&createdAtFrom=${createdAtFrom}`,
    `https://api.pluggy.ai/transactions?accountId=${accountId}&createdAtFrom=${createdAtFrom}&url=https://evil.test`,
    `https://api.pluggy.ai/transactions?accountId=${accountId}&createdAtFrom=${createdAtFrom}#ignored`,
  ])
    expect(() =>
      sync.parseWebhook({ ...payload, createdTransactionsLink: link }, 'mock-A'),
    ).toThrow();
});
test('US-04-04: eventos malformados não viram busca ampla nem ações financeiras', () => {
  for (const payload of [
    null,
    {},
    { event: 'item/updated', clientId: 'mock-A', itemId: 'inventado' },
    { event: 'transactions/updated', clientId: 'mock-A', itemId, accountId },
    { event: 'transactions/deleted', clientId: 'mock-A', itemId, accountId, transactionIds: [] },
    {
      event: 'transactions/updated',
      clientId: 'mock-A',
      itemId,
      accountId,
      transactionIds: Array.from({ length: 2001 }, (_, i) => String(i)),
    },
  ])
    expect(() => sync.parseWebhook(payload, 'mock-A')).toThrow();
});
test('US-04-04: receipt conserva até dois mil IDs antes dos lotes de quinhentos da API', () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `transaction-${i}`);
  const result = sync.parseWebhook(
    { event: 'transactions/updated', clientId: 'mock-A', itemId, accountId, transactionIds: ids },
    'mock-A',
  );
  expect(result.kind).toBe('SYNC');
  if (result.kind === 'SYNC') expect(result.filter.ids).toEqual(ids);
});
test('US-04-04: criação sem filtro confiável não recorta movimentos antigos em janela recente', () => {
  expect(() =>
    sync.parseWebhook(
      { event: 'transactions/created', clientId: 'mock-A', itemId, accountId },
      'mock-A',
    ),
  ).toThrow();
});
test('US-04-04: estado lido rejeita timestamp inválido antes de formatar a próxima tentativa', () => {
  const job = {
    id: itemId,
    state: 'RETRY',
    version: 1,
    next_attempt_at: 'data inválida',
    last_error_code: 'RATE_LIMITED',
    consecutive_failures: 1,
  };
  expect(sync.syncJobReadSchema.safeParse(job).success).toBe(false);
  expect(
    sync.syncJobReadSchema.safeParse({ ...job, next_attempt_at: '2026-11-10T15:00:00+00:00' })
      .success,
  ).toBe(true);
});
