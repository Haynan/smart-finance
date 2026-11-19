// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { HiddenValues } from '@/components/privacy';
import { FinancialReportView } from '@/app/app/relatorios/financial-report-view';
import ReportsPage from '@/app/app/relatorios/page';

import ReportExportPage from '@/app/app/relatorios/exportar/page';
import ReconciliationPage from '@/app/app/conciliacao/page';

const { rpc, redirect } = vi.hoisted(() => ({ rpc: vi.fn(), redirect: vi.fn() }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  redirect,
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({ client: { rpc }, membership: { household_id: a } }),
}));

const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const housing = '33333333-3333-4333-8333-333333333333';
const period = '2047-03-01';
const shell = 'periodo=2047-03&perspectiva=b';
const data = {
  period,
  basis: 'LIVE' as const,
  report: {
    competence: {
      expensesCents: '357500',
      expectedCents: '352500',
      paidCents: '339500',
      unpaidCents: '18000',
      notLocatedCents: '18000',
      unknownCount: 0,
      avoidableCents: '5500',
      discountCents: '500',
      adjustmentCents: '12500',
      unexplainedCount: 1,
      unexplainedCents: '500',
    },
    cash: {
      inCents: '80000',
      outCents: '32500',
      netCents: '47500',
      inCount: 1,
      outCount: 2,
      internalInCents: '43000',
      internalOutCents: '43000',
    },
    income: {
      status: 'MISSING' as const,
      consideredCents: null,
      confirmedCents: null,
      sourcePeriod: null,
      committedBasisPoints: null,
    },
    projection: {
      knownBalanceCents: null,
      knownAccounts: 0,
      totalAccounts: 2,
      balanceDate: null,
      knownDueCents: '18000',
      estimatedDueCents: '0',
      financingDueCents: '10000',
      financingUnknownCount: 0,
      unknownDueCount: 1,
      netCents: null,
      committedBasisPoints: null,
      expectedIncomeCents: '0',
    },
    punctuality: { onTime: 1, eligible: 2 },
    settlement: {
      members: [a, b] as [string, string],
      endingCredit: ['43000', '-43000'] as [string, string],
      externalOpenCents: '160000',
    },
    pending: [],
    upcoming: { total: 0, rows: [] },
    ending: { total: 0, rows: [] },
  },
  categories: {
    page: 1,
    pageSize: 20 as const,
    total: 2,
    rows: [
      {
        id: housing,
        name: 'Moradia',
        expenseCents: '328000',
        knownCents: '328000',
        estimatedCents: '0',
        unknownCount: 0,
        limitCents: '330000',
      },
      {
        id: null,
        name: 'Sem categoria',
        expenseCents: '29500',
        knownCents: '29500',
        estimatedCents: '2000',
        unknownCount: 1,
        limitCents: null,
      },
    ],
  },
};

