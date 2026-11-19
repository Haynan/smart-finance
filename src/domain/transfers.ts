import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod, incomeSchema } from './money/income';
import { economicTypeSchema } from './manual-entry';

const nullableId = z.uuid().nullable();
const version = z.number().int().positive();
const cents = incomeSchema.shape.cents.refine((value) => value !== '0');
const status = z.enum(['PENDING', 'POSTED']);
const accountType = z.enum(['BANK', 'CASH', 'CREDIT_CARD']);
export const transferKindSchema = z.enum(['OWN_TRANSFER', 'CARD_PAYMENT', 'COUPLE_SETTLEMENT']);
export type TransferKind = z.infer<typeof transferKindSchema>;
const pointer = z.strictObject({ id: z.uuid(), version }).nullable();
export const transferPayloadSchema = z
  .strictObject({
    id: nullableId,
    kind: transferKindSchema,
    outgoing: pointer,
    incoming: pointer,
    fromMemberId: nullableId,
    toMemberId: nullableId,
  })
  .refine((value) => value.outgoing !== null || value.incoming !== null)
  .refine((value) => !value.outgoing || !value.incoming || value.outgoing.id !== value.incoming.id)
  .refine((value) =>
    value.kind === 'COUPLE_SETTLEMENT'
      ? value.fromMemberId !== null &&
        value.toMemberId !== null &&
        value.fromMemberId !== value.toMemberId
      : value.fromMemberId === null && value.toMemberId === null,
  );
export type TransferPayload = z.infer<typeof transferPayloadSchema>;

export const transferLegSchema = z.object({
  id: z.uuid(),
  version,
  description: z.string().min(1).max(1000),
  date: civilDate,
  cents: incomeSchema.shape.cents.nullable(),
  accountId: z.uuid(),
  accountName: z.string(),
  accountType,
  ownership: z.enum(['INDIVIDUAL', 'JOINT']),
  ownerId: nullableId,
  direction: z.enum(['OUT', 'IN']),
  status,
  source: z.enum(['MANUAL', 'PLUGGY', 'CSV', 'OFX']),
  economicType: economicTypeSchema,
  reviewState: z.enum(['UNREVIEWED', 'CONFIRMED']),
  needsReview: z.boolean(),
  importUndoneAt: z.iso.datetime({ offset: true }).nullable(),
  hasObligation: z.boolean(),
  hasPayment: z.boolean(),
  periodClosed: z.boolean(),
  activeTransferId: nullableId,
});
export type TransferLeg = z.infer<typeof transferLegSchema>;
const warning = z.enum([
  'COUNTERPART_PENDING',
  'BANK_PENDING',
  'PATRIMONIAL_FAMILY',
  'CARD_SETTLEMENT_PENDING',
  'COUPLE_SETTLEMENT_PENDING',
  'DECLARED_MEMBERS',
  'CLASSIFICATION_PRESERVED',
]);
const common = {
  kind: transferKindSchema,
  cents,
  outgoing: transferLegSchema.nullable(),
  incoming: transferLegSchema.nullable(),
  fromMemberId: nullableId,
  toMemberId: nullableId,
  incomeDelta: z.literal('0'),
  consumptionDelta: z.literal('0'),
  cashEffects: z
    .array(
      z.object({
        transactionId: z.uuid(),
        accountId: z.uuid(),
        centsSigned: z
          .string()
          .regex(/^(0|-?[1-9]\d{0,14})$/)
          .nullable(),
        status,
        accountType: z.enum(['BANK', 'CASH']),
      }),
    )
    .max(2),
  warnings: z.array(warning).refine((values) => new Set(values).size === values.length),
};
export const transferPreviewSchema = z
  .object({
    ...common,
    id: nullableId,
    version: z.number().int().nonnegative(),
    state: z.enum(['PENDING_COUNTERPART', 'LINKED']),
  })
  .refine((value) => (value.id === null) === (value.version === 0));
