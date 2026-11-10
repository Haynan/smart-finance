import { expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import {
  readClassificationRules,
  readClassificationRule,
  readRuleApplications,
  readRuleTransactionContext,
} from '@/server/classification-rules';
import { ruleRow, ruleApplicationRow } from '../fixtures/classification-rule';
import { reviewId, reviewOtherId } from '../fixtures/transaction-review';

vi.mock('server-only', () => ({}));

function fixture() {
  const calls: unknown[][] = [];
  let response: { data: unknown; error: null | { message: string }; count: number | null } = {
    data: [ruleRow],
    error: null,
    count: 51,
  };
  const query = {
    select: (...args: unknown[]) => {
      calls.push(['select', ...args]);
      return query;
    },
    eq: (...args: unknown[]) => {
      calls.push(['eq', ...args]);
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
    in: async (...args: unknown[]) => {
      calls.push(['in', ...args]);
      return response;
    },
    maybeSingle: async () => response,
  };
  const client = {
    from: vi.fn((...args: unknown[]) => {
      calls.push(['from', ...args]);
      return query;
    }),
  } as unknown as SupabaseClient<Database>;
  return {
    client,
    calls,
    setResponse: (value: typeof response) => {
      response = value;
    },
  };
}

test('regras são paginadas por prioridade/ID e família, sem campos internos extras', async () => {
  const { client, calls, setResponse } = fixture();
  const result = await readClassificationRules(client, reviewId, 2);
  expect(result?.count).toBe(51);
  expect(result?.lastPage).toBe(2);
  expect(result?.rows[0]).toMatchObject({
    id: reviewOtherId,
    dateBasisConfirmed: false,
    active: true,
  });
  expect(calls).toContainEqual(['eq', 'household_id', reviewId]);
  expect(calls).toContainEqual(['range', 50, 99]);
  expect(calls).toContainEqual(['order', 'priority', { ascending: false }]);
  expect(JSON.stringify(result)).not.toMatch(/counterparty_key|secret/);
  setResponse({ data: [{ ...ruleRow, name: 'A' }], error: null, count: 1 });
  expect((await readClassificationRules(client, reviewId))?.rows[0].name).toBe('A');
  setResponse({
    data: [
      {
        ...ruleRow,
        mode: 'AUTO',
        classification: {
          ...ruleRow.classification,
          economicType: 'EXPENSE',
          policy: { mode: 'HALF' },
        },
      },
    ],
    error: null,
    count: 1,
  });
  expect(await readClassificationRules(client, reviewId)).toBeNull();
});

test('detalhe e contexto da origem usam ID/família sem retornar hash ou documento', async () => {
  const { client, calls, setResponse } = fixture();
  setResponse({ data: ruleRow, error: null, count: null });
  expect((await readClassificationRule(client, reviewId, reviewOtherId))?.id).toBe(reviewOtherId);
  expect(calls).toContainEqual(['eq', 'id', reviewOtherId]);
  setResponse({
    data: { id: reviewId, has_counterparty: true, counterparty_key: 'não pode sair' },
    error: null,
    count: null,
  });
  expect(await readRuleTransactionContext(client, reviewId, reviewId)).toEqual({
    transactionId: reviewId,
    counterpartyEligible: true,
  });
  setResponse({ data: null, error: null, count: null });
  expect(await readClassificationRule(client, reviewId, reviewOtherId)).toBeNull();
});

test('resumo usa última aplicação por movimento, limita seleção e conserva empate sem regra fictícia', async () => {
  const { client, calls, setResponse } = fixture();
  setResponse({
    data: [
      {
        ...ruleApplicationRow,
        state: 'SUGGESTED',
        reason_code: 'TIE',
        rule_id: null,
        rule_version: null,
        rule_snapshot: null,
      },
    ],
    error: null,
    count: 1,
  });
  const rows = await readRuleApplications(client, reviewId, [reviewId]);
  expect(rows?.[0]).toMatchObject({
    state: 'SUGGESTED',
    reasonCode: 'TIE',
    ruleId: null,
    ruleSnapshot: null,
  });
  expect(calls).toContainEqual(['from', 'current_classification_rule_applications_read']);
  expect(calls).toContainEqual(['in', 'transaction_id', [reviewId]]);
  expect(await readRuleApplications(client, reviewId, [])).toEqual([]);
  expect(await readRuleApplications(client, reviewId, Array(51).fill(reviewId))).toBeNull();
});