function view(opts: { hidden?: boolean; mode?: 'competencia' | 'caixa'; legacy?: boolean } = {}) {
  return (
    <HiddenValues value={opts.hidden ?? false}>
      <FinancialReportView
        data={
          opts.legacy
            ? {
                period,
                basis: 'LEGACY',
                report: null,
                categories: { ...data.categories, total: 0, rows: [] },
              }
            : data
        }
        mode={opts.mode ?? 'competencia'}
        names={['Pessoa A', 'Pessoa B']}
        shell={shell}
      />
    </HiddenValues>
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function checkAmount(region: ReturnType<typeof within>, label: string, value: RegExp) {
  expect(region.getByText(label, { exact: true }).nextElementSibling).toHaveTextContent(value);
}

test('mostra os cinco valores do E03 e preserva bruto, descontos e diferença sem explicação', () => {
  render(view());
  const comparison = within(screen.getByRole('region', { name: 'Contas previstas e pagas' }));
  checkAmount(comparison, 'Valor esperado', /3\.525,00/);
  checkAmount(comparison, 'Pago conciliado', /3\.395,00/);
  checkAmount(comparison, 'Pagamento não localizado', /180,00/);
  const adjustments = within(screen.getByRole('region', { name: 'Ajustes e diferenças' }));
  checkAmount(adjustments, 'Custo evitável bruto', /55,00/);
  checkAmount(adjustments, 'Descontos confirmados', /5,00/);
  checkAmount(adjustments, 'Reajustes', /125,00/);
  checkAmount(adjustments, 'Diferenças sem explicação', /5,00/);
  expect(screen.queryByText(/economia|130,00/i)).not.toBeInTheDocument();
  const income = within(screen.getByRole('region', { name: 'Renda e pontualidade' }));
  checkAmount(income, 'Renda comprometida', /Não calculável/);
  checkAmount(income, 'Obrigações quitadas no prazo', /1 de 2 obrigações elegíveis/);
});

test('separa movimentos por data de caixa e transferências internas do consumo e do planejamento', () => {
  render(view({ mode: 'caixa' }));
  expect(
    screen.queryByRole('region', { name: 'Contas previstas e pagas' }),
  ).not.toBeInTheDocument();
  const cash = within(screen.getByRole('region', { name: 'Fluxo de caixa' }));
  checkAmount(cash, 'Entradas efetivas', /800,00/);
  checkAmount(cash, 'Saídas efetivas', /325,00/);
  checkAmount(cash, 'Variação de caixa', /475,00/);
  checkAmount(cash, 'Entradas de transferências internas', /430,00/);
  const projection = within(screen.getByRole('region', { name: 'Projeção de caixa' }));
  checkAmount(projection, 'Saídas de financiamento', /100,00/);
  checkAmount(projection, 'Saldo simulado do mês', /Não calculável/);
  expect(screen.getByRole('link', { name: 'Caixa' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'Competência' })).toHaveAttribute(
    'href',
    expect.stringContaining('periodo=2047-03'),
  );
});

test('o gráfico tem escala em reais, tabela equivalente e links, e desaparece inteiro em modo oculto', () => {
  const { rerender } = render(view());
  const chart = within(screen.getByRole('figure', { name: 'Gráfico de gastos por categoria' }));
  expect(chart.getByText('Moradia')).toBeInTheDocument();
  expect(chart.getAllByText(/3\.280,00/).length).toBeGreaterThan(0);
  expect(chart.getByText(/03\/2047/)).toBeInTheDocument();
  const table = () => within(screen.getByRole('table', { name: 'Gastos por categoria' }));
  const click = table().getByRole('link', { name: 'Ver lançamentos de Moradia' });
  expect(click).toHaveAttribute('href', `/app/relatorios?${shell}&categoria=${housing}`);
  expect(table().getByText('Sem limite definido')).toBeInTheDocument();
  rerender(view({ hidden: true }));
  expect(
    screen.queryByRole('figure', { name: 'Gráfico de gastos por categoria' }),
  ).not.toBeInTheDocument();
  expect(table().queryByText(/3\.280,00|295,00/)).not.toBeInTheDocument();
  expect(table().getByRole('link', { name: 'Ver lançamentos de Sem categoria' })).toHaveAttribute(
    'href',
    expect.stringContaining('categoria=sem-categoria&ocultar=1'),
  );
});

test('para fechamento antigo informa ausência do snapshot em vez de exibir zeros', () => {
  render(view({ legacy: true }));
  expect(
    screen.getByText('Dados detalhados indisponíveis para este fechamento.'),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('region', { name: 'Contas previstas e pagas' }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('figure')).not.toBeInTheDocument();
});

test('consulta as origens paginadas da categoria certa e mantém período e privacidade nos links', async () => {
  const sourceId = '44444444-4444-4444-8444-444444444444';
  const adjustmentId = '55555555-5555-4555-8555-555555555555';
  const billId = '66666666-6666-4666-8666-666666666666';
  rpc.mockResolvedValue({
    error: null,
    data: {
      ok: true,
      version: 1,
      correlationId: a,
      data: {
        id: null,
        name: 'Sem categoria',
        period,
        basis: 'CLOSED',
        page: 2,
        pageSize: 20,
        total: 22,
        rows: [
          {
            id: sourceId,
            kind: 'OBLIGATION',
            description: 'Energia sintética',
            date: period,
            cents: '18000',
          },
          {
            id: adjustmentId,
            billId,
            kind: 'CARD_REFUND',
            description: 'Estorno sintético',
            date: period,
            cents: '-10000',
          },
        ],
      },
    },
  });
  render(
    <HiddenValues value>
      {await ReportsPage({
        searchParams: Promise.resolve({
          periodo: '2047-03',
          categoria: 'sem-categoria',
          pagina: '3',
          origensPagina: '2',
          ocultar: '1',
        }),
      })}
    </HiddenValues>,
  );
  expect(rpc).toHaveBeenCalledWith('list_financial_report_category', {
    p_period: period,
    p_category: 'UNCATEGORIZED',
    p_page: 2,
  });
  const ledger = within(screen.getByRole('region', { name: 'Lançamentos de Sem categoria' }));
  const table = within(ledger.getByRole('table', { name: 'Origens em Sem categoria' }));
  expect(table.getByRole('link', { name: 'Ver origem de Energia sintética' })).toHaveAttribute(
    'href',
    `/app/compromissos/${sourceId}?periodo=2047-03&ocultar=1`,
  );
  expect(table.getByRole('link', { name: 'Ver origem de Estorno sintético' })).toHaveAttribute(
    'href',
    `/app/contas/faturas/${billId}?periodo=2047-03&ocultar=1`,
  );
  expect(ledger.getByRole('link', { name: 'Voltar às categorias' })).toHaveAttribute(
    'href',
    '/app/relatorios?periodo=2047-03&ocultar=1&pagina=3',
  );
  expect(ledger.getByRole('link', { name: 'Página anterior' })).toHaveAttribute(
    'href',
    '/app/relatorios?periodo=2047-03&ocultar=1&pagina=3&categoria=sem-categoria',
  );
  expect(table.queryByText(/180,00/)).not.toBeInTheDocument();
});

test('encaminha o intervalo de vários meses ao CSV sem mostrar subtotal de um mês', async () => {
  rpc.mockResolvedValueOnce({ data: null, error: null });
  const search = {
    periodo: '2047-03',
    perspectiva: 'b',
    ocultar: '1',
    visao: 'caixa',
    inicio: '2047-02',
    fim: '2047-05',
  };
  const report = await ReportsPage({ searchParams: Promise.resolve(search) });
  render(<HiddenValues value>{report}</HiddenValues>);
  expect(screen.getByRole('status')).toHaveTextContent(
    'O relatório exibe uma competência por vez.',
  );
  expect(screen.getByText('02/2047 a 05/2047')).toBeVisible();
  expect(rpc).not.toHaveBeenCalled();
  const exportLink = screen.getByRole('link', { name: 'Exportar intervalo em CSV' });
  const exportUrl = new URL(exportLink.getAttribute('href')!, window.location.origin);
  expect(exportUrl.pathname).toBe('/app/relatorios/exportar');
  expect(Object.fromEntries(exportUrl.searchParams)).toEqual(search);
  expect(screen.getByRole('link', { name: 'Ver competência' })).toHaveAttribute(
    'href',
    '/app/relatorios?periodo=2047-03&perspectiva=b&ocultar=1&visao=caixa',
  );

  cleanup();
  const exportPage = await ReportExportPage({
    searchParams: Promise.resolve(Object.fromEntries(exportUrl.searchParams)),
  });
  render(<HiddenValues value>{exportPage}</HiddenValues>);
  expect(screen.getByLabelText('Período inicial')).toHaveValue('02/2047');
  expect(screen.getByLabelText('Período final')).toHaveValue('05/2047');
  expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBeDisabled();
  expect(screen.getByRole('link', { name: 'Voltar aos relatórios' })).toHaveAttribute(
    'href',
    '/app/relatorios?periodo=2047-03&perspectiva=b&ocultar=1&visao=caixa&inicio=2047-02&fim=2047-05',
  );
});

test.each([
  ['2047-13', '2047-05'],
  ['2047-05', '2047-04'],
  ['2047-03', undefined],
])(
  'mostra intervalo inválido sem consultar os dados do relatório (%s / %s)',
  async (inicio, fim) => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    render(
      await ReportsPage({
        searchParams: Promise.resolve({ periodo: '2047-03', visao: 'caixa', inicio, fim }),
      }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/intervalo/i);
    expect(rpc).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Ver competência' })).toBeVisible();
  },
);

test('um intervalo de um mês normaliza a URL e o filtro global à mesma competência', async () => {
  rpc.mockResolvedValueOnce({ data: null, error: null });
  redirect.mockImplementationOnce(() => {
    throw new Error('redirecionamento sintético');
  });
  await expect(
    ReportsPage({
      searchParams: Promise.resolve({
        periodo: '2047-03',
        visao: 'caixa',
        inicio: '2047-05',
        fim: '2047-05',
      }),
    }),
  ).rejects.toThrow('redirecionamento sintético');
  expect(redirect).toHaveBeenCalledExactlyOnceWith('/app/relatorios?periodo=2047-05&visao=caixa');
  expect(rpc).not.toHaveBeenCalled();
});
test.each([
  {
    page: ReportsPage,
    filters: { visao: 'caixa' },
    href: '/app/relatorios?periodo=2047-03&perspectiva=b&ocultar=1&visao=caixa',
    message: 'Não foi possível consultar o relatório desta competência.',
  },
  {
    page: ReportsPage,
    filters: { categoria: housing, pagina: '2', origensPagina: '3' },
    href:
      '/app/relatorios?periodo=2047-03&perspectiva=b&ocultar=1&pagina=2&categoria=' +
      housing +
      '&origensPagina=3',
    message: 'Não foi possível consultar os gastos desta categoria.',
  },
  {
    page: ReconciliationPage,
    filters: { pagina: '2' },
    href: '/app/conciliacao?periodo=2047-03&perspectiva=b&ocultar=1&pagina=2',
    message: 'Não foi possível consultar as obrigações para conferir.',
  },
])(
  'permite repetir a leitura no mesmo filtro após focar um erro contextual',
  async ({ page, filters, href, message }) => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'detalhe interno não exibido' } });
    const result = await page({
      searchParams: Promise.resolve({
        periodo: '2047-03',
        perspectiva: 'b',
        ocultar: '1',
        ...filters,
      }),
    });
    render(<HiddenValues value>{result}</HiddenValues>);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).toHaveFocus();
    expect(screen.queryByText('detalhe interno não exibido')).toBeNull();
    const retry = screen.getByRole('link', { name: 'Tentar novamente' });
    expect(retry).toHaveAttribute('href', href);
    expect(retry).not.toHaveAttribute('aria-disabled');
  },
);
