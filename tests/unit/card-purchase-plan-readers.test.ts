import { expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import {
  readCardPurchasePlans,
  readCardPurchasePlan,
  readCardPurchaseOccurrences,
} from '@/server/card-purchase-plans';
import { previewCardPurchasePlan } from '@/domain/card-purchase-plans';
import { resolveIncomeBasis } from '@/domain/money/income';

vi.mock('server-only', () => ({}));
const family = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const card = '33333333-3333-4333-8333-333333333333';
const members = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
] as const;
const preview = previewCardPurchasePlan(
  {
    accountId: card,
    categoryId: id,
    description: 'Compra sintética parcelada',
    contractDate: '2058-11-20',
    totalCents: '120000',
    installmentCount: 6,
    firstPeriod: '2058-12-01',
    firstDueDate: '2058-12-10',
    responsibility: { mode: 'HALF' },
  },
  resolveIncomeBasis('2058-11-01', members, []),
  members,
);
const row = {
  id,
  household_id: family,
  account_id: card,
  description: preview.description,
  contract_date: preview.contractDate,
  installment_count: 6,
  total_cents: '120000',
  first_period: '2058-12-01',
  first_due_date: '2058-12-10',
  last_period: '2059-05-01',
  last_due_date: '2059-05-10',
  version: 1,
  approval: preview.approval,
};
const snapshot = preview.occurrences[0].approval;
const occurrence = {
  id,
  household_id: family,
  commitment_id: id,
  sequence: 1,
  original_obligation_id: card,
  effective_obligation_id: card,
  version: 1,
  period: snapshot.period,
  due_date: snapshot.dueDate,
  total_cents: snapshot.total,
  snapshot,
};
function reader(data: unknown, count = 1) {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockResolvedValue({ data, count, error: null }),
    maybeSingle: vi.fn().mockResolvedValue({ data, error: null }),
  };
  const from = vi.fn().mockReturnValue(query);
  return { client: { from } as unknown as SupabaseClient<Database>, from, query };
}

test('lista planos da família com paginação e conserva valores e fim contratado', async () => {
  const source = reader([row], 51);
  expect(await readCardPurchasePlans(source.client, family, 2)).toEqual({ rows: [row], total: 51 });
  expect(source.from).toHaveBeenCalledWith('card_purchase_plans_read');
  expect(source.query.eq).toHaveBeenCalledWith('household_id', family);
  expect(source.query.range).toHaveBeenCalledWith(50, 99);
});

test('recusa página truncada e plano com dinheiro numérico, fim incompatível ou fora da família', async () => {
  expect(await readCardPurchasePlans(reader([row], 3).client, family, 1)).toBeNull();
  for (const invalid of [
    { ...row, total_cents: 120000 },
    { ...row, last_due_date: '2060-05-10' },
    { ...row, household_id: card },
  ])
    expect(await readCardPurchasePlan(reader(invalid).client, family, id)).toBeNull();
});

test('consulta ocorrência por plano e rejeita valor físico divergente do snapshot', async () => {
  const source = reader([occurrence]);
  expect(await readCardPurchaseOccurrences(source.client, family, id, 1)).toEqual({
    rows: [occurrence],
    total: 1,
  });
  expect(source.query.eq).toHaveBeenCalledWith('commitment_id', id);
  expect(source.query.order).toHaveBeenCalledWith('sequence');
  expect(
    await readCardPurchaseOccurrences(
      reader([{ ...occurrence, total_cents: '20001' }]).client,
      family,
      id,
      1,
    ),
  ).toBeNull();
});
