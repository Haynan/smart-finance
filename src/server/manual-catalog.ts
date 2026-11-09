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
export async function readManualCatalog(
  client: SupabaseClient<Database>,
  householdId: string,
): Promise<ManualCatalog | null> {
  const [accounts, categories, members] = await Promise.all([
    client
      .from('accounts_read')
      .select('*', { count: 'exact' })
      .eq('household_id', householdId)
      .order('name')
      .order('id'),
    client
      .from('categories_read')
      .select('*', { count: 'exact' })
      .eq('household_id', householdId)
      .order('name')
      .order('id'),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', householdId)
      .eq('active', true)
      .order('member_order'),
  ]);
  // shortcut: catálogo pessoal cabe no limite REST; exigir busca paginada se superar esse limite.
  if (
    accounts.error ||
    categories.error ||
    members.error ||
    accounts.count !== accounts.data?.length ||
    categories.count !== categories.data?.length
  )
    return null;
  const result = catalogSchema.safeParse({
    accounts: accounts.data.map((a) => ({
      ...a,
      ownerId: a.owner_id,
      balanceCents: a.balance_cents,
      balanceDate: a.balance_date,
    })),
    categories: categories.data,
    members: members.data?.map((m) => ({ id: m.id, name: m.profiles.display_name })),
  });
  return result.success ? result.data : null;
}
