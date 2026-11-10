import { expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import { readTransactionReview, reviewTransaction } from '@/server/transaction-review';
import { parseReviewFilters } from '@/domain/transaction-review';
import { reviewRow, reviewId } from '../fixtures/transaction-review';

vi.mock('server-only', () => ({}));

test('DTO separa origem, estado bancário, revisão e responsabilidade sem fabricar BRL', () => {
  const parsed = reviewTransaction({
    ...reviewRow,
    cents: null,
    original_currency: 'USD',
    review_state: 'CONFIRMED',
    has_counterparty: true,
  });
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(parsed.data).toMatchObject({
    id: reviewId,
    cents: null,
    originalCents: '-10001',
    originalCurrency: 'USD',
    source: 'CSV',
    status: 'PENDING',
    reviewState: 'CONFIRMED',
    needsReview: true,
    responsibility: 'UNASSIGNED',
    hasObligation: false,
    hasCounterparty: true,
  });
  expect(reviewTransaction({ ...reviewRow, cents: 100.01 }).success).toBe(false);
  expect(reviewTransaction({ ...reviewRow, has_counterparty: undefined }).success).toBe(false);
});

test('fila consulta somente família/período/filtros, busca literal e página de 50', async () => {
  const calls: unknown[][] = [];
  const response = { data: [reviewRow], error: null, count: 52 };
  const query = {
    select: (...args: unknown[]) => {
      calls.push(['select', ...args]);
      return query;
    },
    eq: (...args: unknown[]) => {
      calls.push(['eq', ...args]);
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
      return response;
    },
  };
  const client = { from: vi.fn(() => query) };
  const fixtureClient = client as unknown as SupabaseClient<Database>;
  const filters = parseReviewFilters(
    {
      periodo: '2026-11',
      pagina: '2',
      conta: reviewId,
      origem: 'OFX',
      bancario: 'POSTED',
      revisao: 'NEEDS_REVIEW',
      responsabilidade: 'SHARED',
      busca: '%_texto\\',
    },
    '2026-11',
  );
  if (!filters.success) throw new Error('Fixture de filtro inválida.');
  const result = await readTransactionReview(fixtureClient, reviewId, filters.data);
  expect(result?.count).toBe(52);
  expect(result?.lastPage).toBe(2);
  expect(result?.rows).toHaveLength(1);
  expect(client.from).toHaveBeenCalledWith('review_transactions_read');
  expect(calls).toContainEqual(['eq', 'household_id', reviewId]);
  expect(calls).toContainEqual(['eq', 'period', '2026-11-01']);
  expect(calls).toContainEqual(['eq', 'account_id', reviewId]);
  expect(calls).toContainEqual(['eq', 'source', 'OFX']);
  expect(calls).toContainEqual(['eq', 'status', 'POSTED']);
  expect(calls).toContainEqual(['eq', 'needs_review', true]);
  expect(calls).toContainEqual(['eq', 'responsibility', 'SHARED']);
  expect(calls).toContainEqual(['ilike', 'description', '%\\%\\_texto\\\\%']);
  expect(calls.slice(-3)).toEqual([
    ['order', 'civil_date', { ascending: false }],
    ['order', 'id', { ascending: true }],
    ['range', 50, 99],
  ]);
  response.data = [{ ...reviewRow, cents: 'não monetário' }];
  expect(await readTransactionReview(fixtureClient, reviewId, filters.data)).toBeNull();
});
