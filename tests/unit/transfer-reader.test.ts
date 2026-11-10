import { expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import {
  readTransferLegs,
  readTransferHistoryLegs,
  readTransferLink,
  readTransferLinks,
  readCurrentTransfers,
  readTransferCandidates,
} from '@/server/transfers';
import { transferSearchSchema } from '@/domain/transfers';
import {
  transferId,
  transferOutId,
  transferInId,
  transferMemberA,
  transferRow,
  outgoingTransferRow,
  incomingTransferRow,
} from '../fixtures/transfers';

vi.mock('server-only', () => ({}));
function fixture() {
  const calls: unknown[][] = [];
  let queue: { data: unknown; count: number | null; error: unknown }[] = [];
  const query = {
    select: (...args: unknown[]) => {
      calls.push(['select', ...args]);
      return query;
    },
    eq: (...args: unknown[]) => {
      calls.push(['eq', ...args]);
      return query;
    },
    neq: (...args: unknown[]) => {
      calls.push(['neq', ...args]);
      return query;
    },
    is: (...args: unknown[]) => {
      calls.push(['is', ...args]);
      return query;
    },
    in: (...args: unknown[]) => {
      calls.push(['in', ...args]);
      return query;
    },
    or: (...args: unknown[]) => {
      calls.push(['or', ...args]);
      return query;
    },
    ilike: (...args: unknown[]) => {
      calls.push(['ilike', ...args]);
      return query;
    },
    order: (...args: unknown[]) => {
      calls.push(['order', ...args]);
      return query;
    },
    range: async (...args: unknown[]) => {
      calls.push(['range', ...args]);
      return queue.shift();
    },
    maybeSingle: async () => queue.shift(),
    then: (resolve: (value: unknown) => void) => Promise.resolve(queue.shift()).then(resolve),
  };
  const client = {
    from: (...args: unknown[]) => {
      calls.push(['from', ...args]);
      return query;
    },
  } as unknown as SupabaseClient<Database>;
  return {
    client,
    calls,
    queue: (...values: typeof queue) => {
      queue = values;
    },
  };
}

test('leitura exata preserva ordem/versões e falha sem publicar seleção parcial', async () => {
  const db = fixture();
  db.queue({ data: [incomingTransferRow, outgoingTransferRow], count: 2, error: null });
  const result = await readTransferLegs(db.client, transferMemberA, [transferOutId, transferInId]);
  expect(result?.map((row) => row.id)).toEqual([transferOutId, transferInId]);
  expect(db.calls).toContainEqual(['eq', 'household_id', transferMemberA]);
  expect(db.calls).toContainEqual(['in', 'id', [transferOutId, transferInId]]);
  db.queue({ data: [outgoingTransferRow], count: 1, error: null });
  expect(
    await readTransferLegs(db.client, transferMemberA, [transferOutId, transferInId]),
  ).toBeNull();
  db.queue({
    data: [{ ...outgoingTransferRow, transfer_needs_review: true, needs_review: false }],
    count: 1,
    error: null,
  });
  expect(
    (await readTransferLegs(db.client, transferMemberA, [transferOutId]))?.[0].needsReview,
  ).toBe(true);
  expect(await readTransferLegs(db.client, transferMemberA, [])).toEqual([]);
  expect(
    await readTransferLegs(db.client, transferMemberA, [transferOutId, transferOutId]),
  ).toBeNull();
});

test('consulta histórica busca a ponta física antiga sem resolver para outro ID', async () => {
  const db = fixture();
  db.queue({ data: [{ ...outgoingTransferRow, cents: null }], count: 1, error: null });
  expect(await readTransferHistoryLegs(db.client, transferMemberA, [transferOutId])).toMatchObject([
    { id: transferOutId, cents: null },
  ]);
  expect(db.calls).toContainEqual(['from', 'transfer_transactions_history_read']);
  expect(db.calls).toContainEqual(['in', 'id', [transferOutId]]);
});

test('vínculo e histórico usam família, filtros e 50 registros sem esconder reversão', async () => {
  const db = fixture();
  db.queue({ data: transferRow, count: null, error: null });
  expect((await readTransferLink(db.client, transferMemberA, transferId))?.state).toBe('LINKED');
  db.queue({
    data: [
      {
        ...transferRow,
        state: 'REVERSED',
        reversed_at: '2026-11-10T01:00:00Z',
        warnings: ['CLASSIFICATION_PRESERVED'],
        outgoing: { ...transferRow.outgoing, economicType: 'INCOME' },
        needs_review: true,
      },
    ],
    count: 51,
    error: null,
  });
  const result = await readTransferLinks(db.client, transferMemberA, {
    transactionId: transferOutId,
    page: 2,
  });
  expect(result?.rows[0].state).toBe('REVERSED');
  expect(result?.rows[0]).toMatchObject({
    outgoingBasis: { economicType: 'OWN_TRANSFER' },
    outgoing: { economicType: 'INCOME' },
    needsReview: true,
  });
  expect(result?.lastPage).toBe(2);
  expect(db.calls).toContainEqual(['range', 50, 99]);
  expect(
    db.calls.some(([method, value]) => method === 'or' && String(value).includes(transferOutId)),
  ).toBe(true);
});

test('batch de vínculos atuais evita N+1 e exclui apenas os revertidos', async () => {
  const db = fixture();
  db.queue({ data: [transferRow], count: 1, error: null });
  expect(
    (await readCurrentTransfers(db.client, transferMemberA, [transferOutId, transferInId]))?.length,
  ).toBe(1);
  expect(db.calls.filter(([method]) => method === 'from')).toHaveLength(1);
  expect(db.calls).toContainEqual(['neq', 'state', 'REVERSED']);
  expect(await readCurrentTransfers(db.client, transferMemberA, [])).toEqual([]);
});

test('busca mantém datas independentes, conta/sentido/valor e flags elegíveis no servidor', async () => {
  const db = fixture();
  db.queue(
    { data: [outgoingTransferRow], count: 1, error: null },
    { data: [incomingTransferRow], count: 51, error: null },
  );
  const query = transferSearchSchema.parse({
    sourceId: transferOutId,
    kind: 'OWN_TRANSFER',
    search: '%_teste',
    accountId: null,
    period: null,
    page: 2,
  });
  const result = await readTransferCandidates(db.client, transferMemberA, query);
  expect(result?.rows[0].date).toBe('2026-12-01');
  expect(result?.lastPage).toBe(2);
  expect(db.calls).toContainEqual(['eq', 'direction', 'IN']);
  expect(db.calls).toContainEqual(['eq', 'cents', '10001']);
  expect(db.calls).toContainEqual(['neq', 'account_id', outgoingTransferRow.account_id]);
  expect(db.calls).toContainEqual(['eq', 'has_payment', false]);
  expect(db.calls).toContainEqual(['eq', 'transfer_needs_review', false]);
  expect(db.calls).toContainEqual(['is', 'active_transfer_id', null]);
  expect(db.calls).toContainEqual(['ilike', 'description', '%\\%\\_teste%']);
  expect(db.calls.some(([method, column]) => method === 'eq' && column === 'period')).toBe(false);
  expect(db.calls).toContainEqual(['range', 50, 99]);
});

test('histórico mantém base aprovada quando a origem atual perde valor BRL, sem fabricar zero', async () => {
  const db = fixture();
  db.queue({
    data: {
      ...transferRow,
      state: 'REVERSED',
      outgoing: { ...transferRow.outgoing, cents: null, economicType: 'UNCLASSIFIED' },
      cash_effects: [
        { ...transferRow.cash_effects[0], centsSigned: null },
        transferRow.cash_effects[1],
      ],
      needs_review: true,
      reversed_at: '2026-11-10T00:00:00Z',
    },
    count: null,
    error: null,
  });
  const record = await readTransferLink(db.client, transferMemberA, transferId);
  expect(record).toMatchObject({
    state: 'REVERSED',
    cents: '10001',
    outgoingBasis: { cents: '10001', economicType: 'OWN_TRANSFER' },
    outgoing: { cents: null, economicType: 'UNCLASSIFIED' },
    cashEffects: [{ centsSigned: null }, { centsSigned: '10001' }],
    needsReview: true,
  });
});

test.each([null, '0'])(
  'origem sem valor elegível (%s) mantém contexto e não pesquisa eq null/zero',
  async (cents) => {
    const db = fixture();
    db.queue({ data: [{ ...outgoingTransferRow, cents }], count: 1, error: null });
    const query = transferSearchSchema.parse({
      sourceId: transferOutId,
      kind: 'OWN_TRANSFER',
      search: '',
      accountId: null,
      period: null,
      page: 1,
    });
    expect(await readTransferCandidates(db.client, transferMemberA, query)).toMatchObject({
      source: { cents },
      rows: [],
      count: 0,
      lastPage: 1,
    });
    expect(db.calls.filter(([method]) => method === 'from')).toHaveLength(1);
    expect(db.calls.some(([method, column]) => method === 'eq' && column === 'cents')).toBe(false);
  },
);
