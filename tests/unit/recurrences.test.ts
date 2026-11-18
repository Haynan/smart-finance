import { beforeEach, expect, test, vi } from 'vitest';
import { recurrenceSchema } from '@/domain/recurrences';
import { createRecurrence, setRecurrenceCharge } from '@/app/app/compromissos/recorrencias/actions';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));

const id = 'a1000000-0000-4000-8000-000000000001';
const key = 'a1000000-0000-4000-8000-000000000002';
const initial = {
  description: 'Conta sintética',
  kind: 'FIXED',
  categoryId: id,
  beneficiary: null,
  accountId: null,
  operationalPayerId: id,
  firstPeriod: '2027-01-01',
  firstDueDate: '2027-02-28',
  intervalMonths: 1,
  occurrenceCount: null,
  regularCents: '15050',
  estimatedCents: null,
  adjustmentIndex: null,
  reviewMonth: null,
  reminderDays: 3,
  responsibility: { mode: 'HALF' },
};
const variable = { ...initial, kind: 'VARIABLE', regularCents: null, estimatedCents: '10000' };
const charge = {
  id,
  period: '2027-02-01',
  cents: '12345',
  version: 1,
  key,
  reason: 'Fevereiro sintético',
};
const response = (version: number, savedId = id) => ({
  data: { ok: true, data: { id: savedId }, version, correlationId: key },
  error: null,
});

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

test('distingue valor regular, índice desconhecido e estimativa variável', () => {
  for (const terms of [
    initial,
    { ...initial, kind: 'ADJUSTABLE', reviewMonth: 11 },
    variable,
    { ...variable, estimatedCents: null },
  ]) {
    expect(recurrenceSchema.parse(terms)).toEqual(terms);
  }
});

test.each([
  { regularCents: null },
  { regularCents: '0' },
  { regularCents: '15.05' },
  { estimatedCents: '1550' },
  { kind: 'VARIABLE' },
  { adjustmentIndex: 'Índice sintético' },
  { firstDueDate: '2027-02-29' },
  { firstPeriod: '2027-01-31' },
  { intervalMonths: 13 },
  { occurrenceCount: 0 },
  { responsibility: { mode: 'CUSTOM_PERCENT', points: ['1500', '8499'] } },
])('recusa termos incompatíveis %j', (changes) => {
  expect(recurrenceSchema.safeParse({ ...initial, ...changes }).success).toBe(false);
});

test('aceita percentual explícito com soma exata em pontos-base', () => {
  const responsibility = { mode: 'CUSTOM_PERCENT', points: ['1500', '8500'] };
  expect(recurrenceSchema.parse({ ...initial, responsibility }).responsibility).toEqual(
    responsibility,
  );
});

test('cadastra pela sessão autorizada e devolve um recibo validado', async () => {
  mocks.rpc.mockResolvedValue(response(1));
  expect(await createRecurrence({ payload: variable, key })).toMatchObject({
    ok: true,
    version: 1,
  });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('create_recurrence', {
    p_payload: variable,
    p_key: key,
  });
  expect(mocks.revalidate).toHaveBeenCalled();
});

test('aplica somente o valor daquela competência com CAS, motivo e chave de repetição', async () => {
  mocks.rpc.mockResolvedValue(response(2));
  expect(await setRecurrenceCharge(charge)).toMatchObject({ ok: true, version: 2 });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('set_recurrence_charge', {
    p_id: id,
    p_period: charge.period,
    p_cents: charge.cents,
    p_version: 1,
    p_key: key,
    p_reason: charge.reason,
  });
});

test('rejeita entrada inválida antes de acessar dados e exige compartilhamento vigente', async () => {
  expect(await setRecurrenceCharge({ ...charge, reason: '' })).toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  expect(mocks.access).not.toHaveBeenCalled();
  mocks.access.mockResolvedValue({ membership: { shared_policy_accepted_at: null } });
  expect(await createRecurrence({ payload: initial, key })).toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

test('distingue segundo fator, resposta inválida e recibo divergente', async () => {
  mocks.access.mockRejectedValueOnce(new Error('MFA_REQUIRED'));
  expect(await createRecurrence({ payload: initial, key })).toMatchObject({ code: 'MFA_REQUIRED' });
  mocks.rpc.mockResolvedValueOnce(response(2)).mockResolvedValueOnce(response(2, key));
  expect(await createRecurrence({ payload: initial, key })).toMatchObject({
    code: 'PROVIDER_UNAVAILABLE',
  });
  expect(await setRecurrenceCharge(charge)).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  expect(mocks.revalidate).not.toHaveBeenCalled();
});

test('registra rateio por valores apenas com base regular e soma exata em centavos', () => {
  const responsibility = { mode: 'CUSTOM_AMOUNT', amounts: ['7000', '8050'] };
  expect(recurrenceSchema.parse({ ...initial, responsibility }).responsibility).toEqual(
    responsibility,
  );
  expect(recurrenceSchema.safeParse({ ...variable, responsibility }).success).toBe(false);
  expect(
    recurrenceSchema.safeParse({
      ...initial,
      responsibility: { ...responsibility, amounts: ['7000', '8051'] },
    }).success,
  ).toBe(false);
});

test('aceita fim por competência e dados contratuais explícitos sem inferir reajuste', () => {
  const terms = {
    ...initial,
    kind: 'ADJUSTABLE',
    endPeriod: '2027-12-01',
    reviewDate: '2027-09-08',
    adjustmentIntervalMonths: 12,
    adjustmentEvidence: 'Protocolo de teste',
  };
  expect(recurrenceSchema.parse(terms)).toEqual(terms);
  for (const changes of [
    { endPeriod: '2026-12-01' },
    { occurrenceCount: 4 },
    { reviewDate: '2027-02-29' },
    { adjustmentIntervalMonths: 0 },
    { adjustmentEvidence: '' },
    { kind: 'FIXED' },
  ])
    expect(recurrenceSchema.safeParse({ ...terms, ...changes }).success).toBe(false);
});

test('preserva o titular do gasto independentemente do rateio e do pagador operacional', () => {
  const people = [id, key, null];
  for (const expenseOwnerId of people) {
    expect(recurrenceSchema.parse({ ...initial, expenseOwnerId })).toMatchObject({
      expenseOwnerId,
      operationalPayerId: id,
      responsibility: { mode: 'HALF' },
    });
  }
  expect(recurrenceSchema.safeParse({ ...initial, expenseOwnerId: 'desconhecido' }).success).toBe(
    false,
  );
});
