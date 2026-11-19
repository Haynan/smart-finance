import { expect, it, vi } from 'vitest';
import { readManualCatalog } from '@/server/manual-catalog';

vi.mock('server-only', () => ({}));

const household = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(n).padStart(12, '0');
const accounts = Array.from({ length: 1001 }, (_, i) => ({
  id: id(i),
  name: 'Conta sintética ' + String(i).padStart(4, '0'),
  type: 'BANK',
  ownership: 'JOINT',
  owner_id: null,
  balance_cents: null,
  balance_date: null,
  version: 1,
}));
const members = [1, 2].map((number) => ({
  id: id(number),
  profiles: { display_name: 'Integrante ' + number },
}));
type RestResult = { data: unknown[]; count: number | null; error: null };
function table(first: RestResult, rest = first) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    order: vi.fn(() => query),
    range: vi.fn(async (from: number) => (from === 0 ? first : rest)),
    then: (resolve: (value: RestResult) => unknown) => Promise.resolve(resolve(first)),
  };
  return query;
}
function database(options: ReturnType<typeof table>) {
  const tables = {
    accounts_read: options,
    categories_read: table({ data: [], count: 0, error: null }),
    household_members: table({ data: members, count: null, error: null }),
  };
  return {
    from: (name: keyof typeof tables) => tables[name],
  } as unknown as Parameters<typeof readManualCatalog>[0];
}

it('carrega a última conta autorizada quando o catálogo excede o limite REST', async () => {
  const query = table(
    { data: accounts.slice(0, 1000), count: 1001, error: null },
    { data: accounts.slice(1000), count: 1001, error: null },
  );
  const result = await readManualCatalog(database(query), household);
  expect(result?.accounts).toHaveLength(1001);
  expect(result?.accounts.at(-1)?.id).toBe(id(1000));
  expect(query.range.mock.calls).toEqual([
    [0, 999],
    [1000, 1999],
  ]);
  expect(query.eq).toHaveBeenCalledWith('household_id', household);
});

it('recusa catálogo incompleto ou duplicado entre páginas', async () => {
  const first = { data: accounts.slice(0, 1000), count: 1001, error: null };
  for (const rest of [
    { data: [], count: 1001, error: null },
    { data: [accounts[0]], count: 1001, error: null },
    { data: accounts.slice(1000), count: 1002, error: null },
  ]) {
    expect(await readManualCatalog(database(table(first, rest)), household)).toBeNull();
  }
});
