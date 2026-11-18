// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CardBillEditor } from '@/app/app/contas/faturas/bill-editor';
import CardBillDetail from '@/app/app/contas/faturas/[billId]/page';
import { HiddenValues } from '@/components/privacy';
import {
  cardBillSchema,
  cardBillSourceSchema,
  cardBillCandidateSchema,
  cardBillItemSchema,
  cardBillPreviewSchema,
  type CardBillPayload,
} from '@/domain/card-bills';
import {
  billRecord,
  itemRecord,
  candidate,
  source,
  bill,
  account,
  family,
  preview as fixturePreview,
} from '../fixtures/card-bills';
import type { ManualCatalog } from '@/server/manual-catalog';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  save: vi.fn(),
  refresh: vi.fn(),
  read: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, replace: vi.fn() }),
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: vi.fn(),
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({ client: {}, membership: { household_id: family } }),
}));
vi.mock('@/server/manual-catalog', () => ({ readManualCatalog: async () => catalog }));
vi.mock('@/server/card-bills', () => ({
  readCardBill: mocks.read,
  readCardBillItems: async () => props.items,
  readCardBillCandidates: async () => props.candidates,
  readCardBillSource: async () => null,
}));
vi.mock('@/server/card-bill-payments', () => ({ readCardBillPaymentInputs: async () => null }));
vi.mock('@/server/card-bill-adjustments', () => ({ readCardBillAdjustments: async () => null }));
vi.mock('@/app/app/contas/faturas/actions', () => ({
  previewCardBill: mocks.preview,
  saveCardBill: mocks.save,
}));
const catalog: ManualCatalog = {
  accounts: [
    {
      id: account,
      name: 'Cartão sintético',
      type: 'CREDIT_CARD',
      ownership: 'INDIVIDUAL',
      ownerId: family,
      version: 1,
      balanceCents: null,
      balanceDate: null,
    },
  ],
  categories: [],
  members: [
    { id: family, name: 'Pessoa A' },
    { id: bill, name: 'Pessoa B' },
  ],
};
const props = {
  bill: cardBillSchema.parse(billRecord),
  source: null,
  account: catalog.accounts[0],
  catalog,
  items: { rows: [cardBillItemSchema.parse(itemRecord)], count: 1, lastPage: 1 },
  candidates: { rows: [cardBillCandidateSchema.parse(candidate)], count: 1, lastPage: 1 },
  itemPage: 1,
  candidatePage: 1,
  query: 'periodo=2058-03',
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockResolvedValue(props.bill);
  mocks.preview.mockImplementation(async (p: CardBillPayload) => ({
    ok: true,
    version: 1,
    correlationId: bill,
    data: cardBillPreviewSchema.parse({
      ...fixturePreview,
      id: p.id,
      accountId: p.accountId,
      importedBillId: p.importedBillId,
      closingDate: p.closingDate,
      dueDate: p.dueDate,
      totalCents: p.totalCents,
      accountVersion: 1,
      sourceSnapshot: null,
      additions: [],
      removals: [],
      summaryBefore: fixturePreview.summaryAfter,
      summaryAfter: {
        ...fixturePreview.summaryAfter,
        totalCents: p.totalCents,
        unexplainedCents: p.totalCents === null ? null : (BigInt(p.totalCents) - 8000n).toString(),
        coverageState:
          p.totalCents === null ? 'UNKNOWN' : p.totalCents === '8000' ? 'COMPLETE' : 'INCOMPLETE',
      },
    }),
  }));
  mocks.save.mockResolvedValue({ ok: true, data: { id: bill }, version: 5, correlationId: bill });
});
afterEach(cleanup);
function reason() {
  fireEvent.change(screen.getByLabelText('Motivo da conferência'), {
    target: { value: 'Conferência sintética preservada' },
  });
}
async function open() {
  fireEvent.click(screen.getByRole('button', { name: 'Revisar fatura' }));
  return await screen.findByRole('dialog');
}

