import { beforeEach, expect, test, vi } from 'vitest';
import { reportOccurrencePayment } from '@/app/app/compromissos/recorrencias/actions';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));

const id = 'a1000000-0000-4000-8000-000000000111';
const key = 'a1000000-0000-4000-8000-000000000112';
const report = {
  id,
  paidOn: '2026-10-28',
  cents: '12050',
  version: 1,
  key,
  reason: 'Comprovante sintético',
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

test('informa pagamento para conciliação usando somente o RPC de evidência da ocorrência', async () => {
  mocks.rpc.mockResolvedValue({
    data: { ok: true, data: { id }, version: 2, correlationId: key },
    error: null,
  });
  expect(await reportOccurrencePayment(report)).toMatchObject({ ok: true, version: 2 });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('report_occurrence_payment', {
    p_id: id,
    p_paid_on: report.paidOn,
    p_cents: report.cents,
    p_version: 1,
    p_key: key,
    p_reason: report.reason,
  });
  expect(mocks.revalidate).toHaveBeenCalledWith('/app/compromissos', 'layout');
});

test('recusa data inválida, valor zero e consentimento ausente antes de registrar evidência', async () => {
  expect(await reportOccurrencePayment({ ...report, paidOn: '2026-02-29' })).toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  expect(await reportOccurrencePayment({ ...report, cents: '0' })).toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  expect(mocks.access).not.toHaveBeenCalled();
  mocks.access.mockResolvedValue({ membership: { shared_policy_accepted_at: null } });
  expect(await reportOccurrencePayment(report)).toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.rpc).not.toHaveBeenCalled();
});
