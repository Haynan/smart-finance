import { z } from 'zod';
import { incomeBasisSchema, incomePeriod } from '@/domain/money/income';
import { monthlySettlementSchema } from '@/domain/monthly-settlement';

export const closureKinds = [
  'UNCLASSIFIED',
  'FUNDING',
  'DIFFERENCES',
  'REPORTED',
  'INCOME',
  'OPEN_OBLIGATIONS',
  'PROVISIONAL',
  'REIMBURSEMENTS',
  'REIMBURSEMENT_EXCESS',
  'BANK_EXCESS',
  'CARD_EXCESS',
  'INTEGRITY',
] as const;
export const closureCheckKindSchema = z.enum(closureKinds);
export const closureCheckLabels = {
  UNCLASSIFIED: 'Movimentos sem classificação',
  FUNDING: 'Compras com origem pendente',
  DIFFERENCES: 'Diferenças a esclarecer',
  REPORTED: 'Informes aguardando conciliação',
  INCOME: 'Renda sem confirmação',
  OPEN_OBLIGATIONS: 'Obrigações em aberto',
  PROVISIONAL: 'Pagamentos provisórios',
  REIMBURSEMENTS: 'Reembolsos pendentes',
  REIMBURSEMENT_EXCESS: 'Excedente de reembolso',
  BANK_EXCESS: 'Saldo bancário sem alocação',
  CARD_EXCESS: 'Saldo de fatura em revisão',
  INTEGRITY: 'Integridade monetária',
} satisfies Record<z.infer<typeof closureCheckKindSchema>, string>;
const acceptance = closureCheckKindSchema.exclude(['INTEGRITY']);
const count = z.number().int().nonnegative();
const timestamp = z.iso.datetime({ offset: true });
const stamp = z.string().regex(/^[0-9a-f]{64}$/);
const acceptances = z
  .array(acceptance)
  .max(closureKinds.length - 1)
  .refine((items) => new Set(items).size === items.length);
const checks = z
  .array(
    z.object({
      kind: closureCheckKindSchema,
      count,
      cents: z
        .string()
        .regex(/^(0|[1-9]\d*)$/)
        .nullable(),
      required: z.boolean(),
    }),
  )
  .length(closureKinds.length)
  .refine(
    (items) =>
      new Set(items.map((item) => item.kind)).size === closureKinds.length &&
      items.every(({ kind, count, required }) => !required || (kind !== 'INTEGRITY' && count > 0)),
  );

const fields = z.object({
  id: z.uuid().nullable(),
  period: incomePeriod,
  version: count,
  status: z.enum(['OPEN', 'CLOSED', 'REOPENED']),
  closedAt: timestamp.nullable(),
  reopenedAt: timestamp.nullable(),
  stamp: stamp.nullable(),
  checks: z.union([checks, z.tuple([])]),
  accepted: acceptances,
  snapshot: z
    .object({ settlement: monthlySettlementSchema, incomeBasis: incomeBasisSchema, checks })
    .nullable(),
  history: z.array(
    z.object({
      version: count.positive(),
      action: z.enum(['CLOSE', 'REOPEN']),
      at: timestamp,
      eventId: z.uuid(),
    }),
  ),
});

export const periodClosureSchema = fields.refine((data) => {
  if (
    data.snapshot &&
    (data.snapshot.settlement.period !== data.period ||
      data.snapshot.incomeBasis.period !== data.period)
  )
    return false;
  if (!data.checks.length && (data.status !== 'CLOSED' || data.snapshot || data.accepted.length))
    return false;
  if (data.status === 'CLOSED') return data.id !== null && data.version > 0 && data.stamp === null;
  return data.stamp !== null && data.accepted.length === 0;
});

export const closureReason = z.string().trim().min(3).max(500);
const command = { period: incomePeriod, version: count, key: z.uuid(), reason: closureReason };
export const closePeriodSchema = z.strictObject({ ...command, acceptances, stamp });
export const reopenPeriodSchema = z.strictObject({ ...command, version: count.positive() });
export type PeriodClosure = z.infer<typeof periodClosureSchema>;
export type ClosureCheckKind = z.infer<typeof closureCheckKindSchema>;
export type ClosureAcceptance = z.infer<typeof acceptance>;
export type ClosePeriodInput = z.infer<typeof closePeriodSchema>;
export type ReopenPeriodInput = z.infer<typeof reopenPeriodSchema>;
