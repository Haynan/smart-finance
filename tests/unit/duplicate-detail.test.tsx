// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import TransactionDetail from '@/app/app/lancamentos/[transactionId]/page';
import { approvePurchase } from '@/domain/money/responsibility';
import { reviewTransaction } from '@/server/transaction-review';
import { reviewRow, reviewId, reviewOtherId } from '../fixtures/transaction-review';
const mocks = vi.hoisted(() => ({
  source: 'MANUAL',
  shadow: false,
  identityUnavailable: false,
  cents: '10000' as string | null,
  version: 1,
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({
    client: { from: query },
    membership: { household_id: reviewOtherId },
  }),
}));
vi.mock('@/server/manual-catalog', () => ({ readManualCatalog: async () => catalog }));
vi.mock('@/server/classification-rules', () => ({
  readRuleApplications: async () => [],
  readClassificationRule: async () => null,
}));
vi.mock('@/server/transfers', () => ({
  readCurrentTransfers: async () => [],
  readTransferLinks: async () => ({ rows: [], count: 0, lastPage: 1 }),
}));
vi.mock('@/server/transaction-duplicates', () => ({
  readTransactionIdentity: async () =>
    mocks.identityUnavailable
      ? null
      : {
          transaction: reviewTransaction(raw()).data,
          identity: {
            transactionId: reviewId,
            canonicalId: mocks.shadow ? reviewOtherId : reviewId,
            shadowMergeId: mocks.shadow ? reviewOtherId : null,
            shadowMergeVersion: mocks.shadow ? 1 : null,
          },
        },
  readIdentityOrigins: async () => ({ rows: [], count: 0, lastPage: 1 }),
  readDuplicateCandidates: async () => ({ rows: [], count: 0, lastPage: 1 }),
  readDuplicateMerges: async () => ({ rows: [], count: 0, lastPage: 1 }),
}));
vi.mock('@/app/app/acerto/payment-editor', () => ({
  PaymentEditor: ({ initial }: { initial: unknown }) => (
    <button data-initial={JSON.stringify(initial)}>Editar pagamento sintético</button>
  ),
}));
vi.mock('@/app/app/lancamentos/review-editor', () => ({
  ReviewEditor: () => (
    <>
      <button>Editar classificação sintética</button>
      <input aria-label="Rascunho de classificação sintético" defaultValue="" />
    </>
  ),
}));
vi.mock('@/app/app/configuracoes/regras/rule-summary', () => ({
  RuleApplicationNotice: () => null,
}));
vi.mock('@/app/app/configuracoes/regras/rule-controls', () => ({ RuleApplyForm: () => null }));
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const catalog = {
  accounts: [
    {
      id: reviewOtherId,
      name: 'Conta sintética',
      type: 'BANK',
      ownership: 'JOINT',
      ownerId: null,
      version: 1,
      balanceCents: null,
      balanceDate: null,
    },
  ],
  categories: [],
  members: [
    { id: a, name: 'Pessoa A' },
    { id: b, name: 'Pessoa B' },
  ],
};
const approval = approvePurchase(
  {
    description: 'Compra sintética',
    period: '2026-11-01',
    dueDate: '2026-11-15',
    total: '10000',
    components: [
      { description: 'Consumo', kind: 'BASE', cents: '10000', policy: { mode: 'HALF' } },
    ],
  },
  { status: 'unavailable', period: '2026-11-01', sourcePeriod: null, reason: 'MISSING' },
  [a, b],
);
function raw() {
  return {
    ...reviewRow,
    source: mocks.source,
    version: mocks.version,
    description: 'Movimento sintético',
    cents: mocks.cents,
    needs_review: false,
    economic_type: 'EXPENSE',
    review_state: 'CONFIRMED',
    has_obligation: true,
    obligation_id: reviewOtherId,
    obligation_version: 1,
  };
}
function query(table: string) {
  const single = () => ({ data: table === 'payments_read' ? null : raw(), error: null });
  const multiple = () => ({
    data: table.startsWith('transaction_obligation_links')
      ? [{ obligation_id: reviewOtherId, cents: '10000' }]
      : table.startsWith('obligations')
        ? [{ id: reviewOtherId, snapshot: approval }]
        : [],
    count: table.startsWith('transaction_obligation_links') ? 1 : 0,
    error: null,
  });
  const q = {
    select: () => q,
    eq: () => q,
    in: () => q,
    order: () => q,
    range: () => q,
    maybeSingle: async () => single(),
    then: (resolve: (value: ReturnType<typeof multiple>) => unknown) =>
      Promise.resolve(multiple()).then(resolve),
  };
  return q;
}
beforeEach(() => {
  mocks.source = 'MANUAL';
  mocks.shadow = false;
  mocks.identityUnavailable = false;
  mocks.cents = '10000';
  mocks.version = 1;
});
afterEach(cleanup);
test('detalhe conserva a instância do editor quando a versão de servidor muda', async () => {
  const props = {
    params: Promise.resolve({ transactionId: reviewId }),
    searchParams: Promise.resolve({ periodo: '2026-11' }),
  };
  const { rerender } = render(await TransactionDetail(props));
  fireEvent.change(screen.getByLabelText('Rascunho de classificação sintético'), {
    target: { value: 'Texto que não pode ser apagado' },
  });
  mocks.version = 2;
  rerender(await TransactionDetail(props));
  expect(screen.getByLabelText('Rascunho de classificação sintético')).toHaveValue(
    'Texto que não pode ser apagado',
  );
});
async function page() {
  render(
    await TransactionDetail({
      params: Promise.resolve({ transactionId: reviewId }),
      searchParams: Promise.resolve({ periodo: '2026-11' }),
    }),
  );
}
test('US-05-05: detalhe tem um único título principal para navegação por cabeçalhos', async () => {
  await page();
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('heading', { level: 1, name: 'Detalhe do movimento' })).toBeVisible();
});
test('US-05-05: retorno por ícone conserva nome acessível e ajuda fica sob demanda', async () => {
  await page();
  const back = screen.getByRole('link', { name: 'Voltar aos lançamentos' });
  expect(back).toHaveAttribute('aria-label', 'Voltar aos lançamentos');
  expect(back).toHaveAttribute('title', 'Voltar aos lançamentos');
  expect(back.querySelector('svg')).not.toBeNull();
  const guidance = screen.getByText(
    'Classificação e processamento bancário não confirmam pagamento.',
  );
  expect(guidance).not.toBeVisible();
  fireEvent.click(guidance.closest('details')!.querySelector('summary')!);
  expect(guidance).toBeVisible();
});
test('US-05-04: manual classificado sem pagador relatado oferece contribuições explícitas', async () => {
  await page();
  expect(screen.getByRole('button', { name: 'Editar pagamento sintético' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Editar pagamento sintético' })).toHaveAttribute(
    'data-initial',
    '["0","0"]',
  );
  for (const label of screen.getAllByText('Pagador relatado'))
    expect(label.nextElementSibling).toHaveTextContent('Não informado');
});
test.each([
  ['CSV', 'Arquivo CSV'],
  ['OFX', 'Arquivo OFX'],
  ['PLUGGY', 'Conexão bancária'],
])(
  'US-05-04: origem %s preserva dados sem oferecer pagamento manual impossível',
  async (source, sourceLabel) => {
    mocks.source = source;
    await page();
    expect(
      screen.queryByRole('button', { name: 'Editar pagamento sintético' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Detalhe do movimento' })).toBeVisible();
    const toggle = screen.getByText('Conferir dados originais do lançamento', {
      selector: 'summary',
    });
    const panel = toggle.closest('details')!;
    expect(toggle).toBeVisible();
    expect(panel).not.toHaveAttribute('open');
    expect(within(panel).getByText('Original preservado')).not.toBeVisible();
    fireEvent.click(toggle);
    expect(panel).toHaveAttribute('open');
    expect(within(panel).getByRole('heading', { name: 'Original preservado' })).toBeVisible();
    const origin = within(panel).getByText('Origem').nextElementSibling;
    const date = within(panel).getByText('Data recebida na origem').nextElementSibling;
    const amount = within(panel).getByText('Valor original').nextElementSibling;
    expect(origin).toBeVisible();
    expect(origin).toHaveTextContent(sourceLabel);
    expect(date).toBeVisible();
    expect(date).toHaveTextContent(reviewRow.source_date_raw);
    expect(amount).toBeVisible();
    expect(amount).toHaveTextContent('BRL -100,01');
    expect(
      screen.queryByRole('button', { name: 'Editar pagamento sintético', hidden: true }),
    ).not.toBeInTheDocument();
  },
);
test('US-05-04: origem shadow abre leitura física sem classificar, pagar, criar regra ou vincular', async () => {
  mocks.shadow = true;
  await page();
  expect(
    screen.getByRole('link', { name: 'Ver identidade ativa deste movimento' }),
  ).toHaveAttribute('href', `/app/lancamentos/${reviewOtherId}?periodo=2026-11`);
  expect(
    screen.queryByRole('button', { name: 'Editar classificação sintética' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Editar pagamento sintético' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('link', { name: 'Criar regra deste lançamento' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('link', { name: 'Identificar operação e contraparte' }),
  ).not.toBeInTheDocument();
});

test('US-05-04: falha na identidade mantém original legível e fecha controles financeiros', async () => {
  mocks.identityUnavailable = true;
  await page();
  expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível conferir a identidade');
  expect(screen.getAllByText('Original preservado').length).toBeGreaterThan(0);
  expect(
    screen.queryByRole('button', { name: 'Editar classificação sintética' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Editar pagamento sintético' }),
  ).not.toBeInTheDocument();
});

test('US-05-05: valor em BRL disponível mantém atalho e editor de classificação', async () => {
  await page();
  expect(screen.getByRole('link', { name: 'Revisar classificação' })).toHaveAttribute(
    'href',
    '#movement-review',
  );
  expect(screen.getByRole('complementary', { name: 'Revisão do movimento' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Editar classificação sintética' })).toBeVisible();
});

test('US-05-05: BRL indisponível mantém aviso e operação, sem atalho de classificação sem destino', async () => {
  mocks.source = 'PLUGGY';
  mocks.cents = null;
  await page();
  expect(screen.queryByRole('link', { name: 'Revisar classificação' })).not.toBeInTheDocument();
  expect(
    screen.queryByRole('complementary', { name: 'Revisão do movimento' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Editar classificação sintética' }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText(
      'Conversão em BRL pendente. Valor não disponível para classificação financeira.',
    ),
  ).toBeVisible();
  expect(screen.getByRole('link', { name: 'Conferir operação e contraparte' })).toBeVisible();
});
