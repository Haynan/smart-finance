// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ReviewQueue } from '@/app/app/lancamentos/review-queue';
import { ReviewFilterForm } from '@/app/app/lancamentos/review-filters';
import Home from '@/app/app/page';
import { PurchaseCollection } from '@/app/app/compromissos/purchase-collection';
import { RuleCollection } from '@/app/app/configuracoes/regras/rule-collection';
import { PaymentCollection } from '@/app/app/acerto/payment-collection';
import { AccountCollection, CategoryCollection } from '@/app/app/contas/account-collection';
import { DuplicateCollection } from '@/app/app/lancamentos/duplicados/duplicate-collection';
import { ConnectionCollection } from '@/app/app/configuracoes/conexoes/connection-collection';
import { HiddenValues } from '@/components/privacy';
import { rulePayload, ruleRow } from '../fixtures/classification-rule';
import { ruleRecordSchema } from '@/domain/classification-rules';
import type { RuleApplication } from '@/domain/classification-rules';
import { duplicateTransaction } from '../fixtures/transaction-duplicates';
import type { ManualCatalog } from '@/server/manual-catalog';
vi.mock('@/server/auth/access', () => ({
  privatePage: vi.fn(async () => ({ client: { rpc: vi.fn().mockResolvedValue({ data: null }) } })),
}));
vi.mock('@/app/app/lancamentos/review-editor', () => ({
  ReviewEditor: ({ rows }: { rows: { id: string }[] }) => (
    <form aria-label="Classificação selecionada">
      <label>
        Rascunho
        <input />
      </label>
      <p>{rows.map((row) => row.id).join(',')}</p>
    </form>
  ),
}));
vi.mock('@/app/app/configuracoes/regras/rule-controls', () => ({ RuleApplyForm: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/app/contas/catalog-forms', () => ({
  CategoryToggle: ({ category }: { category: { name: string } }) => (
    <button>Arquivar {category.name}</button>
  ),
}));
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Integrante A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Integrante B' },
  ],
};
afterEach(cleanup);
const ruleRecord = ruleRecordSchema.parse({
  ...rulePayload,
  id: ruleRow.id,
  householdId: ruleRow.household_id,
  active: true,
  version: 2,
  createdBy: ruleRow.created_by,
  createdAt: ruleRow.created_at,
  updatedAt: ruleRow.updated_at,
});

