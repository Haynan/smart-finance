// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TransferEditor } from '@/app/app/lancamentos/transfer-editor';
import { HiddenValues } from '@/components/privacy';
import type { ManualCatalog } from '@/server/manual-catalog';
import { transferLegSchema, transferRecordSchema, type TransferLeg } from '@/domain/transfers';
import { incomingLeg, transferId, transferPreview as templatePreview } from '../fixtures/transfers';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  save: vi.fn(),
  search: vi.fn(),
  reload: vi.fn(),
  reversal: vi.fn(),
  reverse: vi.fn(),
  push: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/app/app/lancamentos/transfer-actions', () => ({
  previewTransfer: mocks.preview,
  saveTransfer: mocks.save,
  searchTransferCandidates: mocks.search,
  reloadTransfer: mocks.reload,
  previewTransferReversal: mocks.reversal,
  reverseTransfer: mocks.reverse,
}));

afterEach(cleanup);
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  id = '11111111-1111-4111-8111-111111111111';
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: a, name: 'Pessoa A' },
    { id: b, name: 'Pessoa B' },
  ],
};
const source: TransferLeg = {
  id,
  version: 1,
  description: 'Transferência Pessoa B sintética',
  date: '2026-11-30',
  cents: '10001',
  accountId: id,
  accountName: 'Conta sintética',
  accountType: 'BANK',
  ownership: 'JOINT',
  ownerId: null,
  direction: 'OUT',
  status: 'PENDING',
  source: 'CSV',
  economicType: 'OWN_TRANSFER',
  reviewState: 'CONFIRMED',
  needsReview: false,
  importUndoneAt: null,
  hasObligation: false,
  hasPayment: false,
  periodClosed: false,
  activeTransferId: null,
};
const props = { source, record: null, catalog, query: 'periodo=2026-11&pagina=2&origem=CSV' };
const incoming = transferLegSchema.parse({ ...incomingLeg, ownerId: b });
const preview = { ...templatePreview, outgoing: source, incoming };
const pendingRecord = transferRecordSchema.parse({
  ...preview,
  id: transferId,
  version: 1,
  state: 'PENDING_COUNTERPART',
  incoming: null,
  householdId: id,
  createdBy: a,
  createdAt: '2026-11-30T12:00:00Z',
  updatedAt: '2026-11-30T12:00:00Z',
  reversedAt: null,
  needsReview: false,
  outgoingBasis: {
    accountId: source.accountId,
    accountType: source.accountType,
    direction: source.direction,
    cents: source.cents,
    currency: 'BRL',
    date: source.date,
    economicType: source.economicType,
  },
  incomingBasis: null,
});

test('US-10-02 permite buscar a contraparte de reembolso confirmado em competência fechada', async () => {
  const closed = { ...source, periodClosed: true, activeTransferId: transferId };
  const record = transferRecordSchema.parse({
    ...pendingRecord,
    kind: 'COUPLE_SETTLEMENT',
    fromMemberId: a,
    toMemberId: b,
    outgoing: closed,
  });
  const element = <TransferEditor {...props} source={closed} record={record} />;
  const { rerender } = render(element);
  expect(screen.getByRole('button', { name: 'Buscar contraparte' })).toBeDisabled();
  rerender(
    <TransferEditor {...props} source={closed} record={record} canCompleteClosedReimbursement />,
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Buscar contraparte' })).toBeEnabled(),
  );
  expect(screen.getByRole('status')).toHaveTextContent('Vincule a entrada em competência aberta');
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.preview.mockResolvedValue({ ok: true, data: preview, version: 0 });
  mocks.save.mockResolvedValue({ ok: true, data: { id: transferId }, version: 1 });
  mocks.search.mockResolvedValue({
    ok: true,
    data: { source, rows: [incoming], count: 51, lastPage: 2 },
    version: 0,
  });
});
function purpose() {
  fireEvent.change(screen.getByRole('combobox', { name: 'Finalidade da operação' }), {
    target: { value: 'OWN_TRANSFER' },
  });
}
function reason() {
  fireEvent.change(screen.getByLabelText('Motivo do vínculo'), {
    target: { value: 'Vínculo explícito sintético' },
  });
}
async function select() {
  fireEvent.click(screen.getByRole('button', { name: 'Buscar contraparte' }));
  fireEvent.click(await screen.findByRole('radio', { name: `Vincular ${incoming.description}` }));
}

