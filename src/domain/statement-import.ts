import { z } from 'zod';
import { civilDate } from './dates/civil';

export const STATEMENT_FILE_LIMIT = 2 * 1024 * 1024;
export const STATEMENT_ROW_LIMIT = 10000;
export const STATEMENT_BATCH_SIZE = 200;
const currency = z.string().regex(/^[A-Z]{3}$/);
const encoding = z.enum(['utf-8', 'windows-1252']);
const column = z.number().int().min(0).max(999);
const cents = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const signedCents = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const direction = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('SIGNED') }),
  z
    .strictObject({
      mode: z.literal('COLUMN'),
      column,
      inValue: z.string().trim().min(1).max(100),
      outValue: z.string().trim().min(1).max(100),
    })
    .refine((value) => value.inValue !== value.outValue),
]);
export const statementOptionsSchema = z.discriminatedUnion('format', [
  z
    .strictObject({
      format: z.literal('CSV'),
      encoding,
      delimiter: z.enum([',', ';']),
      hasHeader: z.boolean(),
      dateFormat: z.enum(['BR', 'ISO']),
      numberFormat: z.enum(['PT_BR', 'EN_US']),
      currency,
      columns: z.strictObject({ date: column, description: column, amount: column }),
      direction,
    })
    .refine((value) => {
      const columns = Object.values(value.columns);
      if (value.direction.mode === 'COLUMN') columns.push(value.direction.column);
      return new Set(columns).size === columns.length;
    }),
  z.strictObject({ format: z.literal('OFX'), encoding }),
]);
export type StatementOptions = z.infer<typeof statementOptionsSchema>;
export const statementRowSchema = z
  .strictObject({
    ordinal: z.number().int().min(1).max(STATEMENT_ROW_LIMIT),
    externalId: z.string().trim().min(1).max(200).nullable(),
    sourceDateRaw: z.string().min(1).max(100),
    dateSemantic: z.enum(['CIVIL', 'INSTANT']),
    civilDate,
    instant: z.iso.datetime({ offset: true }).nullable(),
    description: z.string().trim().min(1).max(1000),
    originalCents: signedCents,
    originalCurrency: currency,
    cents: cents.nullable(),
    direction: z.enum(['IN', 'OUT']),
    status: z.literal('POSTED'),
  })
  .refine(
    (row) =>
      (row.dateSemantic === 'CIVIL') === (row.instant === null) &&
      (row.originalCurrency === 'BRL'
        ? row.cents === row.originalCents.replace(/^-/, '')
        : row.cents === null),
  );
export type StatementRow = z.infer<typeof statementRowSchema>;
export const statementManifestBaseSchema = z.strictObject({
  accountId: z.uuid(),
  accountVersion: z.number().int().positive(),
  format: z.enum(['CSV', 'OFX']),
  fileHash: hash,
  mappingHash: hash,
  fileBytes: z.number().int().min(1).max(STATEMENT_FILE_LIMIT),
  totalRows: z.number().int().min(1).max(STATEMENT_ROW_LIMIT),
  sourceAccountReference: z.string().min(1).max(200).nullable(),
  sourceAccountType: z.enum(['BANK', 'CREDIT_CARD']).nullable(),
  currency,
  options: statementOptionsSchema,
});
export const statementManifestSchema = statementManifestBaseSchema
  .extend({
    startOrdinal: z.number().int().min(1).max(STATEMENT_ROW_LIMIT),
    rows: z.array(statementRowSchema).min(1).max(STATEMENT_BATCH_SIZE),
  })
  .refine(
    (value) =>
      value.format === value.options.format &&
      (value.format === 'CSV'
        ? value.sourceAccountType === null && value.sourceAccountReference === null
        : value.sourceAccountType !== null && value.sourceAccountReference !== null) &&
      value.rows.every(
        (row, index) =>
          row.ordinal === value.startOrdinal + index &&
          row.ordinal <= value.totalRows &&
          (value.format === 'CSV' ? row.externalId === null : row.externalId !== null),
      ),
  );
export type StatementManifest = z.infer<typeof statementManifestSchema>;
export const fileImportCountsSchema = z.object({
  inserted: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  review: z.number().int().nonnegative(),
  candidates: z.number().int().nonnegative(),
});
export const fileImportBatchSchema = z.object({
  id: z.uuid(),
  state: z.enum(['APPLYING', 'COMPLETE', 'UNDONE']),
  nextOrdinal: z
    .number()
    .int()
    .min(1)
    .max(STATEMENT_ROW_LIMIT + 1),
  version: z.number().int().positive(),
});
export const fileImportCandidateSchema = z.object({
  ordinal: z.number().int().min(1).max(STATEMENT_ROW_LIMIT),
  transactionId: z.uuid(),
  description: z.string().min(1).max(1000),
  civilDate,
  cents: cents.nullable(),
  direction: z.enum(['IN', 'OUT']),
  source: z.enum(['MANUAL', 'PLUGGY', 'CSV', 'OFX']),
});
export const fileImportBlockPreviewSchema = z.object({
  approval: statementManifestSchema,
  batch: fileImportBatchSchema.nullable(),
  counts: fileImportCountsSchema,
  candidates: z.array(fileImportCandidateSchema).max(STATEMENT_BATCH_SIZE),
});
export const fileImportPreviewSchema = z.object({
  manifest: statementManifestBaseSchema,
  rows: z.array(statementRowSchema).min(1).max(STATEMENT_ROW_LIMIT),
  approvals: z
    .array(statementManifestSchema)
    .min(1)
    .max(STATEMENT_ROW_LIMIT / STATEMENT_BATCH_SIZE),
  batch: fileImportBatchSchema.nullable(),
  counts: fileImportCountsSchema,
  candidates: z.array(fileImportCandidateSchema).max(STATEMENT_ROW_LIMIT),
});
export type FileImportPreview = z.infer<typeof fileImportPreviewSchema>;
export const fileImportCommitSchema = fileImportCountsSchema.extend({
  batchId: z.uuid(),
  state: z.enum(['APPLYING', 'COMPLETE', 'UNDONE']),
  nextOrdinal: z
    .number()
    .int()
    .min(1)
    .max(STATEMENT_ROW_LIMIT + 1),
  totalRows: z.number().int().min(1).max(STATEMENT_ROW_LIMIT),
});
export type FileImportCommit = z.infer<typeof fileImportCommitSchema>;
export const fileImportUndoApprovalSchema = z
  .strictObject({
    batchId: z.uuid(),
    version: z.number().int().positive(),
    transactionIds: z.array(z.uuid()).max(STATEMENT_ROW_LIMIT),
    transactionVersions: z.array(z.number().int().positive()).max(STATEMENT_ROW_LIMIT),
  })
  .refine(
    (value) =>
      value.transactionIds.length === value.transactionVersions.length &&
      new Set(value.transactionIds).size === value.transactionIds.length,
  );
export const fileImportUndoPreviewSchema = z.object({
  approval: fileImportUndoApprovalSchema,
  rows: z.number().int().nonnegative(),
  blocked: z.object({ code: z.string(), reason: z.string() }).nullable(),
});
export const fileImportUndoResultSchema = z.object({
  batchId: z.uuid(),
  state: z.literal('UNDONE'),
  rows: z.number().int().nonnegative(),
});
