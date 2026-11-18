import { beforeEach, expect, test, vi } from 'vitest';
import { monthlyPlanSchema, monthlyPlanEntrySchema } from '@/domain/monthly-plan';
import { saveMonthlyPlanEntry } from '@/app/app/compromissos/orcamento/actions';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
const id = 'a1000000-0000-4000-8000-000000000121';
const key = 'a1000000-0000-4000-8000-000000000122';
const period = '2070-04-01';
const limit = { kind: 'LIMIT', period, categoryId: id, cents: '0' };
const income = {
  kind: 'INCOME',
  id: null,
  period,
  expectedOn: '2070-04-17',
  description: 'Receita sintética',
  cents: '5000000',
};
const cash = {
  knownBalanceCents: '1000000000000000',
  knownAccounts: 1,
  totalAccounts: 1,
  balanceDate: '2070-03-31',
  knownDueCents: '13000',
  estimatedDueCents: '2500',
  financingDueCents: '3000',
  financingUnknownCount: 0,
  unknownDueCount: 0,
  netCents: '1000000004984500',
  committedBasisPoints: null,
};
const plan = {
  period,
  cash,
  confirmedIncomeCents: null,
  expectedIncomeCents: '5000000',
  categories: {
    total: 1,
    rows: [
      {
        id: null,
        name: 'Sem categoria',
        limitCents: null,
        limitVersion: null,
        knownCents: '46000',
        estimatedCents: '0',
        unknownCount: 0,
      },
    ],
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({
    client: { rpc: mocks.rpc },
    membership: {
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 'v1',
      shared_policy_version: 'v1',
    },
  });
});

test('mantém centavos agregados, limite zero e entrada prevista sem renda confirmada', () => {
  expect(monthlyPlanEntrySchema.parse(limit)).toEqual(limit);
  expect(monthlyPlanEntrySchema.parse(income)).toEqual(income);
  expect(monthlyPlanSchema.parse(plan)).toEqual(plan);
  expect(monthlyPlanEntrySchema.safeParse({ ...income, expectedOn: '2070-05-01' }).success).toBe(
    false,
  );
  expect(monthlyPlanEntrySchema.safeParse({ ...income, cents: '0' }).success).toBe(false);
});

test('rejeita percentual sem renda confirmada ou caixa líquido com cobertura incompleta', () => {
  expect(
    monthlyPlanSchema.safeParse({ ...plan, cash: { ...cash, committedBasisPoints: '500' } })
      .success,
  ).toBe(false);
  expect(
    monthlyPlanSchema.safeParse({ ...plan, cash: { ...cash, totalAccounts: 2 } }).success,
  ).toBe(false);
  expect(
    monthlyPlanSchema.safeParse({ ...plan, cash: { ...cash, unknownDueCount: 1 } }).success,
  ).toBe(false);
});

test('grava previsão com sessão financeira e revisa apenas a versão conferida', async () => {
  const payload = { ...income, id };
  const command = { payload, version: 1, key, reason: 'Receita de teste ajustada' };
  mocks.rpc.mockResolvedValue({
    error: null,
    data: { ok: true, data: { id }, version: 2, correlationId: key },
  });
  expect(await saveMonthlyPlanEntry(command)).toMatchObject({ ok: true, version: 2 });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('save_monthly_plan_entry', {
    p_payload: payload,
    p_version: 1,
    p_reason: command.reason,
    p_key: key,
  });
  expect(mocks.revalidate).toHaveBeenCalled();
});
