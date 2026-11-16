import { expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import {
  readCardBills,
  readCardBill,
  readCardBillItems,
  readCardBillSources,
  readCardBillSource,
  readCardBillCandidates,
} from '@/server/card-bills';
import {
  family,
  account,
  bill,
  billRecord,
  itemRecord,
  source,
  candidate,
} from '../fixtures/card-bills';
vi.mock('server-only', () => ({}));
const snake = (record: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(record).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v]),
  );
function fixture(data: unknown, count: number | null = 1, error: unknown = null) {
  const calls: unknown[][] = [];
  const query = {
    select: (...a: unknown[]) => {
      calls.push(['select', ...a]);
      return query;
    },
    eq: (...a: unknown[]) => {
      calls.push(['eq', ...a]);
      return query;
    },
    is: (...a: unknown[]) => {
      calls.push(['is', ...a]);
      return query;
    },
    order: (...a: unknown[]) => {
      calls.push(['order', ...a]);
      return query;
    },
    range: async (...a: unknown[]) => {
      calls.push(['range', ...a]);
      return { data, count, error };
    },
    maybeSingle: async () => ({ data, error }),
  };
  return {
    calls,
    client: {
      from: (name: string) => {
        calls.push(['from', name]);
        return query;
      },
    } as unknown as SupabaseClient<Database>,
  };
}
test('readers paginam50 com count exato, família/conta e desempate por ID', async () => {
  const cases = [
    { reader: readCardBills, record: billRecord, table: 'card_bills_read', key: 'id' },
    {
      reader: readCardBillSources,
      record: source,
      table: 'card_bill_sources_read',
      key: 'imported_bill_id',
    },
    {
      reader: readCardBillCandidates,
      record: candidate,
      table: 'card_bill_transaction_candidates_read',
      key: 'transaction_id',
    },
  ];
  for (const c of cases) {
    const f = fixture([snake(c.record)], 51);
    expect(await c.reader(f.client, family, { accountId: account, page: 2 })).toMatchObject({
      count: 51,
      lastPage: 2,
      rows: [c.record],
    });
    expect(f.calls).toContainEqual(['from', c.table]);
    expect(f.calls).toContainEqual(['eq', 'household_id', family]);
    expect(f.calls).toContainEqual(['eq', 'account_id', account]);
    expect(f.calls).toContainEqual(['select', '*', { count: 'exact' }]);
    expect(f.calls).toContainEqual(['range', 50, 99]);
    expect(f.calls).toContainEqual(['order', c.key, { ascending: true }]);
  }
});

test('fonte direta usa identidade/família, valida DTO e distingue falha de fonte válida', async () => {
  const good = fixture(snake(source));
  expect(await readCardBillSource(good.client, family, source.importedBillId)).toEqual(source);
  expect(good.calls).toContainEqual(['eq', 'imported_bill_id', source.importedBillId]);
  expect(good.calls).toContainEqual(['eq', 'household_id', family]);
  for (const value of [
    null,
    { ...snake(source), household_id: bill },
    { ...snake(source), total_cents: 100 },
  ]) {
    expect(
      await readCardBillSource(fixture(value).client, family, source.importedBillId),
    ).toBeNull();
  }
  expect(
    await readCardBillSource(
      fixture(snake(source), 1, { message: 'unavailable' }).client,
      family,
      source.importedBillId,
    ),
  ).toBeNull();
  const invalid = fixture(null);
  expect(await readCardBillSource(invalid.client, family, 'invalid')).toBeNull();
  expect(invalid.calls).toEqual([]);
});
test('detalhe/itens preservam CAS e histórico sem somar uma página', async () => {
  const detail = fixture(snake(billRecord));
  expect(await readCardBill(detail.client, family, bill)).toEqual(billRecord);
  const f = fixture([snake(itemRecord)], 51);
  expect(await readCardBillItems(f.client, family, { billId: bill, page: 2 })).toMatchObject({
    count: 51,
    lastPage: 2,
    rows: [itemRecord],
  });
  expect(f.calls).toContainEqual(['eq', 'bill_id', bill]);
  expect(f.calls).toContainEqual(['is', 'removed_at', null]);
});
test('falha visível para truncamento, erro, DTO monetário/identidade malformados', async () => {
  for (const data of [
    [snake(billRecord)],
    [{ ...snake(billRecord), known_items_cents: 8000 }],
    [{ ...snake(billRecord), account_id: bill }],
  ]) {
    const f = fixture(
      data,
      data[0].known_items_cents === '8000' && data[0].account_id === account ? 2 : 1,
    );
    expect(await readCardBills(f.client, family, { accountId: account, page: 1 })).toBeNull();
  }
  const wrong = fixture([
    {
      ...snake(candidate),
      provenance: [{ ...candidate.provenance[0], cardMetadata: { totalAmount: 100 } }],
    },
  ]);
  expect(
    await readCardBillCandidates(wrong.client, family, { accountId: account, page: 1 }),
  ).toBeNull();
  const error = fixture(null, null, { message: 'unavailable' });
  expect(
    await readCardBillSources(error.client, family, { accountId: account, page: 1 }),
  ).toBeNull();
  expect(await readCardBill(error.client, family, bill)).toBeNull();
  const invalid = fixture([]);
  expect(await readCardBills(invalid.client, family, { accountId: 'invalid', page: 1 })).toBeNull();
  expect(await readCardBillItems(invalid.client, family, { billId: bill, page: 0 })).toBeNull();
  expect(invalid.calls).toEqual([]);
});
