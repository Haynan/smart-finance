import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { provisionalPaymentCreditSchema } from '@/domain/money/payments';
import type { Database } from './db/database.types';

export async function readProvisionalPaymentCredit(
  client: SupabaseClient<Database>,
  householdId: string,
  paymentId: string,
  version: number,
) {
  const response = await client
    .from('payment_provisional_credits_read')
    .select('pending_contributions,funding,credits')
    .eq('household_id', householdId)
    .eq('payment_id', paymentId)
    .eq('payment_version', version)
    .maybeSingle();
  const parsed = provisionalPaymentCreditSchema.safeParse(response.data);
  return !response.error && parsed.success ? parsed.data : null;
}
