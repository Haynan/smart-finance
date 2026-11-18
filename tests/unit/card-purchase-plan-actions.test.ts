import { beforeEach, expect, test, vi } from 'vitest';
import {
  createCardPurchasePlan,
  previewCardPurchasePlan,
} from '@/app/app/contas/parcelamentos/actions';
import { previewCardPurchasePlan as calculate } from '@/domain/card-purchase-plans';
import { resolveIncomeBasis } from '@/domain/money/income';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));

const members = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
] as const;
const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const terms = {
  accountId: id,
  categoryId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  description: 'Compra sintética parcelada',
  contractDate: '2058-11-20',
  totalCents: '100000',
  installmentCount: 3,
  firstPeriod: '2058-12-01',
  firstDueDate: '2058-12-31',
  responsibility: { mode: 'HALF' },
};
const payload = { ...terms, adoptOccurrences: [] };
const preview = calculate(terms, resolveIncomeBasis('2058-11-01', members, []), members);
const request = { payload, preview, version: 0, key: id, reason: 'Conferir parcelas sintéticas' };
const response = (data: unknown, version = 1) => ({
  error: null,
  data: { ok: true, data, version, correlationId: id },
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

test('cria pela sessão humana com a prévia exata e CAS de criação', async () => {
  mocks.rpc.mockResolvedValueOnce(response(preview)).mockResolvedValueOnce(response({ id }));
  expect(await previewCardPurchasePlan(payload)).toMatchObject({ ok: true, data: preview });
  expect(await createCardPurchasePlan(request)).toMatchObject({ ok: true, data: { id } });
  expect(mocks.rpc.mock.calls).toEqual([
    ['preview_card_purchase_plan', { p_payload: payload }],
    [
      'create_card_purchase_plan',
      { p_payload: payload, p_preview: preview, p_version: 0, p_key: id, p_reason: request.reason },
    ],
  ]);
});

test('recusa aprovação incoerente ou prévia antiga de termos diferentes', async () => {
  expect(await createCardPurchasePlan({ ...request, version: 1 })).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
  });
  expect(
    await createCardPurchasePlan({ ...request, preview: { ...preview, occurrences: [] } }),
  ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(
    await createCardPurchasePlan({ ...request, payload: { ...payload, totalCents: '200000' } }),
  ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValue(
    response({ ...preview, occurrences: preview.occurrences.slice(0, 2) }),
  );
  expect(await previewCardPurchasePlan(payload)).toMatchObject({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
  });
});

test('aceite atual é obrigatório e uma resposta de criação inválida não vira recibo', async () => {
  mocks.access.mockResolvedValueOnce({ membership: { shared_policy_accepted_at: null } });
  expect(await createCardPurchasePlan(request)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValue(response({ id }, 2));
  expect(await createCardPurchasePlan(request)).toMatchObject({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
  });
});
