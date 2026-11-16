import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import {
  reviewPageSize,
  reviewTransactionSchema,
  type ReviewFilters,
  type ReviewTransaction,
} from '@/domain/transaction-review';

export function reviewTransaction(row: Record<string, unknown>) {
  return reviewTransactionSchema.safeParse({
    id: row.id,
    accountId: row.account_id,
    source: row.source,
    sourceDateRaw: row.source_date_raw,
    dateSemantic: row.date_semantic,
    sourceInstant: row.source_instant,
    date: row.civil_date,
    period: row.period,
    description: row.description,
    cents: row.cents,
    originalCents: row.original_cents,
    originalCurrency: row.original_currency,
    direction: row.direction,
    status: row.status,
    economicType: row.economic_type,
    categoryId: row.category_id,
    payerId: row.payer_id,
    operatorId: row.operational_member_id,
    reviewState: row.review_state,
    needsReview: row.needs_review,
    responsibility: row.responsibility,
    version: row.version,
    accountName: row.account_name,
    accountType: row.account_type,
    ownership: row.ownership,
    ownerId: row.owner_id,
    hasObligation: row.has_obligation,
    hasCounterparty: row.has_counterparty,
    obligationId: row.obligation_id,
    obligationVersion: row.obligation_version,
    importUndoneAt: row.import_undone_at,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
  });
}
export async function readTransactionReview(
  client: SupabaseClient<Database>,
  householdId: string,
  filters: ReviewFilters,
): Promise<{ rows: ReviewTransaction[]; count: number; lastPage: number } | null> {
  let query = client
    .from('review_transactions_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .eq('period', filters.period);
  if (filters.accountId) query = query.eq('account_id', filters.accountId);
  if (filters.source) query = query.eq('source', filters.source);
  if (filters.bankStatus) query = query.eq('status', filters.bankStatus);
  if (filters.reviewState === 'NEEDS_REVIEW') query = query.eq('needs_review', true);
  else if (filters.reviewState) query = query.eq('review_state', filters.reviewState);
  if (filters.responsibility) query = query.eq('responsibility', filters.responsibility);
  if (filters.search)
    query = query.ilike('description', `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`);
  const response = await query
    .order('civil_date', { ascending: false })
    .order('id', { ascending: true })
    .range((filters.page - 1) * reviewPageSize, filters.page * reviewPageSize - 1);
  if (response.error || !response.data || response.count === null) return null;
  const rows: ReviewTransaction[] = [];
  for (const raw of response.data) {
    const row = reviewTransaction(raw);
    if (!row.success) return null;
    rows.push(row.data);
  }
  return {
    rows,
    count: response.count,
    lastPage: Math.max(1, Math.ceil(response.count / reviewPageSize)),
  };
}
