// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Settlement from '@/app/app/acerto/page';
import { SettlementLineDetails } from '@/app/app/acerto/monthly-settlement-lines';
import { MonthlySettlementSummary } from '@/app/app/acerto/monthly-settlement-summary';
import { settlementPaymentNavigation } from '@/app/app/acerto/settlement-query';
import { HiddenValues } from '@/components/privacy';
import { formatBRL } from '@/domain/money/format';

const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const payment = '33333333-3333-4333-8333-333333333333';
const obligation = '44444444-4444-4444-8444-444444444444';
const household = '55555555-5555-4555-8555-555555555555';
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), gte: vi.fn(), lte: vi.fn() }));

vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({
    client: mocks,
    membership: { household_id: household, member_id: a },
  }),
}));
vi.mock('@/app/app/acerto/opening-proposal', () => ({
  OpeningProposal: () => <button>Propor saldo inicial</button>,
}));
vi.mock('@/app/app/acerto/opening-decision', () => ({ OpeningDecision: () => null }));

const summary = {
  period: '2044-03-01',
  members: [a, b],
  previousCredit: ['2000', '-2000'],
  confirmed: {
    paid: ['130000', '30000'],
    contributions: ['130000', '30000'],
    responsibility: ['87000', '73000'],
    advance: ['43000', '-43000'],
    opening: ['0', '0'],
    reimbursed: ['0', '0'],
    periodCredit: ['43000', '-43000'],
    endingCredit: ['45000', '-45000'],
  },
  forecast: {
    approvedDue: ['28000', '12000'],
    projectedDue: ['0', '0'],
    externalOpenCents: '160000',
    unknownCount: 0,
  },
  provisional: { credits: ['8000', '-8000'], count: 1 },
  pending: {
    unclassified: 0,
    funding: 1,
    differences: 1,
    reported: 1,
    cardCents: '0',
    bankCents: '5000',
    reimbursements: 0,
    reimbursementCents: '0',
  },
};

const confirmed = {
  id: obligation,
  kind: 'PAYMENT_APPLY',
  description: 'Pagamento confirmado sintético',
  postingDate: '2044-03-09',
  paidOn: '2044-03-08',
  referenceId: payment,
  version: 1,
  reversesId: null,
  credits: ['30000', '-30000'],
  paid: ['100000', '0'],
  contributions: ['100000', '0'],
  responsibility: ['70000', '30000'],
};

const forecast = {
  id: obligation,
  commitmentId: household,
  kind: 'CARD_PURCHASE',
  description: 'Compra sintética em fatura aberta',
  period: '2044-03-01',
  dueDate: '2044-03-10',
  status: 'APPROVED',
  dueCents: '40000',
  shares: ['28000', '12000'],
};

test('US-10-02 mostra reembolsos pendentes e o excedente com atalho para revisão', () => {
  render(
    <MonthlySettlementSummary
      data={{
        ...summary,
        members: [a, b],
        previousCredit: ['2000', '-2000'],
        confirmed: {
          paid: ['130000', '30000'],
          contributions: ['130000', '30000'],
          responsibility: ['87000', '73000'],
          advance: ['43000', '-43000'],
          opening: ['0', '0'],
          reimbursed: ['-45000', '45000'],
          periodCredit: ['-2000', '2000'],
          endingCredit: ['0', '0'],
        },
        forecast: {
          ...summary.forecast,
          approvedDue: ['28000', '12000'],
          projectedDue: ['0', '0'],
        },
        provisional: { credits: ['8000', '-8000'], count: 1 },
        pending: { ...summary.pending, reimbursements: 1, reimbursementCents: '3500' },
      }}
      names={['Ana sintética', 'Beto sintético']}
      shell="periodo=2044-03"
    />,
  );
  const panel = within(screen.getByRole('region', { name: 'Pendências de acerto' }));
  expect(panel.getByRole('link', { name: /Reembolsos aguardando revisão/ })).toHaveAttribute(
    'href',
    '/app/acerto/reembolsos?periodo=2044-03',
  );
  expect(panel.getByText('Excedente de reembolso pendente').nextElementSibling?.textContent).toBe(
    formatBRL('3500'),
  );
});

test('US-10-02 distingue a reversão de reembolso de uma despesa na linha histórica', () => {
  render(
    <SettlementLineDetails
      line={{
        ...confirmed,
        kind: 'REIMBURSEMENT_REVERSE',
        version: 2,
        reversesId: payment,
        paid: ['0', '0'],
        contributions: ['0', '0'],
        responsibility: ['0', '0'],
        credits: ['43000', '-43000'],
      }}
      names={['Ana sintética', 'Beto sintético']}
    />,
  );
  expect(screen.getByText(/Reembolso revertido.*Data contábil/)).toBeVisible();
  expect(screen.getByText(/^R\$ 430,00$/)).toBeVisible();
  expect(screen.queryByText('Pago na base financiada')).toBeNull();
});

