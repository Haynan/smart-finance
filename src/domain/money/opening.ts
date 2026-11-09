import { z } from 'zod';
import { civilDate } from '../dates/civil';
import { incomeSchema } from './income';

const signed = z.string().regex(/^(0|-?[1-9]\d{0,14})$/);
const pair = z.tuple([signed, signed]);
export const openingPayloadSchema = z.object({
  date: civilDate,
  credits: pair.refine(([a, b]) => BigInt(a) + BigInt(b) === 0n, {
    when: ({ value }) => pair.safeParse(value).success,
  }),
});
export const openingSchema = openingPayloadSchema.extend({
  id: z.uuid(),
  postingDate: civilDate,
  members: z.tuple([z.uuid(), z.uuid()]).refine(([a, b]) => a !== b),
  proposedBy: z.uuid(),
  acceptedBy: z.uuid().nullable(),
  status: z.enum(['PENDING', 'CONFIRMED', 'REVERSED']),
  version: z.number().int().positive(),
});
export type OpeningBalance = z.infer<typeof openingSchema>;
export function openingCredits(amount: string, creditor: string): [string, string] {
  incomeSchema.shape.cents.parse(amount);
  z.enum(['a', 'b', 'none']).parse(creditor);
  if ((amount === '0') !== (creditor === 'none'))
    throw new RangeError('Identifique quem recebe ou confirme a ausência de saldo anterior.');
  const a = creditor === 'a' ? BigInt(amount) : creditor === 'b' ? -BigInt(amount) : 0n;
  return [String(a), String(-a)];
}
