import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod, incomeSchema } from './money/income';
import { economicTypeSchema } from './manual-entry';
import {
  approvePurchase,
  approvalSchema,
  obligationApprovalSchema,
  purchaseSchema,
} from './money/responsibility';

const source = z.enum(['MANUAL', 'PLUGGY', 'CSV', 'OFX']);
const bankStatus = z.enum(['PENDING', 'POSTED']);
const reviewState = z.enum(['UNREVIEWED', 'CONFIRMED']);
const responsibility = z.enum(['PERSONAL_A', 'PERSONAL_B', 'SHARED', 'MIXED', 'UNASSIGNED']);
const version = z.number().int().positive();
const cents = incomeSchema.shape.cents;
const nullableId = z.uuid().nullable();
const filtersSchema = z.object({
  period: incomePeriod,
  page: z.number().int().min(1).max(100000),
  search: z
    .string()
    .trim()
    .max(100)
    .regex(/^\P{Cc}*$/u),
  accountId: nullableId,
  source: source.nullable(),
  bankStatus: bankStatus.nullable(),
  reviewState: z.enum(['UNREVIEWED', 'CONFIRMED', 'NEEDS_REVIEW']).nullable(),
  responsibility: responsibility.nullable(),
});
export type ReviewFilters = z.infer<typeof filtersSchema>;
export const reviewPageSize = 50;

export function parseReviewFilters(
  search: Record<string, string | string[] | undefined>,
  defaultPeriod: string,
) {
  const selectedPeriod = search.periodo ?? defaultPeriod;
  const selectedPage = search.pagina ?? '1';
  return filtersSchema.safeParse({
    period: typeof selectedPeriod === 'string' ? `${selectedPeriod}-01` : selectedPeriod,
    page:
      typeof selectedPage === 'string' && /^[1-9]\d{0,5}$/.test(selectedPage)
        ? Number(selectedPage)
        : selectedPage,
    search: search.busca ?? '',
    accountId: search.conta || null,
    source: search.origem || null,
    bankStatus: search.bancario || null,
    reviewState: search.revisao || null,
    responsibility: search.responsabilidade || null,
  });
}
export function reviewQuery(filters: ReviewFilters): string {
  const search = new URLSearchParams({ periodo: filters.period.slice(0, 7) });
  const entries = {
    pagina: filters.page > 1 ? String(filters.page) : null,
    busca: filters.search,
    conta: filters.accountId,
    origem: filters.source,
    bancario: filters.bankStatus,
    revisao: filters.reviewState,
    responsabilidade: filters.responsibility,
  };
  for (const [key, value] of Object.entries(entries)) if (value) search.set(key, value);
  return search.toString();
}

export const reviewPurchaseSchema = purchaseSchema.extend({
  contract: z.never().optional(),
  components: purchaseSchema.shape.components.element
    .extend({ categoryId: nullableId.optional() })
    .array()
    .min(1)
    .max(100),
});
export const reviewApprovalSchema = obligationApprovalSchema;
export const reviewPayloadSchema = z
  .strictObject({
    records: z
      .array(
        z
          .strictObject({
            id: z.uuid(),
            version,
            purchase: reviewPurchaseSchema.nullable(),
            obligationId: nullableId,
            obligationVersion: version.nullable(),
          })
          .refine(
            (row) =>
              (row.obligationId === null) === (row.obligationVersion === null) &&
              !(row.purchase && row.obligationId),
          ),
      )
      .min(1)
      .max(reviewPageSize)
      .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
    economicType: economicTypeSchema.exclude(['UNCLASSIFIED']),
    categoryId: nullableId,
    operatorId: nullableId,
  })
  .refine(
    (payload) =>
      ['EXPENSE', 'FEE'].includes(payload.economicType) ||
      payload.records.every((row) => row.purchase === null && row.obligationId === null),
  );
export type ReviewPayload = z.infer<typeof reviewPayloadSchema>;

