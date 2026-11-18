import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import { formatCivil, civilDate } from '@/domain/dates/civil';
import { incomeSchema } from '@/domain/money/income';
import type { CardBill } from '@/domain/card-bills';
import { cardBillAdjustmentPreviewSchema } from '@/domain/card-bill-adjustments';
import { allRows } from './card-bill-payments';

const id = z.uuid();
const cents = incomeSchema.shape.cents;
const signed = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const kind = z.enum(['REFUND', 'FEE', 'CARRY']);
const description = z.string().min(1);
const adjustmentRow = z.object({
  id,
  item_id: id.nullable(),
  kind,
  posting_date: civilDate,
  cents: signed,
  needs_review: z.boolean(),
  pending_cents: cents,
  review_reason: z.enum(['SOURCE_CHANGED', 'CREDIT_PENDING', 'TARGET_CHANGED']).nullable(),
  snapshot: cardBillAdjustmentPreviewSchema,
});
const sourceRow = z.object({
  transaction_id: id,
  version: z.number().int().positive(),
  description,
  date: civilDate,
  cents: cents.nullable(),
  needs_review: z.boolean(),
});
const candidateRow = z.object({
  bill_id: id,
  item_id: id,
  kind,
  description,
  bill_date: civilDate.nullable(),
  cents: cents.nullable(),
  needs_review: z.boolean(),
});

export async function readCardBillAdjustments(
  client: SupabaseClient<Database>,
  householdId: string,
  bill: Pick<CardBill, 'id' | 'accountId' | 'closingDate' | 'dueDate'>,
) {
  const [rawEvents, rawSources, rawCandidates, rawItems] = await Promise.all([
    allRows((first, last) =>
      client
        .from('card_bill_adjustments_read')
        .select(
          'id,item_id,kind,posting_date,cents,needs_review,pending_cents,review_reason,snapshot',
        )
        .eq('household_id', householdId)
        .eq('bill_id', bill.id)
        .order('created_at', { ascending: false })
        .order('id')
        .range(first, last),
    ),
    allRows((first, last) =>
      client
        .from('card_bill_refund_candidates_read')
        .select('transaction_id,version,description,date,cents,needs_review')
        .eq('household_id', householdId)
        .eq('account_id', bill.accountId)
        .order('date', { ascending: false })
        .order('transaction_id')
        .range(first, last),
    ),
    allRows((first, last) =>
      client
        .from('card_bill_adjustment_candidates_read')
        .select('bill_id,item_id,kind,description,bill_date,cents,needs_review')
        .eq('household_id', householdId)
        .eq('account_id', bill.accountId)
        .or(
          `kind.eq.REFUND,and(kind.eq.FEE,bill_id.eq.${bill.id}),and(kind.eq.CARRY,bill_id.neq.${bill.id})`,
        )
        .order('bill_date', { ascending: false, nullsFirst: false })
        .order('bill_id')
        .order('item_id')
        .order('kind')
        .range(first, last),
    ),
    allRows((first, last) =>
      client
        .from('card_bill_items_read')
        .select('id,description,cents')
        .eq('household_id', householdId)
        .eq('bill_id', bill.id)
        .eq('kind', 'ADJUSTMENT')
        .is('removed_at', null)
        .order('id')
        .range(first, last),
    ),
  ]);
  const events = z.array(adjustmentRow).safeParse(rawEvents);
  const origins = z.array(sourceRow).safeParse(rawSources);
  const candidates = z.array(candidateRow).safeParse(rawCandidates);
  const items = z
    .array(z.object({ id, description, cents: signed.nullable() }))
    .safeParse(rawItems);
  if (!events.success || !origins.success || !candidates.success || !items.success) return null;

  const reservedItems = new Set(events.data.map((item) => item.item_id));
  const priorBills = new Map<string, string>();
  const due = bill.closingDate ?? bill.dueDate;
  const carry = candidates.data.filter(
    (row) =>
      row.kind === 'CARRY' && (due === null || row.bill_date === null || row.bill_date < due),
  );
  for (const row of carry) {
    if (!priorBills.has(row.bill_id))
      priorBills.set(
        row.bill_id,
        row.bill_date ? `Fatura de ${formatCivil(row.bill_date)}` : row.description,
      );
  }
  return {
    events: events.data,
    refundSources: origins.data.map((row) => ({
      id: row.transaction_id,
      version: row.version,
      description: row.description,
      date: row.date,
      cents: row.needs_review ? null : row.cents,
    })),
    originals: candidates.data
      .filter((row) => row.kind === 'REFUND')
      .map((row) => ({
        itemId: row.item_id,
        billId: row.bill_id,
        description: row.description,
        availableCents: row.needs_review ? null : row.cents,
      })),
    adjustmentItems: items.data
      .filter((row) => !reservedItems.has(row.id))
      .map((row) => ({
        itemId: row.id,
        description: row.description,
        cents: row.cents,
      })),
    feeItems: candidates.data
      .filter((row) => row.kind === 'FEE' && !row.needs_review)
      .map((row) => ({
        itemId: row.item_id,
        description: row.description,
        cents: row.cents,
      })),
    priorBills: [...priorBills].map(([id, label]) => ({ id, label })),
    carrySources: carry.map((row) => ({
      priorBillId: row.bill_id,
      sourceItemId: row.item_id,
      description: row.description,
      availableCents: row.needs_review || due === null || row.bill_date === null ? null : row.cents,
    })),
  };
}
