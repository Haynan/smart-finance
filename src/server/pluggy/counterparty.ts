import 'server-only';
import { z } from 'zod';
import { providerTransactionSchema } from '@/domain/provider-data';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import { parseResult } from '@/server/commands/result';

const documentSchema = z
  .object({ type: z.enum(['CPF', 'CNPJ']), value: z.string().trim().max(32) })
  .refine(({ type, value }) =>
    type === 'CPF'
      ? /^(?:\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$/.test(value)
      : /^(?:\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/.test(value),
  )
  .transform(({ type, value }) => ({ type, value: value.replace(/[./-]/g, '') }))
  .refine(({ value }) => !/^(\d)\1+$/.test(value));

export function parseCounterpartyDocument(data: unknown, type: 'DEBIT' | 'CREDIT') {
  const payment = z
    .object({ payer: z.unknown().optional(), receiver: z.unknown().optional() })
    .safeParse(data);
  if (!payment.success) return null;
  const participant = z
    .object({ documentNumber: z.unknown() })
    .safeParse(type === 'DEBIT' ? payment.data.receiver : payment.data.payer);
  const document = documentSchema.safeParse(
    participant.success ? participant.data.documentNumber : null,
  );
  return document.success ? document.data : null;
}

export const transientTransactionSchema = providerTransactionSchema
  .extend({ paymentData: z.unknown().optional() })
  .transform(({ paymentData, ...transaction }) => ({
    ...transaction,
    counterpartyDocument: parseCounterpartyDocument(paymentData, transaction.type),
  }));

export async function fingerprintCounterparties(
  client: SupabaseClient<Database>,
  connectionId: string,
  entries: readonly unknown[],
): Promise<(string | null)[]> {
  const absent = entries.map(() => null);
  const documents = entries.map((entry) => {
    const row = z.object({ counterpartyDocument: z.unknown() }).safeParse(entry);
    const document = documentSchema.safeParse(row.success ? row.data.counterpartyDocument : null);
    return document.success ? document.data : null;
  });
  if (!documents.some(Boolean)) return absent;
  if (documents.length > 500) throw new Error('PROVIDER_UNAVAILABLE');
  try {
    const response = await client
      .rpc('fingerprint_transaction_counterparties', {
        p_connection_id: z.uuid().parse(connectionId),
        p_documents: documents,
      })
      .abortSignal(AbortSignal.timeout(5000));
    const result = parseResult(
      response.error ? null : response.data,
      z.object({
        fingerprints: z
          .array(
            z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .nullable(),
          )
          .length(entries.length),
      }),
    );
    if (
      !result.ok ||
      result.data.fingerprints.some((key, index) => documents[index] && key === null)
    )
      throw new Error('PROVIDER_UNAVAILABLE');
    return result.data.fingerprints.map((key, index) => (documents[index] ? key : null));
  } catch {
    throw new Error('PROVIDER_UNAVAILABLE');
  }
}