const classification = z.object({
  economicType: economicTypeSchema,
  categoryId: nullableId,
  operatorId: nullableId,
  reviewState,
});
export const reviewPreviewSchema = z.object({
  count: z.number().int().min(1).max(reviewPageSize),
  records: z
    .array(
      z.object({
        id: z.uuid(),
        version,
        description: z.string().min(1).max(1000),
        cents: cents.refine((value) => value !== '0'),
        direction: z.enum(['IN', 'OUT']),
        source,
        status: bankStatus,
        before: classification,
        after: classification.extend({ reviewState: z.literal('CONFIRMED') }),
        purchase: reviewApprovalSchema.nullable(),
        obligationId: nullableId,
        obligationVersion: version.nullable(),
      }),
    )
    .min(1)
    .max(reviewPageSize),
});
export type ReviewPreview = z.infer<typeof reviewPreviewSchema>;

export function validateReviewPreview(input: unknown, value: unknown): ReviewPreview {
  const payload = reviewPayloadSchema.parse(input);
  const preview = reviewPreviewSchema.parse(value);
  if (preview.count !== payload.records.length || preview.records.length !== payload.records.length)
    throw new RangeError('A prévia deve conter somente os registros selecionados.');
  for (const [index, row] of preview.records.entries()) {
    const requested = payload.records[index];
    if (
      row.id !== requested.id ||
      row.version !== requested.version ||
      row.after.economicType !== payload.economicType ||
      row.after.categoryId !== payload.categoryId ||
      row.after.operatorId !== payload.operatorId
    )
      throw new RangeError('A prévia não corresponde à classificação solicitada.');
    if (requested.obligationId !== null && row.obligationId !== requested.obligationId)
      throw new RangeError('A obrigação da prévia não corresponde ao vínculo solicitado.');
    if (
      requested.obligationVersion !== null &&
      row.obligationVersion !== requested.obligationVersion
    )
      throw new RangeError('A obrigação mudou durante a revisão.');
    if (requested.purchase) {
      if (!row.purchase || requested.purchase.total !== row.cents)
        throw new RangeError('A compra deve corresponder ao valor do movimento.');
      if (row.purchase.contract)
        throw new RangeError('Vincule à obrigação existente para usar o rateio da contratação.');
      const approved = approvePurchase(
        requested.purchase,
        row.purchase.incomeBasis ?? {
          status: 'unavailable',
          period: requested.purchase.period,
          sourcePeriod: null,
          reason: 'MISSING',
        },
        row.purchase.members,
      );
      if (
        JSON.stringify(approvalSchema.parse(row.purchase)) !==
        JSON.stringify(approvalSchema.parse(approved))
      )
        throw new RangeError('A composição e o rateio não correspondem à prévia aprovada.');
      if (
        row.purchase.components.some(
          (component, position) =>
            component.categoryId !==
            (requested.purchase?.components[position].categoryId ?? payload.categoryId),
        )
      )
        throw new RangeError('As categorias dos componentes não correspondem à seleção.');
    }
  }
  return preview;
}

export const reviewTransactionSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  source,
  sourceDateRaw: z.string(),
  dateSemantic: z.enum(['CIVIL', 'INSTANT']),
  sourceInstant: z.iso.datetime({ offset: true }).nullable(),
  date: civilDate,
  period: incomePeriod,
  description: z.string().min(1).max(1000),
  cents: cents.nullable(),
  originalCents: z
    .string()
    .regex(/^(0|-?[1-9]\d{0,14})$/)
    .nullable(),
  originalCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  direction: z.enum(['IN', 'OUT']),
  status: bankStatus,
  economicType: economicTypeSchema,
  categoryId: nullableId,
  payerId: nullableId,
  operatorId: nullableId,
  reviewState,
  needsReview: z.boolean(),
  responsibility,
  version,
  accountName: z.string(),
  accountType: z.enum(['BANK', 'CASH', 'CREDIT_CARD']),
  ownership: z.enum(['INDIVIDUAL', 'JOINT']),
  ownerId: nullableId,
  hasObligation: z.boolean(),
  hasCounterparty: z.boolean(),
  obligationId: nullableId,
  obligationVersion: version.nullable(),
  importUndoneAt: z.iso.datetime({ offset: true }).nullable(),
  reviewedBy: nullableId,
  reviewedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type ReviewTransaction = z.infer<typeof reviewTransactionSchema>;
