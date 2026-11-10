import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import { z } from 'zod';
import { reviewTransaction } from './transaction-review';
import {
  duplicateCandidateSchema,
  duplicateMergeRecordSchema,
  duplicateFiltersSchema,
  duplicateMergeFiltersSchema,
  transactionIdentityDetailSchema,
  type DuplicateCandidate,
  type DuplicateMergeRecord,
  type DuplicateFilters,
  type DuplicateMergeFilters,
  type TransactionIdentityDetail,
} from '@/domain/transaction-duplicates';

function candidate(row: Record<string, unknown>) {
  return duplicateCandidateSchema.safeParse({
    id: row.id,
    householdId: row.household_id,
    accountId: row.account_id,
    version: row.version,
    state: row.state,
    effectiveState: row.effective_state,
    first: row.first_side,
    second: row.second_side,
    matchKind: row.match_kind,
    matchedValue: row.matched_value,
    mergeId: row.merge_id,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    decisionReason: row.decision_reason,
    createdAt: row.created_at,
  });
}
function merge(row: Record<string, unknown>) {
  return duplicateMergeRecordSchema.safeParse({
    id: row.id,
    householdId: row.household_id,
    candidateId: row.candidate_id,
    canonicalId: row.canonical_id,
    shadowId: row.shadow_id,
    state: row.state,
    version: row.version,
    approvedPreview: row.approved_preview,
    createdBy: row.created_by,
    createdAt: row.created_at,
    reason: row.reason,
    reversedBy: row.reversed_by,
    reversedAt: row.reversed_at,
    reversalReason: row.reversal_reason,
  });
}
export function transactionIdentityDetail(row: Record<string, unknown>) {
  const transaction = reviewTransaction(row);
  return transactionIdentityDetailSchema.safeParse({
    transaction: transaction.success ? transaction.data : null,
    identity: {
      transactionId: row.id,
      canonicalId: row.canonical_id,
      shadowMergeId: row.merge_id,
      shadowMergeVersion: row.merge_version,
    },
  });
}
function page<T>(
  response: { data: Record<string, unknown>[] | null; count: number | null; error: unknown },
  schema: (row: Record<string, unknown>) => { success: true; data: T } | { success: false },
  pageNumber: number,
) {
  if (
    response.error ||
    !response.data ||
    response.count === null ||
    response.data.length > 50 ||
    response.data.length !== Math.min(50, Math.max(0, response.count - (pageNumber - 1) * 50))
  )
    return null;
  const rows: T[] = [];
  for (const row of response.data) {
    const value = schema(row);
    if (!value.success) return null;
    rows.push(value.data);
  }
  return { rows, count: response.count, lastPage: Math.max(1, Math.ceil(response.count / 50)) };
}
export async function readDuplicateCandidates(
  client: SupabaseClient<Database>,
  household: string,
  input: DuplicateFilters,
): Promise<{ rows: DuplicateCandidate[]; count: number; lastPage: number } | null> {
  const filters = duplicateFiltersSchema.safeParse(input);
  if (!filters.success) return null;
  let query = client
    .from('duplicate_candidates_read')
    .select('*', { count: 'exact' })
    .eq('household_id', household);
  if (filters.data.state) query = query.eq('effective_state', filters.data.state);
  if (filters.data.accountId) query = query.eq('account_id', filters.data.accountId);
  if (filters.data.transactionId) {
    const id = filters.data.transactionId;
    query = query.or(
      `first_transaction_id.eq.${id},second_transaction_id.eq.${id},first_canonical_id.eq.${id},second_canonical_id.eq.${id}`,
    );
  }
  const response = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .range((filters.data.page - 1) * 50, filters.data.page * 50 - 1);
  return page(response, candidate, filters.data.page);
}
export async function readDuplicateCandidate(
  client: SupabaseClient<Database>,
  household: string,
  id: string,
): Promise<DuplicateCandidate | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('duplicate_candidates_read')
    .select('*')
    .eq('household_id', household)
    .eq('id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const result = candidate(response.data);
  return result.success ? result.data : null;
}
export async function readDuplicateMerge(
  client: SupabaseClient<Database>,
  household: string,
  id: string,
): Promise<DuplicateMergeRecord | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('transaction_duplicate_merges_read')
    .select('*')
    .eq('household_id', household)
    .eq('id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const result = merge(response.data);
  return result.success ? result.data : null;
}
export async function readDuplicateMerges(
  client: SupabaseClient<Database>,
  household: string,
  input: DuplicateMergeFilters,
): Promise<{ rows: DuplicateMergeRecord[]; count: number; lastPage: number } | null> {
  const filters = duplicateMergeFiltersSchema.safeParse(input);
  if (!filters.success) return null;
  let query = client
    .from('transaction_duplicate_merges_read')
    .select('*', { count: 'exact' })
    .eq('household_id', household);
  if (filters.data.state) query = query.eq('state', filters.data.state);
  if (filters.data.transactionId) {
    const id = filters.data.transactionId;
    query = query.or(`canonical_id.eq.${id},shadow_id.eq.${id}`);
  }
  const response = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .range((filters.data.page - 1) * 50, filters.data.page * 50 - 1);
  return page(response, merge, filters.data.page);
}
export async function readTransactionIdentity(
  client: SupabaseClient<Database>,
  household: string,
  id: string,
): Promise<TransactionIdentityDetail | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('review_transactions_history_read')
    .select('*')
    .eq('household_id', household)
    .eq('id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const result = transactionIdentityDetail(response.data);
  return result.success ? result.data : null;
}
export async function readIdentityOrigins(
  client: SupabaseClient<Database>,
  household: string,
  input: { canonicalId: string; page: number },
): Promise<{ rows: TransactionIdentityDetail[]; count: number; lastPage: number } | null> {
  const filters = z
    .strictObject({ canonicalId: z.uuid(), page: z.number().int().min(1).max(100000) })
    .safeParse(input);
  if (!filters.success) return null;
  const response = await client
    .from('review_transactions_history_read')
    .select('*', { count: 'exact' })
    .eq('household_id', household)
    .eq('canonical_id', filters.data.canonicalId)
    .order('id', { ascending: true })
    .range((filters.data.page - 1) * 50, filters.data.page * 50 - 1);
  return page(response, transactionIdentityDetail, filters.data.page);
}
