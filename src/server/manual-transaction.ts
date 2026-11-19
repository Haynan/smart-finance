import 'server-only';
import { manualEntrySchema } from '@/domain/manual-entry';
import { z } from 'zod';
import type { Tables } from './db/database.types';

const recordSchema = manualEntrySchema.extend({
  id: z.uuid(),
  status: z.enum(['PENDING', 'POSTED']),
});
export function manualTransaction(
  row: Tables<'review_transactions_history_read'>,
  obligationId: string | null = null,
) {
  return recordSchema.safeParse({
    id: row.id,
    accountId: row.account_id,
    date: row.civil_date,
    cents: row.cents,
    description: row.description,
    direction: row.direction,
    economicType: row.economic_type,
    payerId: row.payer_id,
    operatorId: row.operational_member_id,
    categoryId: row.category_id,
    obligationId,
    status: row.status,
  });
}
