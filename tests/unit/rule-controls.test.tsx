// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  RuleActiveControl,
  RuleApplyForm,
  RuleUndoControl,
} from '@/app/app/configuracoes/regras/rule-controls';
import { RuleApplicationNotice, RuleAudit } from '@/app/app/configuracoes/regras/rule-summary';
import type { ManualCatalog } from '@/server/manual-catalog';
import type { RuleRecord, RuleApplication } from '@/domain/classification-rules';
import {
  reviewRow,
  reviewPayload,
  reviewPreview,
  reviewId,
  reviewOtherId,
} from '../fixtures/transaction-review';
import { reviewTransaction as parseTransaction } from '@/server/transaction-review';
vi.mock('server-only', () => ({}));
const parsedTransaction = parseTransaction({
  ...reviewRow,
  has_counterparty: false,
  needs_review: false,
});
if (!parsedTransaction.success) throw new Error('Fixture de revisão inválida.');
const reviewTransaction = parsedTransaction.data;
const mocks = vi.hoisted(() => ({
  active: vi.fn(),
  preview: vi.fn(),
  apply: vi.fn(),
  previewUndo: vi.fn(),
  undo: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/app/configuracoes/regras/actions', () => ({
  setRuleActive: mocks.active,
  previewRuleApplication: mocks.preview,
  applyRule: mocks.apply,
  previewRuleUndo: mocks.previewUndo,
  undoRuleApplication: mocks.undo,
}));
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: reviewId, name: 'Integrante A' },
    { id: reviewOtherId, name: 'Integrante B' },
  ],
};
const rule: RuleRecord = {
  id: reviewOtherId,
  householdId: reviewId,
  name: 'Entradas sintéticas',
  priority: 10,
  mode: 'SUGGESTION',
  criteria: {
    description: 'sintético',
    accountId: null,
    counterpartyTransactionId: null,
    minCents: null,
    maxCents: null,
  },
  classification: { economicType: 'INCOME', categoryId: null, operatorId: null, policy: null },
  dateBasisConfirmed: false,
  active: true,
  version: 2,
  createdBy: reviewId,
  createdAt: '2026-11-01T12:00:00Z',
  updatedAt: '2026-11-01T12:00:00Z',
};
const app: RuleApplication = {
  id: reviewOtherId,
  householdId: reviewId,
  transactionId: reviewId,
  ruleId: rule.id,
  ruleVersion: 2,
  state: 'APPLIED',
  reasonCode: 'APPLIED',
  ruleSnapshot: rule,
  candidates: [],
  generatedObligationId: null,
  version: 1,
  createdAt: '2026-11-01T12:00:00Z',
  undoneAt: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.active.mockResolvedValue({ ok: true, data: { id: rule.id }, version: rule.version + 1 });
  mocks.preview.mockResolvedValue({
    ok: true,
    data: {
      rule: { id: rule.id, version: rule.version, name: rule.name },
      payload: reviewPayload,
      classification: reviewPreview,
    },
  });
  mocks.apply.mockResolvedValue({ ok: true });
  mocks.previewUndo.mockResolvedValue({
    ok: true,
    data: {
      id: app.id,
      version: 1,
      transactionId: reviewId,
      transactionVersion: 4,
      description: 'Entrada sintética',
      cents: '10000',
      before: {
        economicType: 'INCOME',
        categoryId: null,
        operatorId: null,
        reviewState: 'CONFIRMED',
        reviewedBy: reviewId,
        reviewedAt: '2026-11-01T12:00:00Z',
      },
      after: {
        economicType: 'UNCLASSIFIED',
        categoryId: null,
        operatorId: null,
        reviewState: 'UNREVIEWED',
        reviewedBy: null,
        reviewedAt: null,
      },
      generatedObligationId: null,
      purchase: null,
    },
  });
  mocks.undo.mockResolvedValue({ ok: true });
});
afterEach(cleanup);
test('US-05-02: auditoria da regra mostra configuração salva e acesso ao histórico inativo', () => {
  const { rerender } = render(
    <RuleAudit
      action="classification_rule.save"
      changes={{
        before: null,
        after: {
          name: rule.name,
          priority: rule.priority,
          mode: rule.mode,
          criteria: rule.criteria,
          classification: rule.classification,
          dateBasisConfirmed: rule.dateBasisConfirmed,
        },
      }}
      catalog={catalog}
      shell="periodo=2026-11"
    />,
  );
  expect(screen.getByText('Entradas sintéticas')).toBeVisible();
  expect(screen.getByText(/Sugestão para revisar/)).toBeVisible();
  rerender(
    <RuleAudit
      action="classification_rule.undo"
      changes={{
        before: {
          economicType: 'INCOME',
          categoryId: null,
          operatorId: null,
          reviewState: 'CONFIRMED',
          reviewedBy: reviewId,
          reviewedAt: '2026-11-01T12:00:00Z',
        },
        after: {
          economicType: 'UNCLASSIFIED',
          categoryId: null,
          operatorId: null,
          reviewState: 'UNREVIEWED',
          reviewedBy: null,
          reviewedAt: null,
        },
        cancelledObligationId: reviewOtherId,
      }}
      catalog={catalog}
      shell=""
    />,
  );
  expect(screen.getByRole('link', { name: 'Ver compra preservada no histórico' })).toHaveAttribute(
    'href',
    `/app/compromissos/${reviewOtherId}`,
  );
});
test('US-05-02: empate nomeia candidatos e pede revisão sem escolher uma regra', () => {
  render(
    <RuleApplicationNotice
      catalog={catalog}
      shell=""
      application={{
        ...app,
        state: 'SUGGESTED',
        reasonCode: 'TIE',
        ruleId: null,
        ruleVersion: null,
        ruleSnapshot: null,
        candidates: [
          { id: rule.id, name: 'Mercado A', priority: 10, mode: 'SUGGESTION' },
          { id: reviewId, name: 'Mercado B', priority: 10, mode: 'AUTO' },
        ],
      }}
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Empate entre regras');
  expect(screen.getByText(/Mercado A/)).toBeVisible();
  expect(screen.getByText(/Mercado B/)).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Revisar aplicação da regra' }),
  ).not.toBeInTheDocument();
});
test('US-05-02: origem aplicada mostra nome e versão do snapshot e o desfazimento é distinguido', () => {
  const { rerender } = render(
    <RuleApplicationNotice catalog={catalog} shell="" application={app} />,
  );
  expect(screen.getByText(/Entradas sintéticas.*versão 2/)).toBeVisible();
  rerender(
    <RuleApplicationNotice catalog={catalog} shell="" application={{ ...app, state: 'UNDONE' }} />,
  );
  expect(screen.getByText(/Aplicação da regra desfeita/)).toBeVisible();
});
test('US-05-02: desligar exige motivo e envia versão, sem reaplicar histórico', async () => {
  render(<RuleActiveControl rule={rule} />);
  fireEvent.click(screen.getByRole('button', { name: 'Desligar regra' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('três caracteres');
  fireEvent.change(screen.getByLabelText('Motivo da ativação ou pausa'), {
    target: { value: 'Pausar regra sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Desligar regra' }));
  await waitFor(() =>
    expect(mocks.active).toHaveBeenCalledWith(
      expect.objectContaining({
        id: rule.id,
        active: false,
        version: 2,
        reason: 'Pausar regra sintética',
      }),
    ),
  );
  expect(mocks.apply).not.toHaveBeenCalled();
});
test('US-05-02: aplicar regra a selecionados exige prévia e cancelar preserva seleção', async () => {
  render(<RuleApplyForm rule={rule} rows={[reviewTransaction]} catalog={catalog} />);
  fireEvent.change(screen.getByLabelText('Motivo da aplicação da regra'), {
    target: { value: 'Aplicação explícita sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar aplicação da regra' }));
  await screen.findByRole('dialog');
  expect(mocks.preview).toHaveBeenCalledWith({
    ruleId: rule.id,
    records: [{ id: reviewTransaction.id, version: reviewTransaction.version }],
  });
  expect(mocks.apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.getByLabelText('Motivo da aplicação da regra')).toHaveValue(
    'Aplicação explícita sintética',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar aplicação da regra' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.apply).toHaveBeenCalledTimes(1));
});
test('US-05-02: classificação confirmada bloqueia reaplicação com explicação', () => {
  render(
    <RuleApplyForm
      rule={rule}
      rows={[{ ...reviewTransaction, reviewState: 'CONFIRMED' }]}
      catalog={catalog}
    />,
  );
  expect(screen.getByRole('button', { name: 'Revisar aplicação da regra' })).toBeDisabled();
  expect(screen.getByText(/já confirmada/)).toBeVisible();
  expect(mocks.preview).not.toHaveBeenCalled();
});
test('US-05-02: desfazer mostra antes/depois e só envia comando após confirmação', async () => {
  render(<RuleUndoControl application={app} catalog={catalog} />);
  fireEvent.change(screen.getByLabelText('Motivo para desfazer a regra'), {
    target: { value: 'Desfazer classificação sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar desfazimento da regra' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('Classificação confirmada');
  expect(dialog).toHaveTextContent('Não revisado');
  expect(mocks.undo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(mocks.undo).toHaveBeenCalledWith(
      expect.objectContaining({
        id: app.id,
        version: 1,
        preview: expect.objectContaining({ transactionVersion: 4 }),
      }),
    ),
  );
});