test('fonte incompleta começa com metadados vazios e sem seleção automática', () => {
  render(
    <CardBillEditor
      {...props}
      bill={null}
      source={cardBillSourceSchema.parse(source)}
      items={{ rows: [], count: 0, lastPage: 1 }}
    />,
  );
  expect(screen.getByLabelText('Total declarado')).toHaveValue('');
  expect(screen.getByLabelText('Total declarado')).toHaveAttribute('placeholder', 'Não informado');
  expect(screen.getByLabelText('Vencimento')).toHaveValue('');
  expect(screen.getByLabelText('Fechamento')).toHaveValue('');
  expect(screen.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
  expect(screen.getAllByText('Referência compatível').length).toBeGreaterThan(0);
  expect(screen.getByText(/Agrupar não confirma pagamento/)).toBeVisible();
});
test('pai RSC preserva rascunho e CAS da base, nunca versão do envelope', async () => {
  const pageProps = {
    params: Promise.resolve({ billId: bill }),
    searchParams: Promise.resolve({ periodo: '2058-03' }),
  };
  const { rerender } = render(await CardBillDetail(pageProps));
  reason();
  fireEvent.change(screen.getByLabelText('Total declarado'), { target: { value: '120,00' } });
  mocks.read.mockResolvedValue({
    ...props.bill,
    version: 7,
    totalCents: '15000',
    unexplainedCents: '7000',
  });
  rerender(
    await CardBillDetail({ ...pageProps, searchParams: Promise.resolve({ periodo: '2058-04' }) }),
  );
  expect(screen.getByLabelText('Total declarado')).toHaveValue('120,00');
  expect(screen.getByLabelText('Motivo da conferência')).toHaveValue(
    'Conferência sintética preservada',
  );
  const dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        version: 4,
        payload: expect.objectContaining({ id: bill, totalCents: '12000' }),
      }),
    ),
  );
});
test('falha incerta conserva request/chave; recibo e privacidade sobrevivem ao rerender', async () => {
  mocks.save.mockRejectedValueOnce(new Error('resposta perdida'));
  const { rerender } = render(
    <HiddenValues value={false}>
      <CardBillEditor {...props} />
    </HiddenValues>,
  );
  reason();
  let dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await screen.findByText(/Resultado não confirmado/);
  const first = mocks.save.mock.calls[0][0];
  rerender(
    <HiddenValues value={true}>
      <CardBillEditor {...props} bill={{ ...props.bill, version: 7 }} />
    </HiddenValues>,
  );
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  rerender(
    <HiddenValues value={false}>
      <CardBillEditor {...props} bill={{ ...props.bill, version: 7 }} />
    </HiddenValues>,
  );
  dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save.mock.calls[1][0]).toEqual(first);
  await screen.findByText('Fatura registrada.');
  rerender(
    <HiddenValues value={false}>
      <CardBillEditor {...props} bill={{ ...props.bill, version: 8 }} />
    </HiddenValues>,
  );
  expect(screen.getByText('Fatura registrada.')).toBeVisible();
  expect(screen.getByText(/Há dados mais recentes que este recibo/)).toBeVisible();
  expect(screen.getAllByText('Soma conhecida dos itens')).toHaveLength(1);
  expect(screen.queryByRole('form', { name: 'Conferir fatura' })).not.toBeInTheDocument();
});
test('seleção não reaparece ao voltar de página e metadados digitados sobrevivem', () => {
  const { rerender } = render(<CardBillEditor {...props} />);
  reason();
  const table = screen.getByRole('table', { name: 'Compras disponíveis' });
  fireEvent.click(within(table).getByRole('checkbox'));
  expect(within(table).getByRole('checkbox')).toBeChecked();
  rerender(
    <CardBillEditor
      {...props}
      candidatePage={2}
      candidates={{ rows: [], count: 1, lastPage: 1 }}
    />,
  );
  rerender(<CardBillEditor {...props} />);
  expect(
    within(screen.getByRole('table', { name: 'Compras disponíveis' })).getByRole('checkbox'),
  ).not.toBeChecked();
  expect(screen.getByLabelText('Motivo da conferência')).toHaveValue(
    'Conferência sintética preservada',
  );
});
test('itens mostram responsabilidade e permitem revisar a compra também no cartão mobile', () => {
  const item = {
    ...props.items.rows[0],
    responsibility: 'PERSONAL_A' as const,
    canonicalId: candidate.transactionId,
  };
  render(<CardBillEditor {...props} items={{ rows: [item], count: 1, lastPage: 1 }} />);
  const mobile = screen.getByRole('list', { name: 'Itens da fatura' });
  expect(within(mobile).getByText('Pessoal do integrante A')).toBeInTheDocument();
  expect(within(mobile).getByRole('link', { name: 'Revisar compra' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${candidate.transactionId}?periodo=2058-03`,
  );
});
test('conflito exige revisão explícita sem apagar rascunho e gera nova chave', async () => {
  mocks.save.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'Versão alterada',
    correlationId: bill,
  });
  const { rerender } = render(<CardBillEditor {...props} />);
  reason();
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar ajuste manual' }));
  fireEvent.change(screen.getByLabelText('Descrição do ajuste 1'), {
    target: { value: 'Crédito do rascunho' },
  });
  fireEvent.change(screen.getByLabelText('Valor do ajuste 1'), { target: { value: '-2,00' } });
  let dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await screen.findByText('Versão alterada');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
  const previous = mocks.save.mock.calls[0][0];
  rerender(<CardBillEditor {...props} bill={{ ...props.bill, version: 7 }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar com dados atuais' }));
  expect(screen.getByLabelText('Motivo da conferência')).toHaveValue(
    'Conferência sintética preservada',
  );
  dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save.mock.calls[1][0].version).toBe(7);
  expect(mocks.save.mock.calls[1][0].key).not.toBe(previous.key);
  expect(mocks.save.mock.calls[1][0].payload.addItems).toEqual(previous.payload.addItems);
});

test('editar após recibo não reaplica ajustes manuais já confirmados', async () => {
  const { rerender } = render(<CardBillEditor {...props} />);
  reason();
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar ajuste manual' }));
  fireEvent.change(screen.getByLabelText('Descrição do ajuste 1'), {
    target: { value: 'Crédito já confirmado' },
  });
  fireEvent.change(screen.getByLabelText('Valor do ajuste 1'), { target: { value: '-2,00' } });
  const dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await screen.findByText('Fatura registrada.');
  rerender(<CardBillEditor {...props} bill={{ ...props.bill, version: 5 }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Editar novamente' }));
  fireEvent.change(screen.getByLabelText('Total declarado'), { target: { value: '120,00' } });
  await open();
  expect(mocks.preview.mock.calls.at(-1)?.[0]).toMatchObject({ totalCents: '12000', addItems: [] });
});

test('fonte já conferida abre acesso à fatura sem oferecer nova criação', () => {
  render(
    <CardBillEditor
      {...props}
      bill={null}
      source={cardBillSourceSchema.parse({ ...source, existingBillId: bill })}
    />,
  );
  expect(screen.getByRole('link', { name: 'Ver fatura registrada' })).toHaveAttribute(
    'href',
    expect.stringContaining(`/faturas/${bill}`),
  );
  expect(screen.queryByRole('button', { name: 'Revisar fatura' })).not.toBeInTheDocument();
});

test('item FX mostra o original explícito na tabela desktop e no cartão mobile', () => {
  const item = {
    ...props.items.rows[0],
    cents: null,
    originalCents: '1200',
    originalCurrency: 'USD',
  };
  render(<CardBillEditor {...props} items={{ rows: [item], count: 1, lastPage: 1 }} />);
  for (const role of ['table', 'list'] as const)
    expect(
      within(screen.getByRole(role, { name: 'Itens da fatura' })).getByText(/USD\s12,00/),
    ).toBeInTheDocument();
});

test('prévia compara fechamento e vencimento anteriores com os metadados propostos', async () => {
  render(
    <CardBillEditor
      {...props}
      bill={{ ...props.bill, closingDate: '2058-04-01', dueDate: '2058-04-10' }}
    />,
  );
  reason();
  fireEvent.change(screen.getByLabelText('Fechamento'), { target: { value: '02/04/2058' } });
  fireEvent.change(screen.getByLabelText('Vencimento'), { target: { value: '20/04/2058' } });
  const dialog = await open();
  const before = within(dialog).getByRole('heading', { name: 'Antes' }).parentElement!;
  const after = within(dialog).getByRole('heading', {
    name: 'Após a confirmação',
  }).parentElement!;
  expect(before).toHaveTextContent('01/04/2058');
  expect(before).toHaveTextContent('10/04/2058');
  expect(after).toHaveTextContent('02/04/2058');
  expect(after).toHaveTextContent('20/04/2058');
});

test('prévia identifica qual ajuste será removido e mantém o rótulo capturado após RSC', async () => {
  const first = { ...props.items.rows[0], description: 'Taxa de saque' };
  const second = { ...first, id: account, description: 'Taxa de avaliação' };
  mocks.preview.mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: bill,
    data: cardBillPreviewSchema.parse({
      ...fixturePreview,
      id: bill,
      additions: [],
      removals: [
        {
          id: first.id,
          kind: first.kind,
          transactionId: null,
          cents: first.cents,
          approvedBasis: first.approvedBasis,
          currentBasis: first.currentBasis,
          needsReview: false,
        },
      ],
    }),
  });
  const { rerender } = render(
    <CardBillEditor {...props} items={{ rows: [first, second], count: 2, lastPage: 1 }} />,
  );
  reason();
  fireEvent.click(
    within(screen.getByRole('table', { name: 'Itens da fatura' })).getByRole('checkbox', {
      name: 'Selecionar desvincular Taxa de saque',
    }),
  );
  await open();
  rerender(<CardBillEditor {...props} itemPage={2} items={{ rows: [], count: 2, lastPage: 2 }} />);
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByText(/Taxa de saque/)).toBeVisible();
  expect(within(dialog).queryByText(/Taxa de avaliação/)).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalled());
  expect(Object.keys(mocks.save.mock.calls[0][0]).sort()).toEqual([
    'key',
    'payload',
    'preview',
    'reason',
    'version',
  ]);
});
