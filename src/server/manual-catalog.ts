import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import { accountRecordSchema, categoryRecordSchema } from '@/domain/manual-entry';

const catalogSchema = z.object({
  accounts: z.array(accountRecordSchema),
  categories: z.array(categoryRecordSchema),
  members: z.tuple([
    z.object({ id: z.uuid(), name: z.string() }),
    z.object({ id: z.uuid(), name: z.string() }),
  ]),
});
export type ManualCatalog = z.infer<typeof catalogSchema>;

export async function completeCatalog<T extends { id: string | null }>(
  read: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; count: number | null; error: unknown }>,
) {
  const pageSize = 1000;
  const first = await read(0, pageSize - 1);
  if (first.error || !first.data || first.count === null) return null;
  const rows = [...first.data];
  while (rows.length < first.count) {
    const page = await read(rows.length, rows.length + pageSize - 1);
    if (page.error || !page.data?.length || page.count !== first.count) return null;
    rows.push(...page.data);
  }
  if (rows.length !== first.count || new Set(rows.map(({ id }) => id)).size !== rows.length)
    return null;
  return rows;
}

export async function readManualCatalog(
  client: SupabaseClient<Database>,
  householdId: string,
): Promise<ManualCatalog | null> {
  const [accounts, categories, members] = await Promise.all([
    completeCatalog((from, to) =>
      client
        .from('accounts_read')
        .select('*', { count: 'exact' })
        .eq('household_id', householdId)
        .order('name')
        .order('id')
        .range(from, to),
    ),
    completeCatalog((from, to) =>
      client
        .from('categories_read')
        .select('*', { count: 'exact' })
        .eq('household_id', householdId)
        .order('name')
        .order('id')
        .range(from, to),
    ),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', householdId)
      .eq('active', true)
      .order('member_order'),
  ]);
  if (!accounts || !categories || members.error) return null;
  const result = catalogSchema.safeParse({
    accounts: accounts.map((a) => ({
      ...a,
      ownerId: a.owner_id,
      balanceCents: a.balance_cents,
      balanceDate: a.balance_date,
    })),
    categories,
    members: members.data?.map((m) => ({ id: m.id, name: m.profiles.display_name })),
  });
  return result.success ? result.data : null;
}