function ok(data: unknown) {
  return { data: { ok: true, data, version: 1, correlationId: household }, error: null };
}

function query(data: unknown, count?: number) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    order: () => chain,
    range: () => chain,
    gte: (...args: unknown[]) => {
      mocks.gte(...args);
      return chain;
    },
    lte: (...args: unknown[]) => {
      mocks.lte(...args);
      return chain;
    },
    lt: (...args: unknown[]) => {
      mocks.lte(...args);
      return chain;
    },
    then: (resolve: (value: unknown) => unknown) => resolve({ data, count, error: null }),
    maybeSingle: () => Promise.resolve({ data, error: null }),
  };
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.from.mockImplementation((name) => {
    if (name === 'household_members')
      return query([
        { id: a, profiles: { display_name: 'Pessoa A' } },
        { id: b, profiles: { display_name: 'Pessoa B' } },
      ]);
    if (name === 'payments_read') return query([], 0);
    if (name === 'opening_balances_read') return query(null);
    if (name === 'period_closures') return query(null);
    return query([
      { member_id: a, confirmed: '45000', provisional: '8000' },
      { member_id: b, confirmed: '-45000', provisional: '-8000' },
    ]);
  });
  mocks.rpc.mockImplementation((name, args) => {
    if (name === 'read_monthly_settlement') return Promise.resolve(ok(summary));
    const preview = args.p_block === 'FORECAST';
    return Promise.resolve(
      ok({
        page: args.p_page,
        pageSize: 20,
        total: preview ? 1 : 41,
        rows: preview ? [forecast] : [confirmed],
      }),
    );
  });
});
afterEach(cleanup);

async function show(params: Record<string, string> = {}, hidden = false) {
  render(
    <HiddenValues value={hidden}>
      {await Settlement({ searchParams: Promise.resolve({ periodo: '2044-03', ...params }) })}
    </HiddenValues>,
  );
}

