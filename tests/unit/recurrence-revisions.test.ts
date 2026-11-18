import { beforeEach, expect, test, vi } from 'vitest';
import {
  previewRecurrenceRevision,
  saveRecurrenceRevision,
} from '@/app/app/compromissos/recorrencias/actions';
import { recurrenceRevisionInput } from '@/domain/recurrences';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));

const id = 'a1000000-0000-4000-8000-000000000101';
const key = 'a1000000-0000-4000-8000-000000000102';
const payload = {
  id,
  kind: 'AMOUNT',
  period: '2028-02-01',
  cents: '275000',
  customAmounts: null,
};
const current = {
  dueDate: '2028-02-29',
  cents: '262500',
  shares: ['183750', '78750'],
  responsibilityStatus: 'APPROVED',
  basisFingerprint: 'a'.repeat(64),
};
const next = { ...current, cents: '275000', shares: ['192500', '82500'] };
const preview = {
  payload,
  version: 2,
  currentRegularCents: '262500',
  until: null,
  occurrences: [
    {
      id,
      sequence: 2,
      period: '2028-02-01',
      originalCents: '250000',
      originalDueDate: '2028-02-29',
      current,
      next,
      obligationVersion: 1,
      occurrenceVersion: 1,
      blockedBy: null,
    },
  ],
};
const request = { payload, preview, key, reason: 'Reajuste sintético registrado no contrato' };
const response = (data: unknown, version = 2) => ({
  data: { ok: true, data, version, correlationId: key },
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

test('prévia e confirmação só aceitam o mesmo reajuste explícito de valor e vigência', async () => {
  mocks.rpc.mockResolvedValueOnce(response(preview)).mockResolvedValueOnce(response({ id }, 3));
  expect(await previewRecurrenceRevision(payload)).toMatchObject({ ok: true, data: preview });
  expect(await saveRecurrenceRevision(request)).toMatchObject({ ok: true, version: 3 });
  expect(mocks.rpc.mock.calls).toEqual([
    ['preview_recurrence_revision', { p_payload: payload }],
    [
      'save_recurrence_revision',
      {
        p_payload: payload,
        p_preview: preview,
        p_version: 2,
        p_key: key,
        p_reason: request.reason,
      },
    ],
  ]);
  expect(mocks.revalidate).toHaveBeenCalled();
});

test('recusa prévia para outro reajuste, versão divergente e parcelas incoerentes', async () => {
  expect(
    await saveRecurrenceRevision({ ...request, payload: { ...payload, cents: '300000' } }),
  ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(
    await saveRecurrenceRevision({
      ...request,
      preview: {
        ...preview,
        occurrences: [
          { ...preview.occurrences[0], next: { ...next, shares: ['195000', '82500'] } },
        ],
      },
    }),
  ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce(response(preview, 7));
  expect(await previewRecurrenceRevision(payload)).toMatchObject({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
  });
});

test('aceita datas civis e não converte pontos/valores fracionários em centavos', () => {
  expect(
    recurrenceRevisionInput.safeParse({
      id,
      kind: 'DUE_DATE',
      period: '2028-02-01',
      dueDate: '2028-02-29',
    }).success,
  ).toBe(true);
  expect(
    recurrenceRevisionInput.safeParse({
      id,
      kind: 'DUE_DATE',
      period: '2027-02-01',
      dueDate: '2027-02-29',
    }).success,
  ).toBe(false);
  expect(
    recurrenceRevisionInput.safeParse({ ...payload, customAmounts: ['2750.00', '0'] }).success,
  ).toBe(false);
  expect(
    recurrenceRevisionInput.safeParse({ ...payload, customAmounts: ['200000', '75001'] }).success,
  ).toBe(false);
  expect(
    recurrenceRevisionInput.safeParse({ ...payload, customAmounts: ['200000', '75000'] }).success,
  ).toBe(true);
});
