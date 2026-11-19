import { z } from 'zod';
import { civilDate } from '@/domain/dates/civil';
import { incomeSchema } from '@/domain/money/income';

const id = z.uuid();
const amount = incomeSchema.shape.cents;
const version = z.number().int().nonnegative();
const signed = z.string().regex(/^(0|-?[1-9]\d*)$/);
const credits = z.tuple([signed, signed]);
const transfer = {
  id,
  version,
  fromMemberId: id,
  toMemberId: id,
  amountCents: amount,
  appliedCents: amount,
};

export const reimbursementSourceSchema = z.object({
  ...transfer,
  transferVersion: version.positive(),
  status: z.enum(['PENDING', 'CONFIRMED', 'REVERSED']),
  proofStatus: z.enum([
    'PROVEN',
    'AWAITING_POSTED',
    'AWAITING_OUTGOING',
    'NEEDS_REVIEW',
    'PERIOD_CLOSED',
  ]),
  description: z.string().min(1),
  pendingCents: amount,
  paidOn: civilDate.nullable(),
  postingDate: civilDate.nullable(),
});

export const reimbursementListSchema = z.object({
  page: version.positive(),
  pageSize: version.positive(),
  total: version,
  rows: z.array(reimbursementSourceSchema),
});

const review = {
  ...transfer,
  members: z.tuple([id, id]),
  excessCents: amount,
  paidOn: civilDate,
  postingDate: civilDate,
  creditsBefore: credits,
  creditsAfter: credits,
  creditsDelta: credits,
};

const application = z.object({
  ...review,
  version: z.literal(0),
  transferVersion: version.positive(),
  sourceId: id,
  proofStamp: z.string().regex(/^[0-9a-f]{64}$/),
});
const reversal = z.object({ ...review, version: z.literal(1), reversalDate: civilDate });

function consistentImpact(data: z.infer<typeof application> | z.infer<typeof reversal>) {
  const applied = BigInt(data.appliedCents);
  const from = data.members.indexOf(data.fromMemberId);
  const to = data.members.indexOf(data.toMemberId);
  if (from < 0 || to < 0 || from === to || data.amountCents === '0') return false;
  const delta = 'reversalDate' in data ? -applied : applied;
  return (
    BigInt(data.amountCents) === applied + BigInt(data.excessCents) &&
    BigInt(data.creditsDelta[from]) === delta &&
    BigInt(data.creditsDelta[to]) === -delta &&
    BigInt(data.creditsBefore[0]) + BigInt(data.creditsBefore[1]) === 0n &&
    data.creditsBefore.every(
      (before, i) => BigInt(before) + BigInt(data.creditsDelta[i]) === BigInt(data.creditsAfter[i]),
    )
  );
}

export const reimbursementPreviewSchema = application.refine(consistentImpact, {
  when: ({ value }) => application.safeParse(value).success,
});
export const reimbursementReversalSchema = reversal.refine(consistentImpact, {
  when: ({ value }) => reversal.safeParse(value).success,
});
export const reimbursementReason = z.string().trim().min(3).max(500);

export const reimbursementStatusLabels = {
  PENDING: 'Aguardando aplicação no acerto',
  CONFIRMED: 'Reembolso confirmado',
  REVERSED: 'Reembolso revertido',
} as const;

export const proofLabels = {
  PROVEN: 'Movimento processado',
  AWAITING_POSTED: 'Aguardando movimento processado',
  AWAITING_OUTGOING: 'Vincule a saída processada deste reembolso',
  NEEDS_REVIEW: 'Origem em revisão',
  PERIOD_CLOSED: 'Competência de origem fechada',
} as const;

export type ReimbursementSource = z.infer<typeof reimbursementSourceSchema>;
export type ReimbursementPreview = z.infer<typeof reimbursementPreviewSchema>;
export type ReimbursementReversal = z.infer<typeof reimbursementReversalSchema>;
