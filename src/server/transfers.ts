import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import {
  transferLegSchema,
  transferRecordSchema,
  transferSearchSchema,
  type TransferLeg,
  type TransferRecord,
  type TransferSearch,
} from '@/domain/transfers';

export type TransferCandidates = {
  source: TransferLeg;
  rows: TransferLeg[];
  count: number;
  lastPage: number;
};
const idsSchema = z
  .array(z.uuid())
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length);
function readLeg(row: Record<string, unknown>) {
  return transferLegSchema.safeParse({
    id: row.id,
    version: row.version,
    description: row.description,
    date: row.civil_date,
    cents: row.cents,
    accountId: row.account_id,
    accountName: row.account_name,
    accountType: row.account_type,
    ownership: row.ownership,
    ownerId: row.owner_id,
    direction: row.direction,
    status: row.status,
    source: row.source,
    economicType: row.economic_type,
    reviewState: row.review_state,
    needsReview: row.transfer_needs_review,
    importUndoneAt: row.import_undone_at,
    hasObligation: row.has_obligation,
    hasPayment: row.has_payment,
    periodClosed: row.period_closed,
    activeTransferId: row.active_transfer_id,
  });
}
function readRecord(row: Record<string, unknown>) {
  return transferRecordSchema.safeParse({
    id: row.id,
    householdId: row.household_id,
    kind: row.kind,
    cents: row.cents,
    state: row.state,
    outgoing: row.outgoing,
    incoming: row.incoming,
    fromMemberId: row.from_member_id,
    toMemberId: row.to_member_id,
    incomeDelta: row.income_delta,
    consumptionDelta: row.consumption_delta,
    cashEffects: row.cash_effects,
    warnings: row.warnings,
    version: row.version,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reversedAt: row.reversed_at,
    needsReview: row.needs_review,
    outgoingBasis: row.outgoing_basis,
    incomingBasis: row.incoming_basis,
  });
}
function readRecords(raw: Record<string, unknown>[]): TransferRecord[] | null {
  const records: TransferRecord[] = [];
  for (const row of raw) {
    const parsed = readRecord(row);
    if (!parsed.success) return null;
    records.push(parsed.data);
  }
  return records;
}
function sourceFilter(ids: string[]) {
  return `outgoing_transaction_id.in.(${ids.join(',')}),incoming_transaction_id.in.(${ids.join(',')})`;
}
export async function readTransferHistoryLegs(
  client: SupabaseClient<Database>,
  householdId: string,
  ids: string[],
): Promise<TransferLeg[] | null> {
  return readLegs(client, householdId, ids, 'transfer_transactions_history_read');
}
export async function readTransferLegs(
  client: SupabaseClient<Database>,
  householdId: string,
  ids: string[],
): Promise<TransferLeg[] | null> {
  return readLegs(client, householdId, ids, 'transfer_transactions_read');
}
async function readLegs(
  client: SupabaseClient<Database>,
  householdId: string,
  ids: string[],
  view: 'transfer_transactions_read' | 'transfer_transactions_history_read',
): Promise<TransferLeg[] | null> {
  if (!idsSchema.safeParse(ids).success) return null;
  if (!ids.length) return [];
  const response = await client
    .from(view)
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .in('id', ids);
  if (
    response.error ||
    !response.data ||
    response.count !== ids.length ||
    response.data.length !== ids.length
  )
    return null;
  const rows = new Map(response.data.map((row) => [row.id, row]));
  const legs: TransferLeg[] = [];
  for (const id of ids) {
    const raw = rows.get(id);
    if (!raw) return null;
    const parsed = readLeg(raw);
    if (!parsed.success) return null;
    legs.push(parsed.data);
  }
  return legs;
}
export async function readTransferLink(
  client: SupabaseClient<Database>,
  householdId: string,
  id: string,
): Promise<TransferRecord | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('transfer_links_read')
    .select('*')
    .eq('household_id', householdId)
    .eq('id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const parsed = readRecord(response.data);
  return parsed.success ? parsed.data : null;
}
export async function readTransferLinks(
  client: SupabaseClient<Database>,
  householdId: string,
  options: { page: number; transactionId?: string; state?: TransferRecord['state'] },
): Promise<{ rows: TransferRecord[]; count: number; lastPage: number } | null> {
  const parsed = z
    .object({
      page: z.number().int().min(1).max(100000),
      transactionId: z.uuid().optional(),
      state: z.enum(['PENDING_COUNTERPART', 'LINKED', 'REVERSED']).optional(),
    })
    .safeParse(options);
  if (!parsed.success) return null;
  let query = client
    .from('transfer_links_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId);
  if (parsed.data.transactionId) query = query.or(sourceFilter([parsed.data.transactionId]));
  if (parsed.data.state) query = query.eq('state', parsed.data.state);
  const response = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .range((parsed.data.page - 1) * 50, parsed.data.page * 50 - 1);
  if (response.error || !response.data || response.count === null) return null;
  const rows = readRecords(response.data);
  return rows
    ? { rows, count: response.count, lastPage: Math.max(1, Math.ceil(response.count / 50)) }
    : null;
}
export async function readCurrentTransfers(
  client: SupabaseClient<Database>,
  householdId: string,
  ids: string[],
): Promise<TransferRecord[] | null> {
  if (!idsSchema.safeParse(ids).success) return null;
  if (!ids.length) return [];
  const response = await client
    .from('transfer_links_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .neq('state', 'REVERSED')
    .or(sourceFilter(ids))
    .range(0, 49);
  if (
    response.error ||
    !response.data ||
    response.count !== response.data.length ||
    response.count > ids.length
  )
    return null;
  return readRecords(response.data);
}
export async function readTransferCandidates(
  client: SupabaseClient<Database>,
  householdId: string,
  input: TransferSearch,
): Promise<TransferCandidates | null> {
  const parsed = transferSearchSchema.safeParse(input);
  if (!parsed.success) return null;
  const filters = parsed.data;
  const source = (await readTransferLegs(client, householdId, [filters.sourceId]))?.[0];
  if (!source) return null;
  if (source.cents === null || source.cents === '0')
    return { source, rows: [], count: 0, lastPage: 1 };
  const types =
    filters.kind === 'CARD_PAYMENT'
      ? source.direction === 'OUT' && source.accountType !== 'CREDIT_CARD'
        ? ['CREDIT_CARD']
        : source.direction === 'IN' && source.accountType === 'CREDIT_CARD'
          ? ['BANK', 'CASH']
          : []
      : source.accountType === 'CREDIT_CARD'
        ? []
        : ['BANK', 'CASH'];
  if (!types.length) return { source, rows: [], count: 0, lastPage: 1 };
  let query = client
    .from('transfer_transactions_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .neq('account_id', source.accountId)
    .eq('direction', source.direction === 'OUT' ? 'IN' : 'OUT')
    .eq('cents', source.cents)
    .in('account_type', types)
    .in('economic_type', ['UNCLASSIFIED', filters.kind])
    .eq('transfer_needs_review', false)
    .is('import_undone_at', null)
    .eq('has_obligation', false)
    .eq('has_payment', false)
    .eq('period_closed', false)
    .is('active_transfer_id', null);
  if (filters.accountId) query = query.eq('account_id', filters.accountId);
  if (filters.period) query = query.eq('period', filters.period);
  if (filters.search)
    query = query.ilike('description', `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`);
  const response = await query
    .order('civil_date', { ascending: false })
    .order('id', { ascending: true })
    .range((filters.page - 1) * 50, filters.page * 50 - 1);
  if (response.error || !response.data || response.count === null) return null;
  const rows: TransferLeg[] = [];
  for (const raw of response.data) {
    const leg = readLeg(raw);
    if (!leg.success) return null;
    rows.push(leg.data);
  }
  return {
    source,
    rows,
    count: response.count,
    lastPage: Math.max(1, Math.ceil(response.count / 50)),
  };
}
