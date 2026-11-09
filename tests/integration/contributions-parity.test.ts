import { expect, it } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { assertLocalDatabase } from '../../scripts/local-database.mjs';
import {
  contributionCredits,
  eligibleFunding,
  fundedResponsibility,
  fundingStageSchema,
} from '@/domain/money/contributions';

it('US-03-05: PostgreSQL e TypeScript usam as mesmas 1.000 entradas com seed fixa', () => {
  assertLocalDatabase(process.env);
  const inputs = fc.sample(
    fc.tuple(
      fc.bigInt({ min: 0n, max: 999999999999999n }),
      fc.bigInt({ min: 0n, max: 999999999999999n }),
      fc.bigInt({ min: 0n, max: 999999999999999n }),
    ),
    { seed: 20261106, numRuns: 1000 },
  );
  const expected: { funded: string[]; credits: string[]; eligible: string }[] = [];
  const values = inputs.map(([a, b, seed], index) => {
    const usedA = seed % (a + 1n),
      usedB = seed % (b + 1n);
    const amount = seed % (a + b - usedA - usedB + 1n);
    const paidA = seed % (amount + 1n);
    const stage = fundingStageSchema.options[index % fundingStageSchema.options.length];
    const debt = stage === 'LOAN_FUNDED_PURCHASE' ? seed % (amount + 1n) : 0n;
    const funded = fundedResponsibility(amount, [a, b], [usedA, usedB]);
    expected.push({
      funded: funded.map(String),
      credits: contributionCredits([paidA, amount - paidA], funded).map(String),
      eligible: eligibleFunding(stage, amount, debt).toString(),
    });
    return `(${index},${[amount, a, b, usedA, usedB, paidA].map((n) => `${n}::bigint`).join(',')},'${stage}',${debt}::bigint)`;
  });
  const sql = `with cases(n,amount,a,b,used_a,used_b,paid_a,stage,debt) as(values ${values.join(',')})
    select jsonb_build_object('funded',array[r.shares[1]::text,r.shares[2]::text],
      'credits',array[c.shares[1]::text,c.shares[2]::text],
      'eligible',private.funding_eligible_cents(stage,amount,debt)::text)
    from cases cross join lateral(select private.funded_responsibility(amount,a,b,used_a,used_b) as shares) r
      cross join lateral(select private.contribution_credits(paid_a,amount-paid_a,r.shares[1],r.shares[2]) as shares) c order by n;`;
  const output = execFileSync(
    'docker',
    [
      'exec',
      '-i',
      'supabase_db_smart-finance',
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
  );
  const actual = output
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(actual).toEqual(expected);
});
