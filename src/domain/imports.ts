import { z } from 'zod';
import { civilDate } from './dates/civil';
import { statementOptionsSchema, statementRowSchema } from './statement-import';

const page = z.number().int().min(1).max(100000);
export const afterCursorSchema = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^\P{Cc}+$/u);
const cents = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const signedCents = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
export const importSourceLabels: Record<string, string> = {
  MANUAL: 'Relato manual',
  PLUGGY: 'Integração bancária',
  CSV: 'Arquivo CSV',
  OFX: 'Arquivo OFX',
};
export const importBatchSchema = z
  .strictObject({
    connectionId: z.uuid(),
    aliasId: z.uuid(),
    version: z.number().int().positive(),
    key: z.uuid(),
    product: z.enum(['TRANSACTIONS', 'BILLS']),
    page,
    after: afterCursorSchema.nullable().default(null),
    from: civilDate,
    to: civilDate,
    reason: z.string().trim().min(3).max(500),
  })
  .refine((value) => value.from <= value.to)
  .refine((value) =>
    value.product === 'BILLS'
      ? value.after === null
      : (value.page === 1) === (value.after === null),
  );
export const importCountsSchema = z.object({
  inserted: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  review: z.number().int().nonnegative(),
  bills: z.number().int().nonnegative(),
});
export const importPageResultSchema = importCountsSchema.extend({
  page,
  nextPage: page.nullable(),
  nextAfter: afterCursorSchema.nullable(),
  total: z.number().int().nonnegative().nullable(),
});
export type ImportPageResult = z.infer<typeof importPageResultSchema>;
export const importedTransactionSchema = z
  .object({
    transaction_id: z.uuid(),
    origin_transaction_id: z.uuid(),
    canonical_id: z.uuid(),
    origin_version: z.number().int().positive(),
    account_id: z.uuid(),
    description: z.string().min(1).max(1000),
    civil_date: civilDate,
    source_date_raw: z.string(),
    date_semantic: z.enum(['CIVIL', 'INSTANT']),
    direction: z.enum(['IN', 'OUT']),
    status: z.enum(['PENDING', 'POSTED']),
    cents: cents.nullable(),
    original_cents: signedCents,
    original_currency: z.string().regex(/^[A-Z]{3}$/),
    needs_review: z.boolean(),
  })
  .refine((value) => value.transaction_id === value.origin_transaction_id);
export const importedBillSchema = z.object({
  id: z.uuid(),
  account_id: z.uuid(),
  data: z.object({
    externalId: z.string().min(1),
    dueDate: civilDate.nullable(),
    closingDate: civilDate.nullable(),
    totalCents: signedCents.nullable(),
    originalTotalCents: signedCents.nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    payments: z.array(z.unknown()).nullable(),
    financeCharges: z.array(z.unknown()).nullable(),
  }),
});

const duplicateRecordSchema = z.object({
  id: z.uuid(),
  description: z.string().min(1).max(1000),
  date: civilDate,
  direction: z.enum(['IN', 'OUT']),
  source: z.enum(['MANUAL', 'PLUGGY', 'CSV', 'OFX']),
  cents: cents.nullable(),
  originalCents: signedCents.nullable(),
  originalCurrency: z.string().regex(/^[A-Z]{3}$/),
});
export const duplicateCandidateSchema = z
  .object({
    id: z.uuid(),
    account_id: z.uuid(),
    first_transaction_id: z.uuid(),
    second_transaction_id: z.uuid(),
    match_kind: z.enum(['ATTRIBUTES', 'PROVIDER_ID', 'BANK_REFERENCE']),
    matched_value: z.string().trim().min(1).max(200).nullable(),
    first_record: duplicateRecordSchema,
    second_record: duplicateRecordSchema,
  })
  .refine(
    (value) =>
      value.first_transaction_id !== value.second_transaction_id &&
      value.first_record.id === value.first_transaction_id &&
      value.second_record.id === value.second_transaction_id &&
      (value.match_kind === 'ATTRIBUTES') === (value.matched_value === null),
  );

export const importBatchReadSchema = z.object({
  id: z.uuid(),
  household_id: z.uuid(),
  account_id: z.uuid(),
  format: z.enum(['CSV', 'OFX']),
  file_hash: z.string().regex(/^[a-f0-9]{64}$/),
  mapping_hash: z.string().regex(/^[a-f0-9]{64}$/),
  file_bytes: z.number().int().positive(),
  total_rows: z.number().int().min(1).max(10000),
  next_ordinal: z.number().int().min(1).max(10001),
  source_account_reference: z.string().nullable(),
  source_account_type: z.enum(['BANK', 'CREDIT_CARD']).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  options: statementOptionsSchema,
  state: z.enum(['APPLYING', 'COMPLETE', 'UNDONE']),
  inserted: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  review: z.number().int().nonnegative(),
  candidates: z.number().int().nonnegative(),
  version: z.number().int().positive(),
  created_by: z.uuid(),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
  undone_at: z.iso.datetime({ offset: true }).nullable(),
});
export type ImportBatchRecord = z.infer<typeof importBatchReadSchema>;
export const importRowReadSchema = z
  .object({
    id: z.uuid(),
    household_id: z.uuid(),
    batch_id: z.uuid(),
    ordinal: z.number().int().positive(),
    transaction_id: z.uuid(),
    origin_transaction_id: z.uuid(),
    canonical_id: z.uuid(),
    origin_version: z.number().int().positive(),
    external_id: z.string().nullable(),
    outcome: z.enum(['INSERTED', 'UNCHANGED', 'REVIEW']),
    data: statementRowSchema,
    canonical: z.object({
      description: z.string(),
      civilDate,
      cents: cents.nullable(),
      originalCents: signedCents.nullable(),
      originalCurrency: z.string().nullable(),
      direction: z.enum(['IN', 'OUT']),
      status: z.enum(['PENDING', 'POSTED']),
      version: z.number().int().positive(),
    }),
    import_undone_at: z.iso.datetime({ offset: true }).nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .refine((value) => value.transaction_id === value.origin_transaction_id);
