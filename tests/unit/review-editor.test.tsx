// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ReviewEditor } from '@/app/app/lancamentos/review-editor';
import { ReviewQueue } from '@/app/app/lancamentos/review-queue';
import { HiddenValues } from '@/components/privacy';
import { ReviewOriginal, ReviewAudit } from '@/app/app/lancamentos/review-summary';
import type { ReviewTransaction } from '@/domain/transaction-review';
import type { ManualCatalog } from '@/server/manual-catalog';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  confirm: vi.fn(),
  refresh: vi.fn(),
  reload: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/app/lancamentos/review-actions', () => ({
  previewReview: mocks.preview,
  confirmReview: mocks.confirm,
  reloadReviewRecords: mocks.reload,
}));
vi.mock('@/app/app/configuracoes/regras/actions', () => ({
  saveRule: vi.fn(),
  setRuleActive: vi.fn(),
  previewRuleApplication: vi.fn(),
  applyRule: vi.fn(),
  previewRuleUndo: vi.fn(),
  undoRuleApplication: vi.fn(),
}));
const id = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const categoryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const catalog: ManualCatalog = {
  accounts: [],
  categories: [
    { id: categoryId, name: 'Consumo sintético', kind: 'CONSUMPTION', archived: false, version: 1 },
  ],
  members: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Integrante A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Integrante B' },
  ],
};
const row: ReviewTransaction = {
  hasCounterparty: false,
  id,
  accountId: id,
  source: 'CSV',
  date: '2026-11-15',
  period: '2026-11-01',
  description: 'Mercado sintético',
  cents: '10000',
  direction: 'OUT',
  status: 'POSTED',
  economicType: 'UNCLASSIFIED',
  categoryId: null,
  operatorId: null,
  payerId: null,
  reviewState: 'UNREVIEWED',
  needsReview: false,
  responsibility: 'UNASSIGNED',
  version: 1,
  hasObligation: false,
  obligationId: null,
  obligationVersion: null,
  accountName: 'Conta sintética',
  accountType: 'BANK',
  ownership: 'INDIVIDUAL',
  ownerId: catalog.members[0].id,
  originalCents: '10000',
  originalCurrency: 'BRL',
  sourceDateRaw: '15/11/2026',
  dateSemantic: 'CIVIL',
  sourceInstant: null,
  importUndoneAt: null,
  reviewedBy: null,
  reviewedAt: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.preview.mockResolvedValue({
    ok: true,
    data: {
      count: 1,
      records: [
        {
          ...row,
          before: {
            economicType: 'UNCLASSIFIED',
            categoryId: null,
            operatorId: null,
            reviewState: 'UNREVIEWED',
          },
          after: {
            economicType: 'INCOME',
            categoryId: null,
            operatorId: null,
            reviewState: 'CONFIRMED',
          },
          purchase: null,
          obligationId: null,
          obligationVersion: null,
        },
      ],
    },
  });
  mocks.confirm.mockResolvedValue({
    ok: false,
    message: 'Outro integrante alterou este lançamento. Recarregue para revisar.',
  });
});
afterEach(cleanup);
test('US-05-01: histórico de classificação explica metadados e preserva vínculo sem confirmar pagamento', () => {
  render(
    <ReviewAudit
      catalog={catalog}
      shell="periodo=2026-11"
      changes={{
        before: {
          economicType: 'UNCLASSIFIED',
          categoryId: null,
          operatorId: null,
          reviewState: 'UNREVIEWED',
        },
        after: {
          economicType: 'INCOME',
          categoryId,
          operatorId: catalog.members[1].id,
          reviewState: 'CONFIRMED',
          purchase: null,
          obligationId: null,
        },
      }}
    />,
  );
  expect(screen.getByText('Categoria após: Consumo sintético')).toBeVisible();
  expect(screen.getByText('Responsável operacional após: Integrante B')).toBeVisible();
  expect(screen.getByText(/Classificar não confirma pagamento/)).toBeVisible();
});
test('US-05-01: original estrangeiro mantém descrição e moeda, sem inventar conversão; privacidade oculta valor', () => {
  const { rerender } = render(
    <ReviewOriginal
      row={{
        ...row,
        description: 'x',
        cents: null,
        originalCents: '1234',
        originalCurrency: 'USD',
      }}
    />,
  );
  expect(screen.getByRole('heading', { name: 'x' })).toBeVisible();
  expect(screen.getByText('USD 12,34')).toBeVisible();
  expect(screen.getByText('Não disponível')).toBeVisible();
  rerender(
    <HiddenValues.Provider value>
      <ReviewOriginal
        row={{ ...row, cents: null, originalCents: '1234', originalCurrency: 'USD' }}
      />
    </HiddenValues.Provider>,
  );
  expect(screen.queryByText('USD 12,34')).not.toBeInTheDocument();
});
test('US-05-01: somente selecionados entram na prévia; cancelamento e conflito preservam campos', async () => {
  render(
    <ReviewQueue
      rows={[
        { ...row, direction: 'IN' },
        { ...row, id: otherId, description: 'Outro movimento sintético' },
      ]}
      catalog={catalog}
      query="periodo=2026-11&origem=CSV"
    />,
  );
  fireEvent.click(
    within(screen.getByRole('table', { name: 'Lançamentos por data de caixa' })).getByLabelText(
      'Selecionar Mercado sintético',
    ),
  );
  expect(screen.getByText('1 selecionado nesta página.')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'INCOME' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Receita sintética revisada' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  await screen.findByRole('dialog');
  expect(mocks.preview.mock.calls[0][0].records).toEqual([
    { id, version: 1, purchase: null, obligationId: null, obligationVersion: null },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(mocks.confirm).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Motivo da classificação')).toHaveValue(
    'Receita sintética revisada',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('dialog')).toContainElement(screen.getByText(/Outro integrante alterou/));
  expect(screen.getByLabelText('Motivo da classificação')).toHaveValue(
    'Receita sintética revisada',
  );
  expect(mocks.refresh).not.toHaveBeenCalled();
});
test('US-05-01: divisão mista envia componentes e todas as políticas disponíveis sem confirmar pagamento', async () => {
  render(<ReviewEditor rows={[row]} catalog={catalog} />);
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'EXPENSE' },
  });
  fireEvent.change(screen.getByLabelText('Categoria da classificação'), {
    target: { value: categoryId },
  });
  fireEvent.change(screen.getByLabelText('Responsabilidade do componente 1'), {
    target: { value: 'PERSONAL_A' },
  });
  fireEvent.change(screen.getByLabelText('Valor do componente 1 em reais'), {
    target: { value: '70,00' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar componente' }));
  fireEvent.change(screen.getByLabelText('Descrição do componente 2'), {
    target: { value: 'Parte pessoal B' },
  });
  fireEvent.change(screen.getByLabelText('Responsabilidade do componente 2'), {
    target: { value: 'PERSONAL_B' },
  });
  fireEvent.change(screen.getByLabelText('Valor do componente 2 em reais'), {
    target: { value: '30,00' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Divisão sintética aprovada' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(1));
  expect(mocks.preview.mock.calls[0][0].records[0].purchase.components).toEqual([
    expect.objectContaining({ cents: '7000', policy: { mode: 'PERSONAL_A' } }),
    expect.objectContaining({ cents: '3000', policy: { mode: 'PERSONAL_B' } }),
  ]);
  expect(mocks.confirm).not.toHaveBeenCalled();
});
test('US-05-01: privacidade impede edição preservando texto ao revelar', () => {
  const { rerender } = render(
    <HiddenValues.Provider value={false}>
      <ReviewEditor rows={[row]} catalog={catalog} />
    </HiddenValues.Provider>,
  );
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Texto sintético preservado' },
  });
  rerender(
    <HiddenValues.Provider value>
      <ReviewEditor rows={[row]} catalog={catalog} />
    </HiddenValues.Provider>,
  );
  expect(screen.queryByRole('button', { name: 'Revisar classificação' })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Mostre os valores');
  rerender(
    <HiddenValues.Provider value={false}>
      <ReviewEditor rows={[row]} catalog={catalog} />
    </HiddenValues.Provider>,
  );
  expect(screen.getByLabelText('Motivo da classificação')).toHaveValue(
    'Texto sintético preservado',
  );
});
test('US-05-01: prévia permite conferir categoria e responsável operacional antes/depois', async () => {
  const response = await mocks.preview();
  mocks.preview.mockClear();
  response.data.records[0].after.categoryId = categoryId;
  response.data.records[0].after.operatorId = catalog.members[1].id;
  mocks.preview.mockResolvedValue(response);
  render(<ReviewEditor rows={[{ ...row, direction: 'IN' }]} catalog={catalog} />);
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'INCOME' },
  });
  fireEvent.change(screen.getByLabelText('Categoria da classificação'), {
    target: { value: categoryId },
  });
  fireEvent.change(screen.getByLabelText('Responsável operacional da classificação'), {
    target: { value: catalog.members[1].id },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Revisão sintética dos metadados' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('Categoria anterior: Sem categoria');
  expect(dialog).toHaveTextContent('Categoria após: Consumo sintético');
  expect(dialog).toHaveTextContent('Responsável operacional anterior: Não informado');
  expect(dialog).toHaveTextContent('Responsável operacional após: Integrante B');
});
test('US-05-01: campo monetário inválido recebe foco e erro junto do campo, sem abrir prévia', async () => {
  render(<ReviewEditor rows={[row]} catalog={catalog} />);
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'EXPENSE' },
  });
  fireEvent.change(screen.getByLabelText('Valor do componente 1 em reais'), {
    target: { value: 'inválido' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Revisão sintética inválida' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Valor do componente 1 em reais')).toHaveFocus(),
  );
  expect(screen.getByLabelText('Valor do componente 1 em reais')).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  expect(screen.getByLabelText('Valor do componente 1 em reais').parentElement).toHaveTextContent(
    'Informe um valor válido',
  );
  expect(mocks.preview).not.toHaveBeenCalled();
});
test('US-05-01: competência inválida recebe erro no campo e não consulta prévia', async () => {
  render(<ReviewEditor rows={[row]} catalog={catalog} />);
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'EXPENSE' },
  });
  fireEvent.change(screen.getByLabelText('Competência da despesa'), {
    target: { value: '99/2046' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Período sintético inválido' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  await waitFor(() => expect(screen.getByLabelText('Competência da despesa')).toHaveFocus());
  expect(screen.getByLabelText('Competência da despesa')).toHaveAttribute('aria-invalid', 'true');
  expect(mocks.preview).not.toHaveBeenCalled();
});
test('US-05-01: conflito permite recarregar a versão sem perder edição e revisar de novo', async () => {
  mocks.confirm.mockResolvedValue({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'Outro integrante alterou este lançamento.',
  });
  mocks.reload.mockResolvedValue({
    ok: true,
    data: { records: [{ ...row, direction: 'IN', version: 2 }] },
  });
  render(<ReviewEditor rows={[{ ...row, direction: 'IN' }]} catalog={catalog} />);
  fireEvent.change(screen.getByLabelText('Tipo econômico da classificação'), {
    target: { value: 'INCOME' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da classificação'), {
    target: { value: 'Rascunho que deve permanecer' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  fireEvent.click(await screen.findByRole('button', { name: 'Recarregar dados mantendo edição' }));
  await waitFor(() => expect(mocks.reload).toHaveBeenCalledWith([id]));
  expect(screen.getByLabelText('Motivo da classificação')).toHaveValue(
    'Rascunho que deve permanecer',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar classificação' }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(2));
  expect(mocks.preview.mock.calls[1][0].records[0].version).toBe(2);
});
