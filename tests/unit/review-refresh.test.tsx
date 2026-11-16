// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ReviewQueue } from '@/app/app/lancamentos/review-queue';
import Transactions from '@/app/app/lancamentos/page';
import { reviewTransaction } from '@/server/transaction-review';
import type { ManualCatalog } from '@/server/manual-catalog';
import { rulePayloadSchema, type RuleRecord } from '@/domain/classification-rules';
import { reviewRow, reviewPreview, reviewId, reviewOtherId } from '../fixtures/transaction-review';
import { ruleApplicationPreview, rulePayload } from '../fixtures/classification-rule';
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  preview: vi.fn(),
  confirm: vi.fn(),
  rulePreview: vi.fn(),
  apply: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
  redirect: vi.fn(),
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({ client: {}, membership: { household_id: reviewOtherId } }),
}));
vi.mock('@/server/manual-catalog', () => ({ readManualCatalog: async () => catalog }));
vi.mock('@/server/transaction-review', async (original) => ({
  ...(await original<typeof import('@/server/transaction-review')>()),
  readTransactionReview: mocks.read,
}));
vi.mock('@/server/classification-rules', () => ({
  readRuleApplications: async () => [],
  readClassificationRule: async () => null,
}));
vi.mock('@/server/transfers', () => ({ readCurrentTransfers: async () => [] }));
vi.mock('@/app/app/lancamentos/review-actions', () => ({
  previewReview: mocks.preview,
  confirmReview: mocks.confirm,
  reloadReviewRecords: vi.fn(),
}));
vi.mock('@/app/app/configuracoes/regras/actions', () => ({
  previewRuleApplication: mocks.rulePreview,
  applyRule: mocks.apply,
  saveRule: vi.fn(),
  setRuleActive: vi.fn(),
  previewRuleUndo: vi.fn(),
  undoRuleApplication: vi.fn(),
}));
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: reviewId, name: 'Integrante A' },
    { id: reviewOtherId, name: 'Integrante B' },
  ],
};
const parsed = reviewTransaction({
  ...reviewRow,
  direction: 'IN',
  has_counterparty: false,
  needs_review: false,
});
if (!parsed.success) throw new Error('Fixture de revisão inválida.');
const row = parsed.data;
const rule: RuleRecord = {
  ...rulePayloadSchema.parse(rulePayload),
  id: reviewOtherId,
  householdId: reviewId,
  active: true,
  version: 2,
  createdBy: reviewId,
  createdAt: '2026-11-10T00:00:00Z',
  updatedAt: '2026-11-10T00:00:00Z',
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.preview.mockResolvedValue({ ok: true, data: reviewPreview });
  mocks.confirm.mockResolvedValue({ ok: true });
  mocks.rulePreview.mockResolvedValue({ ok: true, data: ruleApplicationPreview });
  mocks.apply.mockResolvedValue({ ok: true });
  mocks.read.mockResolvedValue({ rows: [row], count: 1, lastPage: 1 });
});
afterEach(cleanup);
test('página de lançamentos tem um título principal e reúne filtro, lista e paginação no painel', async () => {
  render(await Transactions({ searchParams: Promise.resolve({ periodo: '2026-11' }) }));
  const heading = screen.getByRole('heading', { level: 1, name: 'Lançamentos' });
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.queryByRole('heading', { name: 'Movimentos', level: 2 })).not.toBeInTheDocument();
  const header = heading.closest('header')!;
  expect(within(header).getByRole('link', { name: 'Novo lançamento manual' })).toHaveAttribute(
    'href',
    expect.stringContaining('periodo=2026-11'),
  );
  expect(within(header).getByRole('link', { name: 'Novo lançamento manual' })).toHaveAttribute(
    'title',
    'Novo lançamento manual',
  );
  expect(
    within(header).getByRole('link', { name: 'Novo lançamento manual' }).textContent?.trim(),
  ).toBe('');
  expect(screen.getByRole('button', { name: 'Aplicar filtros' })).toHaveAttribute(
    'title',
    'Aplicar filtros',
  );
  const panel = screen.getByRole('form', { name: 'Filtrar lançamentos' }).closest('section')!;
  expect(panel).not.toContainElement(header);
  expect(panel).toContainElement(
    screen.getByRole('table', { name: 'Lançamentos por data de caixa' }),
  );
  expect(panel).toContainElement(
    screen.getByRole('navigation', { name: 'Paginação dos lançamentos' }),
  );
});
function select() {
  fireEvent.click(
    within(screen.getByRole('table', { name: 'Lançamentos por data de caixa' })).getByRole(
      'checkbox',
    ),
  );
}
async function classify() {
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'INCOME' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Rascunho de revisão preservado' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
}
test('fila mantém rascunho e versão escolhida quando o RSC recebe uma versão nova', async () => {
  const { rerender } = render(
    <ReviewQueue rows={[row]} catalog={catalog} query="periodo=2026-11" />,
  );
  select();
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'INCOME' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Rascunho de revisão preservado' },
  });
  rerender(
    <ReviewQueue
      rows={[{ ...row, version: row.version + 1 }]}
      catalog={catalog}
      query="periodo=2026-11"
    />,
  );
  expect(screen.getByLabelText('Motivo da classificação')).toHaveValue(
    'Rascunho de revisão preservado',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  await screen.findByRole('dialog');
  expect(mocks.preview.mock.calls[0][0].records[0].version).toBe(row.version);
});
test('recibo da classificação sobrevive ao pai trocar a fila por zero registros', async () => {
  const props = { searchParams: Promise.resolve({ periodo: '2026-11', revisao: 'UNREVIEWED' }) };
  const { rerender } = render(await Transactions(props));
  select();
  await classify();
  mocks.read.mockResolvedValue({ rows: [], count: 0, lastPage: 1 });
  rerender(await Transactions(props));
  await waitFor(() =>
    expect(
      screen.getByText('Classificação registrada. Os pagamentos permanecem como estavam.'),
    ).toBeVisible(),
  );
  expect(screen.queryByRole('button', { name: 'Revisar classificação' })).not.toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
});
test('trocar filtro ou página limpa seleção definitivamente, preservando recibo', async () => {
  const props = (page: string) => ({
    searchParams: Promise.resolve({ periodo: '2026-11', pagina: page }),
  });
  mocks.read.mockResolvedValue({ rows: [row], count: 51, lastPage: 2 });
  const { rerender } = render(await Transactions(props('2')));
  select();
  await classify();
  rerender(await Transactions(props('1')));
  expect(screen.queryByRole('button', { name: 'Revisar classificação' })).not.toBeInTheDocument();
  expect(
    screen.getByText('Classificação registrada. Os pagamentos permanecem como estavam.'),
  ).toBeVisible();
  rerender(await Transactions(props('2')));
  expect(screen.queryByRole('button', { name: 'Revisar classificação' })).not.toBeInTheDocument();
});
test('rascunho da regra preserva CAS e recibo ao receber versões novas e perder os selecionados', async () => {
  const { rerender } = render(
    <ReviewQueue rows={[row]} rule={rule} catalog={catalog} query="periodo=2026-11" />,
  );
  select();
  fireEvent.change(screen.getByLabelText('Motivo da aplicação da regra'), {
    target: { value: 'Aplicação explícita preservada' },
  });
  rerender(
    <ReviewQueue
      rows={[{ ...row, version: row.version + 1 }]}
      rule={{ ...rule, version: 3 }}
      catalog={catalog}
      query="periodo=2026-11"
    />,
  );
  expect(screen.getByLabelText('Motivo da aplicação da regra')).toHaveValue(
    'Aplicação explícita preservada',
  );
  const preview = {
    ...ruleApplicationPreview,
    rule: { ...ruleApplicationPreview.rule, version: 3 },
  };
  mocks.rulePreview.mockResolvedValue({ ok: true, data: preview });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar aplicação da regra' }));
  await screen.findByRole('dialog');
  expect(mocks.rulePreview.mock.calls[0][0].records[0].version).toBe(row.version);
  rerender(
    <ReviewQueue
      rows={[{ ...row, version: row.version + 2 }]}
      rule={{ ...rule, version: 4 }}
      catalog={catalog}
      query="periodo=2026-11"
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  expect(mocks.apply).toHaveBeenCalledWith(
    expect.objectContaining({
      preview,
      records: preview.payload.records.map(({ id, version }) => ({ id, version })),
    }),
  );
  rerender(<ReviewQueue rows={[]} rule={rule} catalog={catalog} query="periodo=2026-11" />);
  expect(
    screen.getByText('Regra aplicada aos selecionados. Nenhum pagamento foi confirmado.'),
  ).toBeVisible();
});

test('recibo não tira foco de outro formulário quando a atualização remove a seleção', async () => {
  const view = (rows: (typeof row)[]) => (
    <>
      <input aria-label="Outro formulário" />
      <ReviewQueue rows={rows} catalog={catalog} query="periodo=2026-11" />
    </>
  );
  const { rerender } = render(view([row]));
  select();
  await classify();
  const other = screen.getByLabelText('Outro formulário');
  other.focus();
  rerender(view([]));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(other).toHaveFocus();
});