test('fila apresenta tabela equivalente aos cards, com descrição, valor e estados separados', () => {
  render(<ReviewQueue rows={[duplicateTransaction]} catalog={catalog} query="periodo=2026-11" />);
  const table = screen.getByRole('table', { name: 'Lançamentos por data de caixa' });
  expect(within(table).getByText('Compra sintética')).toBeInTheDocument();
  expect(within(table).getByText(/100,01/)).toBeInTheDocument();
  expect(within(table).getByText('Processado')).toBeInTheDocument();
  expect(within(table).getByText('Não revisado')).toBeInTheDocument();
  expect(within(table).getByRole('link', { name: /Ver movimento/ })).toHaveAttribute(
    'href',
    expect.stringContaining('periodo=2026-11'),
  );
  expect(within(table).getByRole('link', { name: /Ver movimento/ })).toHaveAttribute(
    'title',
    'Ver movimento: Compra sintética',
  );
  expect(
    within(table)
      .getByRole('link', { name: /Ver movimento/ })
      .textContent?.trim(),
  ).toBe('');
});
test('seleção respeita elegibilidade e recolher editor mantém rascunho e os mesmos IDs', () => {
  render(
    <ReviewQueue
      rows={[
        duplicateTransaction,
        {
          ...duplicateTransaction,
          id: '22222222-2222-4222-8222-222222222222',
          description: 'Sem conversão',
          cents: null,
        },
      ]}
      catalog={catalog}
      query="periodo=2026-11"
    />,
  );
  const table = screen.getByRole('table', { name: 'Lançamentos por data de caixa' });
  expect(within(table).getByLabelText('Selecionar Sem conversão')).toBeDisabled();
  fireEvent.click(within(table).getByLabelText('Selecionar Compra sintética'));
  const editor = screen.getByRole('form', { name: 'Classificação selecionada' });
  expect(editor).toHaveTextContent(duplicateTransaction.id);
  const field = within(editor).getByLabelText('Rascunho');
  fireEvent.change(field, { target: { value: 'Texto preservado' } });
  const disclosure = editor.closest('details');
  expect(disclosure).not.toBeNull();
  disclosure!.open = false;
  fireEvent(disclosure!, new Event('toggle'));
  disclosure!.open = true;
  fireEvent(disclosure!, new Event('toggle'));
  expect(field).toHaveValue('Texto preservado');
});
test('filtros secundários recolhidos mantêm URL, escolhas, privacidade e contagem ativa', () => {
  render(
    <ReviewFilterForm
      filters={{
        period: '2026-11-01',
        page: 3,
        search: 'Mercado',
        accountId: null,
        source: 'CSV',
        bankStatus: 'POSTED',
        reviewState: null,
        responsibility: null,
      }}
      catalog={catalog}
      perspective="b"
    />,
  );
  const form = screen.getByRole('form', { name: 'Filtrar lançamentos' });
  const origin = screen.getByLabelText('Origem');
  const details = origin.closest('details');
  expect(details).not.toBeNull();
  expect(details).not.toHaveAttribute('open');
  expect(screen.getByText('Mais filtros (2 ativos)')).toBeInTheDocument();
  const data = new FormData(form as HTMLFormElement);
  expect(data.get('origem')).toBe('CSV');
  expect(data.get('bancario')).toBe('POSTED');
  expect(data.get('perspectiva')).toBe('b');
  expect(data.get('pagina')).toBeNull();
});
test('home orienta para módulos existentes sem inventar indicadores financeiros', async () => {
  render(await Home({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Visão geral');
  expect(screen.getByRole('link', { name: 'Revisar lançamentos' })).toHaveAttribute(
    'href',
    '/app/lancamentos',
  );
  expect(screen.getByRole('link', { name: 'Consultar compromissos' })).toHaveAttribute(
    'href',
    '/app/compromissos',
  );
  expect(
    screen.queryByText(/saldo disponível|renda mensal|economia do mês/i),
  ).not.toBeInTheDocument();
});

test('atalhos da home preservam período, perspectiva e ocultação do shell', async () => {
  render(
    <HiddenValues.Provider value>
      {await Home({
        searchParams: Promise.resolve({ periodo: '2051-07', perspectiva: 'b', ocultar: '1' }),
      })}
    </HiddenValues.Provider>,
  );
  for (const [label, path] of [
    ['Revisar lançamentos', '/app/lancamentos'],
    ['Consultar compromissos', '/app/compromissos'],
    ['Consultar acerto', '/app/acerto'],
  ]) {
    const link = screen.getByRole('link', { name: label });
    const href = new URL(link.getAttribute('href')!, 'https://local.invalid');
    expect(href.pathname).toBe(path);
    expect(href.searchParams.get('periodo')).toBe('2051-07');
    expect(href.searchParams.get('perspectiva')).toBe('b');
    expect(href.searchParams.get('ocultar')).toBe('1');
  }
});

test('compras e pagamentos têm tabela/cards equivalentes, valor desconhecido e links preservados', () => {
  const { unmount } = render(
    <PurchaseCollection
      rows={[
        {
          id: duplicateTransaction.id,
          description: 'Compra sem total',
          due_date: '2026-11-10',
          total: null,
        },
      ]}
      query="periodo=2026-11&pagina=2"
      pagination={undefined}
    />,
  );
  for (const surface of [
    screen.getByRole('table', { name: 'Compras por competência' }),
    screen.getByRole('list', { name: 'Compras por competência' }),
  ]) {
    expect(within(surface).getByText('Não disponível')).toBeInTheDocument();
    expect(within(surface).getByRole('link', { name: /Ver compra/ })).toHaveAttribute(
      'href',
      expect.stringContaining('periodo=2026-11&pagina=2'),
    );
    expect(within(surface).getByRole('link', { name: /Ver compra/ })).toHaveAttribute(
      'title',
      'Ver compra: Compra sem total',
    );
    expect(
      within(surface)
        .getByRole('link', { name: /Ver compra/ })
        .textContent?.trim(),
    ).toBe('');
  }
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  unmount();
  render(
    <PaymentCollection
      rows={[
        {
          id: duplicateTransaction.id,
          amount: '10001',
          paid_on: '2026-11-10',
          status: 'PROVISIONAL',
        },
      ]}
      shell="perspectiva=b"
      pagination={undefined}
    />,
  );
  for (const surface of [
    screen.getByRole('table', { name: 'Pagamentos registrados' }),
    screen.getByRole('list', { name: 'Pagamentos registrados' }),
  ])
    expect(within(surface).getByText(/100,01/)).toBeInTheDocument();
  expect(screen.queryByText('Pagamento confirmado')).not.toBeInTheDocument();
});
test('consultas de regras, conexões e duplicados preservam contexto em ambas apresentações', () => {
  const { unmount } = render(
    <RuleCollection rows={[ruleRecord]} shell="ocultar=1" pagination={undefined} />,
  );
  expect(screen.getByRole('table', { name: 'Regras locais de classificação' })).toHaveTextContent(
    ruleRecord.name,
  );
  expect(screen.getByRole('list', { name: 'Regras locais de classificação' })).toHaveTextContent(
    'Prioridade',
  );
  unmount();
  const evidence = {
    description: 'Origem conservada',
    date: '2026-11-10',
    source: 'MANUAL' as const,
    cents: '10001',
  };
  const duplicate = render(
    <DuplicateCollection
      rows={[
        {
          id: duplicateTransaction.id,
          effectiveState: 'DISTINCT',
          first: evidence,
          second: { ...evidence, source: 'CSV' },
        },
      ]}
      query="origem=CSV"
      pagination={undefined}
    />,
  );
  expect(screen.getByRole('table', { name: 'Possíveis duplicados' })).toHaveTextContent(
    'Registros distintos',
  );
  expect(screen.getByRole('list', { name: 'Possíveis duplicados' })).toHaveTextContent(
    'Arquivo CSV',
  );
  duplicate.unmount();
  render(
    <ConnectionCollection
      rows={[
        {
          id: duplicateTransaction.id,
          name: 'Integração sintética',
          owner: 'Integrante A',
          mode: 'Demonstração local',
          status: 'PAUSED',
          lastSuccess: null,
          statusDetails: <span>Integração requer conferência</span>,
        },
      ]}
    />,
  );
  expect(screen.getByRole('table', { name: 'Conexões cadastradas' })).toHaveTextContent('Pausada');
  expect(screen.getByRole('list', { name: 'Conexões cadastradas' })).toHaveTextContent(
    'Nenhuma importação concluída',
  );
});
test('catálogos não inferem saldo ou rateio e mutação de categoria tem apenas uma instância', () => {
  const { unmount } = render(
    <AccountCollection
      catalog={{
        ...catalog,
        accounts: [
          {
            id: duplicateTransaction.id,
            name: 'Conta conjunta',
            type: 'BANK',
            ownership: 'JOINT',
            ownerId: null,
            balanceCents: null,
            balanceDate: null,
            version: 1,
          },
        ],
      }}
    />,
  );
  expect(screen.getByRole('table', { name: 'Contas cadastradas' })).toHaveTextContent('Conjunta');
  expect(screen.getAllByText('Não disponível')).toHaveLength(2);
  unmount();
  render(
    <CategoryCollection
      rows={[
        {
          id: duplicateTransaction.id,
          name: 'Categoria sintética',
          kind: 'CONSUMPTION',
          archived: false,
          version: 1,
        },
      ]}
    />,
  );
  expect(screen.getAllByText('Arquivar Categoria sintética')).toHaveLength(1);
});
test('privacidade cobre valor completo em tabela e card da coleção', () => {
  render(
    <HiddenValues.Provider value>
      <PaymentCollection
        rows={[
          {
            id: duplicateTransaction.id,
            amount: '10001',
            paid_on: '2026-11-10',
            status: 'PROVISIONAL',
          },
        ]}
        shell="ocultar=1"
        pagination={undefined}
      />
    </HiddenValues.Provider>,
  );
  expect(screen.queryByText(/100,01/)).not.toBeInTheDocument();
});

test('pendência de regra permanece visível sem depender de abrir origem ou histórico', () => {
  const application: RuleApplication = {
    id: duplicateTransaction.id,
    householdId: duplicateTransaction.accountId,
    transactionId: duplicateTransaction.id,
    ruleId: null,
    ruleVersion: null,
    state: 'SUGGESTED',
    reasonCode: 'TIE',
    ruleSnapshot: null,
    candidates: [],
    generatedObligationId: null,
    version: 1,
    createdAt: '2026-11-10T12:00:00Z',
    undoneAt: null,
  };
  render(
    <ReviewQueue
      rows={[duplicateTransaction]}
      applications={[application]}
      catalog={catalog}
      query="periodo=2026-11"
    />,
  );
  const warning = within(
    screen.getByRole('table', { name: 'Lançamentos por data de caixa' }),
  ).getByText('Empate entre regras; revisão manual');
  expect(warning.closest('details')).toBeNull();
});
