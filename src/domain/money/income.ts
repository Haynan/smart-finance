import { z } from 'zod';
import { civilDate } from '../dates/civil';
import { allocate } from './allocate';

export const incomePeriod = civilDate.refine((value) => value.endsWith('-01'));
const cents = z.string().regex(/^(0|[1-9]\d{0,14})$/);
export const incomeSchema = z.object({
  memberId: z.uuid(),
  period: incomePeriod,
  cents,
  confirmed: z.boolean(),
  version: z.number().int().positive(),
});
export const incomeDataSchema = incomeSchema.omit({ version: true });
export type Income = z.infer<typeof incomeSchema>;
const common = { period: incomePeriod, sourcePeriod: incomePeriod.nullable() };
const weights = z.tuple([cents, cents]);
export const incomeBasisSchema = z.discriminatedUnion('status', [
  z.object({ ...common, status: z.literal('unavailable'), reason: z.enum(['MISSING', 'ZERO']) }),
  z.object({
    ...common,
    status: z.enum(['confirmed', 'projection']),
    sourcePeriod: incomePeriod,
    weights: weights.refine(([a, b]) => BigInt(a) + BigInt(b) > 0n, {
      when: ({ value }) => weights.safeParse(value).success,
    }),
    versions: z.tuple([z.number().int().positive(), z.number().int().positive()]),
    members: z.tuple([z.uuid(), z.uuid()]),
  }),
]);
export type IncomeBasis = z.infer<typeof incomeBasisSchema>;

export function resolveIncomeBasis(
  period: string,
  members: readonly [string, string],
  input: readonly Income[],
  projection = false,
): IncomeBasis {
  incomePeriod.parse(period);
  z.tuple([z.uuid(), z.uuid()]).parse(members);
  if (members[0] === members[1]) throw new RangeError('Integrantes precisam ser distintos.');
  const rows = z.array(incomeSchema).parse(input);
  function pair(sourcePeriod: string): IncomeBasis | null {
    const a = rows.find(
      (row) => row.memberId === members[0] && row.period === sourcePeriod && row.confirmed,
    );
    const b = rows.find(
      (row) => row.memberId === members[1] && row.period === sourcePeriod && row.confirmed,
    );
    if (!a || !b) return null;
    if (BigInt(a.cents) + BigInt(b.cents) === 0n)
      return { status: 'unavailable', period, sourcePeriod, reason: 'ZERO' };
    return {
      status: sourcePeriod === period ? 'confirmed' : 'projection',
      period,
      sourcePeriod,
      weights: [a.cents, b.cents],
      versions: [a.version, b.version],
      members: [a.memberId, b.memberId],
    };
  }
  const current = pair(period);
  if (current) return current;
  if (projection) {
    for (const previous of [
      ...new Set(rows.filter((row) => row.period < period).map((row) => row.period)),
    ]
      .sort()
      .reverse()) {
      const basis = pair(previous);
      if (basis) return basis;
    }
  }
  return { status: 'unavailable', period, sourcePeriod: null, reason: 'MISSING' };
}

export function incomePercents(basis: IncomeBasis): [string, string] | null {
  if (basis.status === 'unavailable') return null;
  const points = allocate(10000n, [BigInt(basis.weights[0]), BigInt(basis.weights[1])]);
  return points.map(
    (value) => `${value / 100n},${(value % 100n).toString().padStart(2, '0')}%`,
  ) as [string, string];
}
