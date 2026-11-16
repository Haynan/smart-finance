import { expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import {
  readDuplicateCandidates,
  readDuplicateCandidate,
  readDuplicateMerge,
  readTransactionIdentity,
  readIdentityOrigins,
} from '@/server/transaction-duplicates';
import {
  duplicateCandidate,
  duplicateMergeRecord,
  duplicateId,
  mergeId,
  familyId,
  physicalA,
  physicalB,
} from '../fixtures/transaction-duplicates';
import { reviewRow } from '../fixtures/transaction-review';
vi.mock('server-only', () => ({}));
const snake = (value: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(value).map(([key, value]) => [
      key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
      value,
    ]),
  );
function fixture(data: unknown, count = 1) {
  const calls: unknown[][] = [];
  const q = {
    select: (...a: unknown[]) => {
      calls.push(['select', ...a]);
      return q;
    },
    eq: (...a: unknown[]) => {
      calls.push(['eq', ...a]);
      return q;
    },
    or: (...a: unknown[]) => {
      calls.push(['or', ...a]);
      return q;
    },
    order: (...a: unknown[]) => {
      calls.push(['order', ...a]);
      return q;
    },
    range: async (...a: unknown[]) => {
      calls.push(['range', ...a]);
      return { data, count, error: null };
    },
    maybeSingle: async () => ({ data, error: null }),
  };
  return {
    client: {
      from: (name: string) => {
        calls.push(['from', name]);
        return q;
      },
    } as unknown as SupabaseClient<Database>,
    calls,
  };
}
const candidateRow = {
  ...snake(duplicateCandidate),
  first_side: duplicateCandidate.first,
  second_side: duplicateCandidate.second,
};
test('fila filtra resolução efetiva sem transformar DISTINCT derivado em decisão física', async () => {
  const f = fixture([candidateRow], 51);
  const result = await readDuplicateCandidates(f.client, familyId, { page: 2, state: 'OPEN' });
  expect(result).toMatchObject({
    rows: [{ state: 'OPEN', effectiveState: 'OPEN' }],
    count: 51,
    lastPage: 2,
  });
  expect(f.calls).toContainEqual(['eq', 'household_id', familyId]);
  expect(f.calls).toContainEqual(['eq', 'effective_state', 'OPEN']);
  expect(f.calls).toContainEqual(['range', 50, 99]);
});
test('leitor recusa truncamento, DTO monetário inválido e UUID/query inválido', async () => {
  const partial = fixture([candidateRow], 2);
  expect(await readDuplicateCandidates(partial.client, familyId, { page: 1 })).toBeNull();
  const f = fixture([
    {
      ...candidateRow,
      first_side: {
        ...duplicateCandidate.first,
        transaction: { ...duplicateCandidate.first.transaction, cents: 10001 },
      },
    },
  ]);
  expect(await readDuplicateCandidates(f.client, familyId, { page: 1 })).toBeNull();
  expect(await readDuplicateCandidate(f.client, familyId, 'bad')).toBeNull();
  expect(await readDuplicateCandidates(f.client, familyId, { page: 0 })).toBeNull();
});
test('histórico físico abre ID shadow com valor desconhecido e link canônico sem redirecionar', async () => {
  const f = fixture({
    ...reviewRow,
    cents: null,
    id: physicalA,
    canonical_id: physicalB,
    merge_id: mergeId,
    merge_version: 1,
  });
  expect(await readTransactionIdentity(f.client, familyId, physicalA)).toMatchObject({
    transaction: { id: physicalA, cents: null },
    identity: { transactionId: physicalA, canonicalId: physicalB, shadowMergeId: mergeId },
  });
  expect(f.calls).toContainEqual(['from', 'review_transactions_history_read']);
  expect(f.calls).toContainEqual(['eq', 'id', physicalA]);
});
test('origens associadas paginadas são físicas, não somam dinheiro nem somem do histórico', async () => {
  const f = fixture(
    [{ ...reviewRow, id: physicalA, canonical_id: physicalB, merge_id: mergeId, merge_version: 1 }],
    51,
  );
  expect(
    await readIdentityOrigins(f.client, familyId, { canonicalId: physicalB, page: 2 }),
  ).toMatchObject({ rows: [{ transaction: { id: physicalA } }], count: 51, lastPage: 2 });
  expect(f.calls).toContainEqual(['eq', 'canonical_id', physicalB]);
});
test('registro de merge guarda a base aprovada distinta de consultas atuais', async () => {
  const f = fixture(snake(duplicateMergeRecord));
  expect(await readDuplicateMerge(f.client, familyId, mergeId)).toEqual(duplicateMergeRecord);
  expect(f.calls).toContainEqual(['from', 'transaction_duplicate_merges_read']);
  const g = fixture(candidateRow);
  expect(await readDuplicateCandidate(g.client, familyId, duplicateId)).toEqual(duplicateCandidate);
});
