import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import {
  ruleRecordSchema,
  ruleApplicationSchema,
  type RuleRecord,
  type RuleApplication,
} from '@/domain/classification-rules';

function readRule(row: Record<string, unknown>) {
  return ruleRecordSchema.safeParse({
    id: row.id,
    householdId: row.household_id,
    name: row.name,
    priority: row.priority,
    mode: row.mode,
    active: row.active,
    criteria: row.criteria,
    classification: row.classification,
    dateBasisConfirmed: row.date_basis_confirmed,
    version: row.version,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}
export async function readClassificationRules(
  client: SupabaseClient<Database>,
  householdId: string,
  page = 1,
): Promise<{ rows: RuleRecord[]; count: number; lastPage: number } | null> {
  if (!z.number().int().min(1).max(100000).safeParse(page).success) return null;
  const response = await client
    .from('classification_rules_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .order('priority', { ascending: false })
    .order('id', { ascending: true })
    .range((page - 1) * 50, page * 50 - 1);
  if (response.error || !response.data || response.count === null) return null;
  const rows: RuleRecord[] = [];
  for (const raw of response.data) {
    const parsed = readRule(raw);
    if (!parsed.success) return null;
    rows.push(parsed.data);
  }
  return { rows, count: response.count, lastPage: Math.max(1, Math.ceil(response.count / 50)) };
}
export async function readClassificationRule(
  client: SupabaseClient<Database>,
  householdId: string,
  id: string,
): Promise<RuleRecord | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('classification_rules_read')
    .select('*')
    .eq('household_id', householdId)
    .eq('id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const parsed = readRule(response.data);
  return parsed.success ? parsed.data : null;
}
export async function readRuleApplications(
  client: SupabaseClient<Database>,
  householdId: string,
  ids: string[],
): Promise<RuleApplication[] | null> {
  if (
    !z
      .array(z.uuid())
      .max(50)
      .refine((values) => new Set(values).size === values.length)
      .safeParse(ids).success
  )
    return null;
  if (!ids.length) return [];
  const response = await client
    .from('current_classification_rule_applications_read')
    .select('*', { count: 'exact' })
    .eq('household_id', householdId)
    .in('transaction_id', ids);
  if (response.error || !response.data || response.count !== response.data.length) return null;
  const rows: RuleApplication[] = [];
  for (const row of response.data) {
    const parsed = ruleApplicationSchema.safeParse({
      id: row.id,
      householdId: row.household_id,
      transactionId: row.transaction_id,
      ruleId: row.rule_id,
      ruleVersion: row.rule_version,
      state: row.state,
      reasonCode: row.reason_code,
      ruleSnapshot: row.rule_snapshot,
      candidates: row.candidates,
      generatedObligationId: row.generated_obligation_id,
      version: row.version,
      createdAt: row.created_at,
      undoneAt: row.undone_at,
    });
    if (!parsed.success || !ids.includes(parsed.data.transactionId)) return null;
    rows.push(parsed.data);
  }
  return new Set(rows.map((row) => row.transactionId)).size === rows.length ? rows : null;
}
export async function readRuleTransactionContext(
  client: SupabaseClient<Database>,
  householdId: string,
  id: string,
): Promise<{ transactionId: string; counterpartyEligible: boolean } | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const response = await client
    .from('review_transactions_read')
    .select('id,has_counterparty')
    .eq('household_id', householdId)
    .eq('id', id)
    .maybeSingle();
  if (response.error || !response.data) return null;
  const parsed = z
    .object({ id: z.literal(id), has_counterparty: z.boolean() })
    .safeParse(response.data);
  return parsed.success
    ? { transactionId: parsed.data.id, counterpartyEligible: parsed.data.has_counterparty }
    : null;
}