test('US-10-03 reconhece a competência fechada e abre sua trilha sem perder a privacidade', async () => {
  const current = mocks.from.getMockImplementation();
  mocks.from.mockImplementation((name) =>
    name === 'period_closures' ? query({ reopened_at: null }) : current?.(name),
  );
  await show({ ocultar: '1' }, true);
  expect(screen.getByText(/Competência .*Fechada/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Fechamento da competência' })).toHaveAttribute(
    'href',
    '/app/acerto/fechamento?periodo=2044-03&ocultar=1',
  );
});

test('explica o E01, saldo anterior e dívida externa em seções da mesma competência', async () => {
  await show();
  const balance = within(screen.getByRole('region', { name: 'Saldo confirmado' }));
  expect(balance.getByText('Pessoa B reembolsa Pessoa A')).toBeInTheDocument();
  expect(balance.getByText(/R\$\s450,00/)).toBeInTheDocument();
  const member = within(screen.getByTestId(`balance-${a}`));
  for (const [label, cents] of [
    ['Saldo anterior', 2000n],
    ['Devido na base financiada', 87000n],
    ['Pago na base financiada', 130000n],
    ['Adiantamento líquido', 43000n],
    ['Crédito provisório', 8000n],
  ] as const) {
    expect(member.getByText(label).nextElementSibling?.textContent).toBe(formatBRL(cents));
  }
  const forecastRegion = within(screen.getByRole('region', { name: 'Previsão' }));
  expect(forecastRegion.getByText('Dívida externa em aberto').nextElementSibling?.textContent).toBe(
    formatBRL(160000n),
  );
  expect(screen.getByText('Propor saldo inicial')).toBeInTheDocument();
  const pending = within(screen.getByRole('region', { name: 'Pendências de acerto' }));
  expect(pending.getByText('Saldo bancário sem alocação').nextElementSibling?.textContent).toBe(
    formatBRL(5000n),
  );
  expect(pending.getByRole('link', { name: 'Ver conciliação' })).toHaveAttribute(
    'href',
    '/app/conciliacao?periodo=2044-03',
  );
  expect(mocks.rpc).toHaveBeenCalledWith('read_monthly_settlement', { p_period: '2044-03-01' });
  expect(mocks.gte).toHaveBeenCalledWith('posting_date', '2044-03-01');
  expect(mocks.lte).toHaveBeenCalledWith('posting_date', '2044-04-01');
});

test('preserva competência, privacidade e paginação ao navegar ou abrir a fonte', async () => {
  await show({ basesPagina: '2', ocultar: '1' }, true);
  const balance = within(screen.getByRole('region', { name: 'Saldo confirmado' }));
  expect(balance.queryByText(/Pessoa B reembolsa|saldo zerado/i)).not.toBeInTheDocument();
  expect(balance.getAllByText('Valor oculto').length).toBeGreaterThan(0);
  const bases = within(screen.getByRole('region', { name: 'Bases do acerto' }));
  const filter = new URL(
    bases.getByRole('link', { name: 'Previstas' }).getAttribute('href')!,
    'https://local.invalid',
  );
  expect(filter.searchParams.get('periodo')).toBe('2044-03');
  expect(filter.searchParams.get('ocultar')).toBe('1');
  expect(Number(filter.searchParams.get('basesPagina') ?? 1)).toBe(1);
  const next = new URL(
    bases.getByRole('link', { name: 'Próxima página' }).getAttribute('href')!,
    'https://local.invalid',
  );
  expect(next.searchParams.get('basesPagina')).toBe('3');
  const source = new URL(
    bases.getByRole('link', { name: 'Ver lançamento' }).getAttribute('href')!,
    'https://local.invalid',
  );
  expect(source.pathname).toBe(`/app/acerto/bases/${obligation}`);
  expect(source.searchParams.get('periodo')).toBe('2044-03');
  expect(source.searchParams.get('ocultar')).toBe('1');
  expect(source.searchParams.get('origem')).toBe('bases');
  expect(source.searchParams.get('basesPagina')).toBe('2');
  expect(mocks.rpc).toHaveBeenCalledWith('list_monthly_settlement_lines', {
    p_period: '2044-03-01',
    p_block: 'CONFIRMED',
    p_page: 2,
  });
});

test('nunca apresenta a cotação de uma fatura aberta como adiantamento confirmado', async () => {
  await show({ bases: 'previstas' });
  const balance = within(screen.getByRole('region', { name: 'Saldo confirmado' }));
  expect(balance.queryByText('Compra sintética em fatura aberta')).not.toBeInTheDocument();
  const bases = within(screen.getByRole('region', { name: 'Bases do acerto' }));
  expect(bases.getAllByText('Compra sintética em fatura aberta').length).toBeGreaterThan(0);
  expect(bases.getByRole('link', { name: 'Previstas' })).toHaveAttribute('aria-current', 'page');
  expect(bases.getAllByRole('link', { name: 'Ver obrigação' })[0]).toHaveAttribute(
    'href',
    expect.stringContaining(`/app/compromissos/${obligation}?periodo=2044-03`),
  );
});

test('abre a ocorrência sem obrigação e conserva o valor conhecido com rateio pendente', async () => {
  mocks.rpc.mockImplementation((name, args) => {
    if (name === 'read_monthly_settlement') return Promise.resolve(ok(summary));
    const occurrence = {
      ...forecast,
      occurrenceId: forecast.id,
      kind: 'RECURRENCE',
      description: 'Recorrência sintética sem rateio',
      status: 'UNKNOWN',
      shares: null,
    };
    return Promise.resolve(ok({ page: args.p_page, pageSize: 20, total: 1, rows: [occurrence] }));
  });
  await show({ bases: 'previstas' });
  const bases = within(screen.getByRole('region', { name: 'Bases do acerto' }));
  expect(bases.getByText(/Rateio a confirmar/)).toBeInTheDocument();
  expect(bases.getByText('Valor em aberto').nextElementSibling?.textContent).toBe(
    formatBRL(40000n),
  );
  expect(bases.getByText('Cota de Pessoa A').nextElementSibling).toHaveTextContent(
    'Não disponível',
  );
  expect(bases.getByRole('link', { name: 'Ver ocorrência' })).toHaveAttribute(
    'href',
    expect.stringContaining(`/app/compromissos/calendario/${obligation}?periodo=2044-03`),
  );
});

test('retorna ao bloco das bases somente quando a origem é explícita', () => {
  const shell = 'periodo=2044-03&ocultar=1';
  const params = { pagina: '3', bases: 'provisorias', basesPagina: '2' };
  expect(settlementPaymentNavigation(shell, params).backHref).toBe(`/app/acerto?${shell}&pagina=3`);
  expect(settlementPaymentNavigation(shell, { origem: 'bases', ...params })).toEqual({
    backHref: `/app/acerto?${shell}&pagina=3&bases=provisorias&basesPagina=2#bases-do-acerto`,
    detailQuery: `${shell}&pagina=3&origem=bases&bases=provisorias&basesPagina=2`,
  });
  const invalid = { origem: 'bases', bases: '../', basesPagina: '2&ocultar=0' };
  expect(settlementPaymentNavigation(shell, invalid).backHref).toBe(
    `/app/acerto?${shell}&pagina=1#bases-do-acerto`,
  );
});