test('US-05-03: propósito inicia vazio mesmo com nome e classificação sugerindo transferência', async () => {
  render(<TransferEditor {...props} />);
  const purpose = screen.getByRole('combobox', { name: 'Finalidade da operação' });
  expect(purpose).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Escolha a finalidade');
  expect(purpose).toHaveFocus();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('US-05-03: acerto exige quem envia e recebe distintos sem presumir rateio', async () => {
  render(<TransferEditor {...props} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Finalidade da operação' }), {
    target: { value: 'COUPLE_SETTLEMENT' },
  });
  const sender = screen.getByRole('combobox', { name: 'Quem financia o acerto' }),
    receiver = screen.getByRole('combobox', { name: 'Quem recebe o acerto' });
  expect(sender).toHaveValue('');
  expect(receiver).toHaveValue('');
  fireEvent.click(screen.getByLabelText('Ainda não localizei a contraparte'));
  fireEvent.change(screen.getByLabelText('Motivo do vínculo'), {
    target: { value: 'Identificar acerto sintético' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Informe quem financia');
  fireEvent.change(sender, { target: { value: a } });
  fireEvent.change(receiver, { target: { value: a } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('integrantes distintos');
  expect(receiver).toHaveFocus();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('US-05-03: ocultação preserva motivo e finalidade sem permitir prévia financeira', () => {
  const { rerender } = render(
    <HiddenValues.Provider value={false}>
      <TransferEditor {...props} />
    </HiddenValues.Provider>,
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Finalidade da operação' }), {
    target: { value: 'OWN_TRANSFER' },
  });
  fireEvent.change(screen.getByLabelText('Motivo do vínculo'), {
    target: { value: 'Meu motivo preservado' },
  });
  rerender(
    <HiddenValues.Provider value>
      <TransferEditor {...props} />
    </HiddenValues.Provider>,
  );
  expect(screen.queryByRole('button', { name: 'Revisar vínculo' })).not.toBeInTheDocument();
  rerender(
    <HiddenValues.Provider value={false}>
      <TransferEditor {...props} />
    </HiddenValues.Provider>,
  );
  expect(screen.getByLabelText('Motivo do vínculo')).toHaveValue('Meu motivo preservado');
  expect(screen.getByRole('combobox', { name: 'Finalidade da operação' })).toHaveValue(
    'OWN_TRANSFER',
  );
});

test('US-05-03: origem sem BRL bloqueia novo vínculo com mensagem e preserva o rascunho', () => {
  render(<TransferEditor {...props} source={{ ...source, cents: null }} />);
  expect(screen.getByRole('status')).toHaveTextContent('valor positivo em BRL');
  expect(screen.getByRole('button', { name: 'Revisar vínculo' })).toBeDisabled();
  expect(mocks.preview).not.toHaveBeenCalled();
});

test('US-05-03: seleção é explícita e permanece entre páginas; prévia inclui somente duas pontas escolhidas', async () => {
  render(<TransferEditor {...props} />);
  purpose();
  reason();
  await select();
  expect(mocks.search).toHaveBeenCalledWith({
    sourceId: id,
    kind: 'OWN_TRANSFER',
    search: '',
    accountId: null,
    period: null,
    page: 1,
  });
  mocks.search.mockResolvedValueOnce({
    ok: true,
    data: { source, rows: [], count: 51, lastPage: 2 },
    version: 0,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Próxima página de contrapartes' }));
  await waitFor(() =>
    expect(mocks.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, period: null }),
    ),
  );
  expect(screen.getByLabelText('Motivo do vínculo')).toHaveValue('Vínculo explícito sintético');
  expect(screen.getByText('Contraparte selecionada')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Uma operação, duas pontas');
  expect(screen.getByRole('dialog')).toHaveTextContent(
    'Classificação após confirmar: Transferência entre contas próprias · revisão confirmada',
  );
  expect(screen.getByRole('dialog')).toHaveTextContent(
    'Classificação: Não classificado · Não revisado',
  );
  expect(mocks.preview).toHaveBeenCalledWith({
    id: null,
    kind: 'OWN_TRANSFER',
    outgoing: { id, version: 1 },
    incoming: { id: incoming.id, version: incoming.version },
    fromMemberId: null,
    toMemberId: null,
  });
  expect(mocks.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0][0]).toMatchObject({
    version: 0,
    payload: {
      id: null,
      outgoing: { id, version: 1 },
      incoming: { id: incoming.id, version: incoming.version },
    },
    reason: 'Vínculo explícito sintético',
  });
  expect(mocks.push).toHaveBeenCalledWith(`/app/lancamentos/${id}?${props.query}`);
});

test('US-05-03: completar ponta pendente reutiliza id e versão; conflito recarrega base sem apagar edição', async () => {
  render(<TransferEditor {...props} record={pendingRecord} />);
  reason();
  await select();
  mocks.preview.mockResolvedValue({
    ok: true,
    data: { ...preview, id: transferId, version: 1 },
    version: 1,
  });
  mocks.save.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'A operação mudou. Recarregue os dados.',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('A operação mudou');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  mocks.reload.mockResolvedValue({
    ok: true,
    data: {
      record: { ...pendingRecord, version: 2 },
      legs: [
        { ...source, version: 4 },
        { ...incoming, version: 5 },
      ],
    },
    version: 0,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar dados mantendo edição' }));
  await waitFor(() =>
    expect(mocks.reload).toHaveBeenCalledWith({
      id: transferId,
      transactionIds: [id, incoming.id],
    }),
  );
  expect(screen.getByLabelText('Motivo do vínculo')).toHaveValue('Vínculo explícito sintético');
  expect(await screen.findByText('Dados atuais após recarregar')).toBeVisible();
  expect(screen.getByText(/Versão anterior 1 · versão atual 4/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  await waitFor(() =>
    expect(mocks.preview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: transferId,
        outgoing: { id, version: 4 },
        incoming: { id: incoming.id, version: 5 },
      }),
    ),
  );
});

test('US-05-03: desfazer exige motivo e prévia; cancela sem escrever e mantém histórico', async () => {
  const record = transferRecordSchema.parse({
    ...pendingRecord,
    state: 'LINKED',
    incoming,
    incomingBasis: {
      accountId: incoming.accountId,
      accountType: incoming.accountType,
      direction: incoming.direction,
      cents: incoming.cents,
      currency: 'BRL',
      date: incoming.date,
      economicType: incoming.economicType,
    },
  });
  mocks.reversal.mockResolvedValue({
    ok: true,
    data: {
      ...preview,
      id: transferId,
      version: 1,
      state: 'REVERSED',
      warnings: ['CLASSIFICATION_PRESERVED'],
    },
    version: 1,
  });
  mocks.reverse.mockResolvedValue({ ok: true, data: { id: transferId }, version: 2 });
  render(<TransferEditor {...props} record={record} />);
  fireEvent.change(screen.getByLabelText('Motivo para desfazer o vínculo'), {
    target: { value: 'Correspondência escolhida incorretamente' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar desfazimento do vínculo' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Vínculo desfeito');
  expect(mocks.reversal).toHaveBeenCalledWith({ id: transferId, version: 1 });
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(mocks.reverse).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar desfazimento do vínculo' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(mocks.reverse).toHaveBeenCalledWith(
      expect.objectContaining({
        id: transferId,
        version: 1,
        reason: 'Correspondência escolhida incorretamente',
      }),
    ),
  );
});
