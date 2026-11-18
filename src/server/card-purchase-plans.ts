import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import { civilDate } from '@/domain/dates/civil';
import { anchoredMonth } from '@/domain/dates/calendar';
import { MAX_INSTALLMENTS } from '@/domain/installments';
import { incomePeriod } from '@/domain/money/income';
import { obligationApprovalSchema } from '@/domain/money/responsibility';

const id = z.uuid();
const version = z.number().int().positive();
const sequence = z.number().int().min(1).max(MAX_INSTALLMENTS);
const cents = z.string().regex(/^[1-9]\d{0,14}$/);
const pageNumber = z.number().int().min(1).max(100000);
const pageSize = 50;
const planSchema = z
  .object({
    id,
    household_id: id,
    account_id: id,
    description: z.string().min(3).max(200),
    contract_date: civilDate,
    installment_count: sequence,
    total_cents: cents,
    first_period: incomePeriod,
    first_due_date: civilDate,
    last_period: incomePeriod,
    last_due_date: civilDate,
    version,
    approval: obligationApprovalSchema,
  })
  .refine((p) => {
    try {
      const offset = p.installment_count - 1;
      return (
        p.last_period === anchoredMonth(p.first_period, offset) &&
        p.last_due_date === anchoredMonth(p.first_due_date, offset) &&
        p.total_cents === p.approval.total &&
        p.approval.period === `${p.contract_date.slice(0, 7)}-01`
      );
    } catch {
      return false;
    }
  });
const occurrenceSchema = z
  .object({
    id,
    household_id: id,
    commitment_id: id,
    sequence,
    version,
    original_obligation_id: id,
    effective_obligation_id: id,
    period: incomePeriod,
    due_date: civilDate,
    total_cents: cents,
    snapshot: obligationApprovalSchema,
  })
  .refine(
    (r) =>
      r.period === r.snapshot.period &&
      r.due_date === r.snapshot.dueDate &&
      r.total_cents === r.snapshot.total,
  );

export type CardPurchasePlan = z.infer<typeof planSchema>;
export type CardPurchaseOccurrence = z.infer<typeof occurrenceSchema>;

function readPage<T>(
  result: { data: unknown[] | null; count: number | null; error: unknown },
  schema: z.ZodType<T>,
  page: number,
  belongs: (row: T) => boolean,
) {
  const { data, count, error } = result;
  if (
    error ||
    !data ||
    count === null ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    data.length !== Math.min(pageSize, Math.max(0, count - (page - 1) * pageSize))
  )
    return null;
  const rows = z.array(schema).safeParse(data);
  return rows.success && rows.data.every(belongs) ? { rows: rows.data, total: count } : null;
}

export async function readCardPurchasePlans(
  client: SupabaseClient<Database>,
  household: string,
  page: number,
) {
  if (!id.safeParse(household).success || !pageNumber.safeParse(page).success) return null;
  const result = await client
    .from('card_purchase_plans_read')
    .select('*', { count: 'exact' })
    .eq('household_id', household)
    .order('created_at', { ascending: false })
    .order('id')
    .range((page - 1) * pageSize, page * pageSize - 1);
  return readPage(result, planSchema, page, (plan) => plan.household_id === household);
}

export async function readCardPurchasePlan(
  client: SupabaseClient<Database>,
  household: string,
  planId: string,
) {
  if (!id.safeParse(household).success || !id.safeParse(planId).success) return null;
  const result = await client
    .from('card_purchase_plans_read')
    .select('*')
    .eq('household_id', household)
    .eq('id', planId)
    .maybeSingle();
  const plan = planSchema.safeParse(result.data);
  return !result.error &&
    plan.success &&
    plan.data.household_id === household &&
    plan.data.id === planId
    ? plan.data
    : null;
}

export async function readCardPurchaseOccurrences(
  client: SupabaseClient<Database>,
  household: string,
  planId: string,
  page: number,
) {
  if (
    !id.safeParse(household).success ||
    !id.safeParse(planId).success ||
    !pageNumber.safeParse(page).success
  )
    return null;
  const result = await client
    .from('card_purchase_occurrences_read')
    .select('*', { count: 'exact' })
    .eq('household_id', household)
    .eq('commitment_id', planId)
    .order('sequence')
    .range((page - 1) * pageSize, page * pageSize - 1);
  return readPage(
    result,
    occurrenceSchema,
    page,
    (r) => r.household_id === household && r.commitment_id === planId,
  );
}
