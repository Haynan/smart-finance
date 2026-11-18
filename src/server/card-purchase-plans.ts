import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import { civilDate } from '@/domain/dates/civil';
import { anchoredMonth } from '@/domain/dates/calendar';
import { MAX_INSTALLMENTS } from '@/domain/installments';
import { incomePeriod } from '@/domain/money/income';
import { obligationApprovalSchema } from '@/domain/money/responsibility';
import { transactionBasisSchema } from '@/domain/card-bills';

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

const candidateSchema = z.object({
  transaction_id: id,
  household_id: id,
  account_id: id,
  version,
  date: civilDate,
  description: z.string().min(1).max(1000),
  cents: transactionBasisSchema.shape.cents,
  provenance: transactionBasisSchema.shape.provenance,
  needs_review: z.boolean(),
  active_occurrence_id: id.nullable(),
});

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

export async function readCardPurchaseOccurrence(
  client: SupabaseClient<Database>,
  household: string,
  planId: string,
  occurrenceId: string,
) {
  if (![household, planId, occurrenceId].every((value) => id.safeParse(value).success)) return null;
  const result = await client
    .from('card_purchase_occurrences_read')
    .select('*')
    .eq('household_id', household)
    .eq('commitment_id', planId)
    .eq('id', occurrenceId)
    .maybeSingle();
  const row = occurrenceSchema.safeParse(result.data);
  return !result.error &&
    row.success &&
    row.data.household_id === household &&
    row.data.commitment_id === planId &&
    row.data.id === occurrenceId
    ? row.data
    : null;
}

export async function readCardPurchaseCandidates(
  client: SupabaseClient<Database>,
  household: string,
  input: { accountId: string; occurrenceId: string; page: number },
) {
  const { accountId, occurrenceId, page } = input;
  if (
    ![household, accountId, occurrenceId].every((value) => id.safeParse(value).success) ||
    !pageNumber.safeParse(page).success
  )
    return null;
  const result = await client
    .from('card_purchase_candidates_read')
    .select(
      'transaction_id,household_id,account_id,version,date,description,cents,provenance,needs_review,active_occurrence_id',
      { count: 'exact' },
    )
    .eq('household_id', household)
    .eq('account_id', accountId)
    .or(`active_occurrence_id.is.null,active_occurrence_id.eq.${occurrenceId}`)
    .order('date', { ascending: false })
    .order('transaction_id')
    .range((page - 1) * pageSize, page * pageSize - 1);
  const pageRows = readPage(
    result,
    candidateSchema,
    page,
    (row) =>
      row.household_id === household &&
      row.account_id === accountId &&
      (row.active_occurrence_id === null || row.active_occurrence_id === occurrenceId),
  );
  if (!pageRows) return null;
  return {
    total: pageRows.total,
    rows: pageRows.rows.map((row) => {
      const numbers = [
        ...new Set(
          row.provenance.flatMap((origin) => origin.cardMetadata?.installmentNumber ?? []),
        ),
      ];
      return {
        id: row.transaction_id,
        version: row.version,
        description: row.description,
        date: row.date,
        cents: row.cents,
        needsReview: row.needs_review,
        installmentNumber: numbers.length === 1 ? numbers[0] : null,
      };
    }),
  };
}

export async function readActivePurchaseMatch(
  client: SupabaseClient<Database>,
  family: string,
  occurrenceId: string,
) {
  if (!id.safeParse(family).success || !id.safeParse(occurrenceId).success) return null;
  const result = await client
    .from('card_purchase_matches_read')
    .select('id,transaction_id,occurrence_id,household_id,state')
    .eq('household_id', family)
    .eq('occurrence_id', occurrenceId)
    .eq('state', 'ACTIVE')
    .maybeSingle();
  if (result.error) return null;
  if (!result.data) return { match: null };
  const row = z
    .object({
      id,
      transaction_id: id,
      occurrence_id: id,
      household_id: id,
      state: z.literal('ACTIVE'),
    })
    .safeParse(result.data);
  return row.success && row.data.occurrence_id === occurrenceId && row.data.household_id === family
    ? { match: { id: row.data.id, transactionId: row.data.transaction_id } }
    : null;
}
