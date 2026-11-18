import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import {
  cardBillSchema,
  cardBillItemSchema,
  cardBillSourceSchema,
  cardBillCandidateSchema,
  cardBillFiltersSchema,
  type CardBillFilters,
} from '@/domain/card-bills';

function billRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    householdId: r.household_id,
    accountId: r.account_id,
    accountName: r.account_name,
    ownership: r.ownership,
    ownerId: r.owner_id,
    importedBillId: r.imported_bill_id,
    closingDate: r.closing_date,
    dueDate: r.due_date,
    totalCents: r.total_cents,
    originalTotalCents: r.original_total_cents,
    originalCurrency: r.original_currency,
    sourceSnapshot: r.source_snapshot,
    sourceChanged: r.source_changed,
    version: r.version,
    confirmedBy: r.confirmed_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    knownItemsCents: r.known_items_cents,
    unexplainedCents: r.unexplained_cents,
    itemCount: r.item_count,
    unknownItemCount: r.unknown_item_count,
    pendingReviewCount: r.pending_review_count,
    coverageState: r.coverage_state,
  };
}
export async function readCardBills(
  client: SupabaseClient<Database>,
  householdId: string,
  input: CardBillFilters,
) {
  const filters = cardBillFiltersSchema.safeParse(input);
  if (!z.uuid().safeParse(householdId).success || !filters.success) return null;
  const { accountId, page } = filters.data;
  const response = await client
    .from('card_bills_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .eq('account_id', accountId)
    .order('due_date', { ascending: false, nullsFirst: true })
    .order('id', { ascending: true })
    .range((page - 1) * 50, page * 50 - 1);
  if (
    response.error ||
    !response.data ||
    response.count === null ||
    response.count < 0 ||
    response.data.length !== Math.min(50, Math.max(0, response.count - (page - 1) * 50))
  )
    return null;
  const rows = z.array(cardBillSchema).safeParse(response.data.map(billRow));
  if (
    !rows.success ||
    rows.data.some((r) => r.householdId !== householdId || r.accountId !== accountId)
  )
    return null;
  return {
    rows: rows.data,
    count: response.count,
    lastPage: Math.max(1, Math.ceil(response.count / 50)),
  };
}
export async function readCardBill(
  client: SupabaseClient<Database>,
  householdId: string,
  id: string,
) {
  if (!z.uuid().safeParse(householdId).success || !z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('card_bills_read')
    .select('*')
    .eq('household_id', householdId)
    .eq('id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const row = cardBillSchema.safeParse(billRow(response.data));
  return row.success && row.data.id === id && row.data.householdId === householdId
    ? row.data
    : null;
}
export async function readCardBillItems(
  client: SupabaseClient<Database>,
  householdId: string,
  input: { billId: string; page: number },
) {
  const filters = z
    .strictObject({ billId: z.uuid(), page: z.number().int().min(1).max(100000) })
    .safeParse(input);
  if (!z.uuid().safeParse(householdId).success || !filters.success) return null;
  const { billId, page } = filters.data;
  const response = await client
    .from('card_bill_items_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .eq('bill_id', billId)
    .is('removed_at', null)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .range((page - 1) * 50, page * 50 - 1);
  if (
    response.error ||
    !response.data ||
    response.count === null ||
    response.count < 0 ||
    response.data.length !== Math.min(50, Math.max(0, response.count - (page - 1) * 50))
  )
    return null;
  const rows = z.array(cardBillItemSchema).safeParse(
    response.data.map((r) => ({
      id: r.id,
      householdId: r.household_id,
      billId: r.bill_id,
      kind: r.kind,
      transactionId: r.transaction_id,
      canonicalId: r.canonical_id,
      description: r.description,
      cents: r.cents,
      originalCents: r.original_cents,
      originalCurrency: r.original_currency,
      importedChargeId: r.imported_charge_id,
      approvedBasis: r.approved_basis,
      currentBasis: r.current_basis,
      needsReview: r.needs_review,
      responsibility: r.responsibility,
      obligationId: r.obligation_id,
      obligationVersion: r.obligation_version,
      createdAt: r.created_at,
      removedAt: r.removed_at,
    })),
  );
  if (
    !rows.success ||
    rows.data.some(
      (r) => r.householdId !== householdId || r.billId !== billId || r.removedAt !== null,
    )
  )
    return null;
  return {
    rows: rows.data,
    count: response.count,
    lastPage: Math.max(1, Math.ceil(response.count / 50)),
  };
}
export async function readCardBillSources(
  client: SupabaseClient<Database>,
  householdId: string,
  input: CardBillFilters,
) {
  const filters = cardBillFiltersSchema.safeParse(input);
  if (!z.uuid().safeParse(householdId).success || !filters.success) return null;
  const { accountId, page } = filters.data;
  const response = await client
    .from('card_bill_sources_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .eq('account_id', accountId)
    .order('due_date', { ascending: false, nullsFirst: true })
    .order('imported_bill_id', { ascending: true })
    .range((page - 1) * 50, page * 50 - 1);
  if (
    response.error ||
    !response.data ||
    response.count === null ||
    response.count < 0 ||
    response.data.length !== Math.min(50, Math.max(0, response.count - (page - 1) * 50))
  )
    return null;
  const rows = z.array(cardBillSourceSchema).safeParse(
    response.data.map((r) => ({
      importedBillId: r.imported_bill_id,
      householdId: r.household_id,
      accountId: r.account_id,
      accountRefId: r.account_ref_id,
      externalId: r.external_id,
      closingDate: r.closing_date,
      dueDate: r.due_date,
      totalCents: r.total_cents,
      originalTotalCents: r.original_total_cents,
      originalCurrency: r.original_currency,
      financeCharges: r.finance_charges,
      reportedPayments: r.reported_payments,
      sourceSnapshot: r.source_snapshot,
      existingBillId: r.existing_bill_id,
    })),
  );
  if (
    !rows.success ||
    rows.data.some((r) => r.householdId !== householdId || r.accountId !== accountId)
  )
    return null;
  return {
    rows: rows.data,
    count: response.count,
    lastPage: Math.max(1, Math.ceil(response.count / 50)),
  };
}
export async function readCardBillSource(
  client: SupabaseClient<Database>,
  householdId: string,
  id: string,
) {
  if (!z.uuid().safeParse(householdId).success || !z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('card_bill_sources_read')
    .select('*')
    .eq('household_id', householdId)
    .eq('imported_bill_id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const r = response.data;
  const row = cardBillSourceSchema.safeParse({
    importedBillId: r.imported_bill_id,
    householdId: r.household_id,
    accountId: r.account_id,
    accountRefId: r.account_ref_id,
    externalId: r.external_id,
    closingDate: r.closing_date,
    dueDate: r.due_date,
    totalCents: r.total_cents,
    originalTotalCents: r.original_total_cents,
    originalCurrency: r.original_currency,
    financeCharges: r.finance_charges,
    reportedPayments: r.reported_payments,
    sourceSnapshot: r.source_snapshot,
    existingBillId: r.existing_bill_id,
  });
  return row.success && row.data.householdId === householdId && row.data.importedBillId === id
    ? row.data
    : null;
}
export async function readCardBillCandidates(
  client: SupabaseClient<Database>,
  householdId: string,
  input: CardBillFilters,
) {
  const filters = cardBillFiltersSchema.safeParse(input);
  if (!z.uuid().safeParse(householdId).success || !filters.success) return null;
  const { accountId, page } = filters.data;
  const response = await client
    .from('card_bill_transaction_candidates_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .eq('account_id', accountId)
    .order('date', { ascending: false })
    .order('transaction_id', { ascending: true })
    .range((page - 1) * 50, page * 50 - 1);
  if (
    response.error ||
    !response.data ||
    response.count === null ||
    response.count < 0 ||
    response.data.length !== Math.min(50, Math.max(0, response.count - (page - 1) * 50))
  )
    return null;
  const rows = z.array(cardBillCandidateSchema).safeParse(
    response.data.map((r) => ({
      transactionId: r.transaction_id,
      householdId: r.household_id,
      accountId: r.account_id,
      version: r.version,
      date: r.date,
      description: r.description,
      cents: r.cents,
      originalCents: r.original_cents,
      originalCurrency: r.original_currency,
      responsibility: r.responsibility,
      needsReview: r.needs_review,
      provenance: r.provenance,
      activeBillId: r.active_bill_id,
    })),
  );
  if (
    !rows.success ||
    rows.data.some((r) => r.householdId !== householdId || r.accountId !== accountId)
  )
    return null;
  return {
    rows: rows.data,
    count: response.count,
    lastPage: Math.max(1, Math.ceil(response.count / 50)),
  };
}