export type TransferPreview = z.infer<typeof transferPreviewSchema>;
export const transferReversalPreviewSchema = z.object({
  ...common,
  id: z.uuid(),
  version,
  state: z.literal('REVERSED'),
});
export type TransferReversalPreview = z.infer<typeof transferReversalPreviewSchema>;
export const transferBasisSchema = z.object({
  accountId: z.uuid(),
  accountType,
  direction: z.enum(['OUT', 'IN']),
  cents,
  currency: z.literal('BRL'),
  date: civilDate,
  economicType: economicTypeSchema,
});
export type TransferBasis = z.infer<typeof transferBasisSchema>;
export const transferRecordSchema = z.object({
  ...common,
  id: z.uuid(),
  version,
  state: z.enum(['PENDING_COUNTERPART', 'LINKED', 'REVERSED']),
  householdId: z.uuid(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  reversedAt: z.iso.datetime({ offset: true }).nullable(),
  needsReview: z.boolean(),
  outgoingBasis: transferBasisSchema.nullable(),
  incomingBasis: transferBasisSchema.nullable(),
});
export type TransferRecord = z.infer<typeof transferRecordSchema>;
export const transferSearchSchema = z.strictObject({
  sourceId: z.uuid(),
  kind: transferKindSchema,
  search: z
    .string()
    .trim()
    .max(100)
    .regex(/^\P{Cc}*$/u),
  accountId: nullableId,
  period: incomePeriod.nullable(),
  page: z.number().int().min(1).max(100000),
});
export type TransferSearch = z.infer<typeof transferSearchSchema>;
export const transferIdentitySchema = z.strictObject({ id: z.uuid(), version });

function validateBasis(value: TransferPreview | TransferReversalPreview) {
  const { outgoing, incoming } = value;
  const legs = [outgoing, incoming].filter((leg): leg is TransferLeg => leg !== null);
  if (!legs.length || outgoing?.direction === 'IN' || incoming?.direction === 'OUT')
    throw new RangeError('Escolha pelo menos uma ponta no sentido correspondente.');
  if (
    outgoing &&
    incoming &&
    (outgoing.id === incoming.id ||
      outgoing.accountId === incoming.accountId ||
      outgoing.cents !== incoming.cents)
  )
    throw new RangeError('As pontas devem ter o mesmo valor em contas diferentes.');
  if (legs.some((leg) => leg.cents !== value.cents))
    throw new RangeError('O valor da operação deve corresponder às origens.');
  if (
    value.kind === 'CARD_PAYMENT'
      ? outgoing?.accountType === 'CREDIT_CARD' ||
        (incoming !== null && incoming.accountType !== 'CREDIT_CARD')
      : legs.some((leg) => leg.accountType === 'CREDIT_CARD')
  )
    throw new RangeError('Tipos de conta incompatíveis com a finalidade declarada.');
  if (
    value.kind === 'COUPLE_SETTLEMENT'
      ? !value.fromMemberId || !value.toMemberId || value.fromMemberId === value.toMemberId
      : value.fromMemberId !== null || value.toMemberId !== null
  )
    throw new RangeError('Declare quem financia e quem recebe o acerto, sem inferir titularidade.');
  const cash = legs.filter((leg) => leg.accountType !== 'CREDIT_CARD');
  if (
    value.cashEffects.length !== cash.length ||
    new Set(value.cashEffects.map((effect) => effect.transactionId)).size !== cash.length
  )
    throw new RangeError('Preserve somente o fluxo individual das contas de caixa.');
  for (const leg of cash) {
    const effect = value.cashEffects.find((entry) => entry.transactionId === leg.id);
    if (
      !effect ||
      effect.accountId !== leg.accountId ||
      effect.accountType !== leg.accountType ||
      effect.status !== leg.status ||
      effect.centsSigned !== `${leg.direction === 'OUT' ? '-' : ''}${leg.cents}`
    )
      throw new RangeError('O fluxo de caixa diverge da origem preservada.');
  }
  const expected: z.infer<typeof warning>[] = [];
  if (legs.length === 1) expected.push('COUNTERPART_PENDING');
  if (legs.some((leg) => leg.status === 'PENDING')) expected.push('BANK_PENDING');
  if (
    value.kind === 'OWN_TRANSFER' &&
    (legs.some((leg) => leg.ownership === 'JOINT') ||
      (outgoing && incoming && outgoing.ownerId !== incoming.ownerId))
  )
    expected.push('PATRIMONIAL_FAMILY');
  if (value.kind === 'CARD_PAYMENT') expected.push('CARD_SETTLEMENT_PENDING');
  if (value.kind === 'COUPLE_SETTLEMENT') {
    expected.push('COUPLE_SETTLEMENT_PENDING');
    if (
      (outgoing?.ownership === 'INDIVIDUAL' && outgoing.ownerId !== value.fromMemberId) ||
      (incoming?.ownership === 'INDIVIDUAL' && incoming.ownerId !== value.toMemberId)
    )
      expected.push('DECLARED_MEMBERS');
  }
  if (value.state === 'REVERSED') expected.push('CLASSIFICATION_PRESERVED');
  if (
    expected.length !== value.warnings.length ||
    expected.some((entry) => !value.warnings.includes(entry))
  )
    throw new RangeError('A prévia deve explicar as pendências e a titularidade das origens.');
}

export function validateTransferPreview(input: unknown, raw: unknown): TransferPreview {
  const payload = transferPayloadSchema.parse(input);
  const value = transferPreviewSchema.parse(raw);
  if (
    value.id !== payload.id ||
    value.kind !== payload.kind ||
    value.fromMemberId !== payload.fromMemberId ||
    value.toMemberId !== payload.toMemberId
  )
    throw new RangeError('A prévia não corresponde ao vínculo solicitado.');
  for (const side of ['outgoing', 'incoming'] as const) {
    const selected = payload[side],
      leg = value[side];
    if (
      (selected === null) !== (leg === null) ||
      (selected && leg && (selected.id !== leg.id || selected.version !== leg.version))
    )
      throw new RangeError('A prévia deve preservar os IDs e as versões selecionados.');
    const completingReimbursement =
      side === 'outgoing' &&
      payload.kind === 'COUPLE_SETTLEMENT' &&
      payload.id !== null &&
      leg?.activeTransferId === payload.id &&
      value.incoming !== null;
    if (
      leg &&
      (leg.needsReview ||
        leg.importUndoneAt ||
        leg.hasObligation ||
        leg.hasPayment ||
        (leg.periodClosed && !completingReimbursement) ||
        (leg.activeTransferId !== null && leg.activeTransferId !== payload.id) ||
        !['UNCLASSIFIED', payload.kind].includes(leg.economicType))
    )
      throw new RangeError(
        'Uma origem exige revisão ou já possui vínculo financeiro incompatível.',
      );
  }
  if (value.state !== (value.outgoing && value.incoming ? 'LINKED' : 'PENDING_COUNTERPART'))
    throw new RangeError('Uma contraparte ausente deve permanecer pendente.');
  validateBasis(value);
  return value;
}
export function validateTransferReversal(input: unknown, raw: unknown): TransferReversalPreview {
  const selected = transferIdentitySchema.parse(input);
  const value = transferReversalPreviewSchema.parse(raw);
  if (value.id !== selected.id || value.version !== selected.version)
    throw new RangeError('A prévia da reversão não corresponde à versão selecionada.');
  validateBasis(value);
  return value;
}
