// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Home from '@/app/app/page';
import { HiddenValues } from '@/components/privacy';
import { financialReportFixture as example, reportCategoryId } from '../fixtures/financial-report';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({ client: { rpc } }),
}));
afterEach(cleanup);

it('Visão geral mostra quatro indicadores reais e explica renda ausente', async () => {
  rpc.mockResolvedValue({
    error: null,
    data: { ok: true, data: example, version: 1, correlationId: reportCategoryId },
  });
  render(await Home({ searchParams: Promise.resolve({ periodo: '2044-03' }) }));

  expect(screen.getByRole('heading', { name: 'Visão geral', level: 1 })).toBeVisible();
  expect(rpc).toHaveBeenCalledWith('read_financial_report', {
    p_period: example.period,
    p_page: 1,
  });
  const indicators = within(screen.getByRole('region', { name: 'Indicadores principais' }));
  expect(indicators.getAllByRole('heading')).toHaveLength(4);
  for (const [label, value] of [
    ['Despesas da competência', /R\$\s950,00/],
    ['Pagamentos confirmados', /R\$\s3\.395,00/],
    ['Dívida externa em aberto', /R\$\s1\.600,00/],
    ['Renda comprometida', 'Não calculável'],
  ] as const) {
    expect(indicators.getByRole('region', { name: label })).toHaveTextContent(value);
  }
  expect(screen.getByRole('link', { name: 'Ver relatórios' })).toHaveAttribute(
    'href',
    '/app/relatorios?periodo=2044-03',
  );
  expect(screen.getByRole('region', { name: 'Pendências prioritárias' })).toHaveTextContent(
    'Movimentos sem classificação',
  );
});

it('oculta valores e a proporção de renda comprometida quando a privacidade está ativa', async () => {
  rpc.mockResolvedValue({
    error: null,
    data: {
      ok: true,
      data: {
        ...example,
        report: {
          ...example.report,
          income: {
            status: 'CONFIRMED',
            confirmedCents: '180000',
            consideredCents: '180000',
            sourcePeriod: example.period,
            committedBasisPoints: '1000',
          },
          projection: { ...example.report.projection, committedBasisPoints: '1000' },
        },
      },
      version: 1,
      correlationId: reportCategoryId,
    },
  });
  const view = await Home({ searchParams: Promise.resolve({ periodo: '2044-03' }) });
  const { rerender } = render(<HiddenValues value={false}>{view}</HiddenValues>);
  const committed = screen.getByRole('region', { name: 'Renda comprometida' });
  expect(committed).toHaveTextContent('10,00%');
  rerender(<HiddenValues value>{view}</HiddenValues>);
  expect(committed).toHaveTextContent('Valor oculto');
  expect(committed).not.toHaveTextContent('10,00%');
});

it('mostra os indicadores disponíveis antes de o segundo integrante ingressar', async () => {
  rpc.mockResolvedValue({
    error: null,
    data: {
      ok: true,
      data: { ...example, report: { ...example.report, settlement: null } },
      version: 1,
      correlationId: reportCategoryId,
    },
  });
  render(await Home({ searchParams: Promise.resolve({ periodo: '2044-03' }) }));
  expect(screen.getByRole('region', { name: 'Despesas da competência' })).toHaveTextContent(
    /950,00/,
  );
  expect(screen.getByRole('region', { name: 'Dívida externa em aberto' })).toHaveTextContent(
    'Não disponível',
  );
  expect(screen.getByRole('region', { name: 'Acerto do casal' })).toHaveTextContent(
    'O acerto fica disponível com dois integrantes.',
  );
});
