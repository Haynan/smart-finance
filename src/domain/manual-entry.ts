import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomeSchema } from './money/income';

export const accountSchema = z
  .object({
    name: z.string().trim().min(3, 'Informe o nome da conta.').max(100),
    type: z.enum(['BANK', 'CASH', 'CREDIT_CARD']),
    ownership: z.enum(['INDIVIDUAL', 'JOINT']),
    ownerId: z.uuid().nullable(),
  })
  .refine((value) => (value.ownership === 'JOINT') === (value.ownerId === null), {
    path: ['ownerId'],
    message: 'Conta individual exige titular; conta conjunta não tem titular único.',
  });
export type ManualAccount = z.infer<typeof accountSchema> & { id: string };
export const accountRecordSchema = accountSchema.safeExtend({
  id: z.uuid(),
  version: z.number().int().positive(),
  balanceCents: z
    .string()
    .regex(/^(0|-?[1-9]\d{0,14})$/)
    .nullable(),
  balanceDate: civilDate.nullable(),
});
export const categorySchema = z.object({
  name: z.string().trim().min(1, 'Informe a categoria.').max(100),
  kind: z.enum(['INCOME', 'CONSUMPTION', 'FINANCING', 'UNDECOMPOSED']),
});
export type ManualCategory = z.infer<typeof categorySchema> & { id: string; archived: boolean };
export const categoryRecordSchema = categorySchema.extend({
  id: z.uuid(),
  archived: z.boolean(),
  version: z.number().int().positive(),
});
export const economicTypeSchema = z.enum([
  'UNCLASSIFIED',
  'INCOME',
  'EXPENSE',
  'OWN_TRANSFER',
  'CARD_PAYMENT',
  'COUPLE_SETTLEMENT',
  'LOAN_RECEIPT',
  'LOAN_REPAYMENT',
  'REFUND',
  'FEE',
]);
export const manualEntrySchema = z.object({
  accountId: z.uuid(),
  date: civilDate,
  direction: z.enum(['IN', 'OUT']),
  cents: incomeSchema.shape.cents.refine(
    (value) => value !== '0',
    'Informe um valor maior que zero.',
  ),
  description: z.string().trim().min(3, 'Descreva o lançamento.').max(200),
  economicType: economicTypeSchema,
  payerId: z.uuid().nullable(),
  operatorId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
  obligationId: z.uuid().nullable(),
});
export function validateManualEntry(
  input: unknown,
  account: ManualAccount,
  category: ManualCategory | null,
  members: readonly [string, string],
) {
  const entry = manualEntrySchema.parse(input);
  const people = z
    .tuple([z.uuid(), z.uuid()])
    .refine(([a, b]) => a !== b)
    .parse(members);
  const known = accountSchema.parse(account);
  if (
    entry.accountId !== z.uuid().parse(account.id) ||
    (known.ownerId !== null && !people.includes(known.ownerId))
  )
    throw new RangeError('Conta indisponível nesta família.');
  if ([entry.payerId, entry.operatorId].some((id) => id !== null && !people.includes(id)))
    throw new RangeError('Atribua somente integrantes desta família.');
  if (
    entry.categoryId !== null &&
    (!category || category.id !== entry.categoryId || category.archived)
  )
    throw new RangeError('Categoria indisponível ou arquivada. Escolha uma categoria ativa.');
  const card = known.type === 'CREDIT_CARD';
  if (
    card &&
    (entry.payerId !== null ||
      ['INCOME', 'LOAN_RECEIPT', 'LOAN_REPAYMENT', 'COUPLE_SETTLEMENT'].includes(
        entry.economicType,
      ))
  )
    throw new RangeError('Movimento de cartão não representa desembolso de um pagador.');
  const incoming =
    ['INCOME', 'LOAN_RECEIPT', 'REFUND'].includes(entry.economicType) ||
    (card && entry.economicType === 'CARD_PAYMENT');
  const outgoing =
    ['EXPENSE', 'FEE', 'LOAN_REPAYMENT'].includes(entry.economicType) ||
    (!card && entry.economicType === 'CARD_PAYMENT');
  if ((incoming && entry.direction !== 'IN') || (outgoing && entry.direction !== 'OUT'))
    throw new RangeError('Direção incompatível com o tipo econômico informado.');
  if (
    !card &&
    entry.direction === 'OUT' &&
    ['EXPENSE', 'FEE', 'CARD_PAYMENT', 'LOAN_REPAYMENT', 'COUPLE_SETTLEMENT'].includes(
      entry.economicType,
    ) &&
    entry.payerId === null
  )
    throw new RangeError('Informe quem financiou a saída. Titularidade não substitui pagador.');
  if (entry.obligationId !== null && !['EXPENSE', 'FEE'].includes(entry.economicType))
    throw new RangeError('Este tipo de movimento não vincula consumo diretamente.');
  return entry;
}
