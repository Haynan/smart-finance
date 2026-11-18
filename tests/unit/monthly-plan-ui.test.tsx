// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MonthlyCashSummary } from '@/app/app/compromissos/orcamento/monthly-cash-summary';
import { MonthlyCategories } from '@/app/app/compromissos/orcamento/monthly-plan-collections';
import { MonthlyPlanForm } from '@/app/app/compromissos/orcamento/monthly-plan-form';
import { saveMonthlyPlanEntry } from '@/app/app/compromissos/orcamento/actions';
import { HiddenValues } from '@/components/privacy';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/compromissos/orcamento/actions', () => ({ saveMonthlyPlanEntry: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const period = '2070-04-01';
const plan = {
  period,
  confirmedIncomeCents: null,
  expectedIncomeCents: '50000',
  cash: {
    knownBalanceCents: '100000',
    knownAccounts: 1,
    totalAccounts: 2,
    balanceDate: '2070-03-31',
    knownDueCents: '13000',
    estimatedDueCents: '2500',
    financingDueCents: '3000',
    financingUnknownCount: 2,
    unknownDueCount: 1,
    netCents: null,
    committedBasisPoints: null,
  },
  categories: { rows: [], total: 0 },
};

it('expõe a cobertura, mantém financiamento e estimativas separados e oculta o percentual com a privacidade', () => {
  const incomplete = render(<MonthlyCashSummary plan={plan} />);
  expect(screen.getByText('1 de 2 contas de dinheiro')).toBeVisible();
  expect(screen.getByText('31/03/2070')).toBeVisible();
  expect(screen.getByText('Receitas previstas no mês')).toBeVisible();
  expect(screen.getByText('Saldo simulado do mês')).toBeVisible();
  expect(screen.getByText('Saídas de financiamento')).toBeVisible();
  expect(screen.getByText('Vencimentos com financiamento a revisar')).toBeVisible();
  expect(screen.getByText('2')).toBeVisible();
  expect(screen.getByText('Saídas estimadas')).toBeVisible();
  expect(screen.getAllByText('Não calculável')).toHaveLength(2);
  expect(screen.queryByText('0,00%')).toBeNull();
  const confirmed = {
    ...plan,
    confirmedIncomeCents: '40000',
    cash: { ...plan.cash, unknownDueCount: 0, committedBasisPoints: '3875' },
  };
  incomplete.rerender(<MonthlyCashSummary plan={confirmed} />);
  expect(screen.getByText('38,75%')).toBeVisible();
  incomplete.rerender(
    <HiddenValues.Provider value>
      <MonthlyCashSummary plan={confirmed} />
    </HiddenValues.Provider>,
  );
  expect(screen.queryByText(/38,75%|500,00|1.000,00/)).toBeNull();
  expect(screen.getByText('1 de 2 contas de dinheiro')).toBeVisible();
});

it('mantém explícita a cobertura incompleta de consumo em cada categoria', () => {
  render(
    <MonthlyCategories
      rows={[
        {
          id,
          name: 'Moradia',
          limitCents: '100000',
          limitVersion: 1,
          knownCents: '20000',
          estimatedCents: '0',
          unknownCount: 3,
        },
      ]}
      pagination={{ page: 1, pageSize: 20, total: 1, previousHref: null, nextHref: null }}
    />,
  );
  const list = within(screen.getByRole('list', { name: 'Consumo por competência' }));
  expect(list.getByText('Moradia')).toBeVisible();
  expect(list.getByText('Valores a confirmar')).toBeVisible();
  expect(list.getByText('3')).toBeVisible();
  expect(list.queryByText('Saldo do limite')).toBeNull();
});

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it('salva um limite zero explícito e repete a mesma versão e chave após falha de rede', async () => {
  const save = vi.mocked(saveMonthlyPlanEntry);
  save.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ok: true,
    data: { id },
    version: 4,
    correlationId: crypto.randomUUID(),
  });
  const form = (version: number) => (
    <MonthlyPlanForm
      period={period}
      entry={{
        kind: 'LIMIT',
        categories: [{ id, name: 'Supermercado', limitCents: '11200', limitVersion: version }],
      }}
    />
  );
  const { rerender } = render(form(3));
  fill('Categoria', id);
  expect(screen.getByLabelText('Limite em reais')).toHaveValue('112,00');
  fill('Limite em reais', '0,00');
  fill('Justificativa', 'Teto explícito para o próximo mês');
  const button = screen.getByRole('button', { name: 'Salvar limite' });
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  rerender(form(4));
  expect(screen.getByLabelText('Limite em reais')).toHaveValue('0,00');
  fireEvent.click(button);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
  expect(save.mock.calls[0][0]).toMatchObject({
    payload: { kind: 'LIMIT', period, categoryId: id, cents: '0' },
    version: 3,
    reason: 'Teto explícito para o próximo mês',
  });
  expect(await screen.findByRole('status')).toHaveTextContent('Limite salvo.');
});

it('muda a competência da receita pela nova data civil e mantém o identificador', async () => {
  const save = vi.mocked(saveMonthlyPlanEntry);
  save.mockResolvedValueOnce({
    ok: true,
    data: { id },
    version: 5,
    correlationId: crypto.randomUUID(),
  });
  render(
    <MonthlyPlanForm
      period={period}
      entry={{
        kind: 'INCOME',
        current: {
          id,
          description: 'Entrada sintética',
          expectedOn: '2070-04-15',
          cents: '12345',
          version: 4,
        },
      }}
    />,
  );
  expect(screen.getByLabelText('Valor em reais')).toHaveValue('123,45');
  fill('Data prevista', '17/05/2070');
  fill('Justificativa', 'Receita reagendada para maio');
  fireEvent.click(screen.getByRole('button', { name: 'Salvar receita prevista' }));
  expect(await screen.findByText('Receita prevista salva.')).toBeVisible();
  expect(save.mock.calls[0][0]).toMatchObject({
    payload: { kind: 'INCOME', id, period: '2070-05-01', expectedOn: '2070-05-17', cents: '12345' },
    version: 4,
  });
  expect(screen.getByRole('link', { name: 'Ver 05/2070' })).toBeVisible();
});
