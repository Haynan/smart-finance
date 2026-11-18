import { beforeEach, expect, test, vi } from 'vitest';
import {
  createCardPurchasePlan,
  previewCardPurchasePlan,
  previewReleaseCardPurchaseMatch,
  releaseCardPurchaseMatch,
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
const match = {
  matchId: id,
  occurrenceId: id,
  occurrenceVersion: 2,
  transactionId: id,
  obligationId: id,
  transaction: {
    transactionId: id,
    canonicalId: id,
    accountId: id,
    version: 2,
    date: '2058-12-01',
    description: terms.description,
    cents: preview.occurrences[0].approval.total,
    originalCents: preview.occurrences[0].approval.total,
    originalCurrency: 'BRL',
    direction: 'OUT',
    economicType: 'EXPENSE',
    categoryId: terms.categoryId,
    operatorId: null,
    reviewState: 'CONFIRMED',
    responsibility: 'SHARED',
    needsReview: false,
    importUndoneAt: null,
    obligations: [{ id, version: 1, cents: preview.occurrences[0].approval.total }],
    provenance: [],
  },
  forecast: { id, version: 1, approval: preview.occurrences[0].approval },
};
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

test('libera somente a evidência conferida, com prévia e versão da ocorrência', async () => {
  mocks.rpc
    .mockResolvedValueOnce(response(match))
    .mockResolvedValueOnce(response({ id, occurrenceId: id }, 3));
  expect(await previewReleaseCardPurchaseMatch(id)).toMatchObject({ ok: true, data: match });
  expect(
    await releaseCardPurchaseMatch({
      payload: id,
      preview: match,
      version: 2,
      key: id,
      reason: request.reason,
    }),
  ).toMatchObject({ ok: true, version: 3 });
  expect(mocks.rpc.mock.calls).toEqual([
    ['preview_release_card_purchase_match', { p_match_id: id }],
    [
      'release_card_purchase_match',
      { p_match_id: id, p_preview: match, p_version: 2, p_key: id, p_reason: request.reason },
    ],
  ]);
});

test('preserva a obrigação classificada na prévia de adoção e rejeita outra origem', async () => {
  const first = preview.occurrences[0].approval;
  const adoption = {
    number: 1,
    transactionId: id,
    transactionVersion: 2,
    obligationId: id,
    obligationVersion: 1,
  };
  const proposed = { ...payload, adoptOccurrences: [adoption] };
  const reviewed = {
    ...preview,
    adoptOccurrences: [
      {
        ...adoption,
        approval: first,
        transaction: {
          transactionId: id,
          canonicalId: id,
          accountId: id,
          version: 2,
          date: '2058-12-01',
          description: terms.description,
          cents: first.total,
          originalCents: first.total,
          originalCurrency: 'BRL',
          direction: 'OUT',
          economicType: 'EXPENSE',
          categoryId: terms.categoryId,
          operatorId: null,
          reviewState: 'CONFIRMED',
          responsibility: 'SHARED',
          needsReview: false,
          importUndoneAt: null,
          obligations: [{ id, version: 1, cents: first.total }],
          provenance: [],
        },
      },
    ],
  };
  mocks.rpc.mockResolvedValueOnce(response(reviewed)).mockResolvedValueOnce(response({ id }));
  expect(await previewCardPurchasePlan(proposed)).toMatchObject({ ok: true, data: reviewed });
  expect(
    await createCardPurchasePlan({ ...request, payload: proposed, preview: reviewed }),
  ).toMatchObject({ ok: true, data: { id } });
  const wrong = {
    ...reviewed,
    adoptOccurrences: [{ ...reviewed.adoptOccurrences[0], obligationId: terms.categoryId }],
  };
  expect(
    await createCardPurchasePlan({ ...request, payload: proposed, preview: wrong }),
  ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
});
