// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  CalendarAmount,
  CalendarPaymentStatus,
  CalendarResults,
} from '@/app/app/compromissos/calendario/calendar-results';
import { PaymentReportForm } from '@/app/app/compromissos/calendario/[occurrenceId]/payment-report-form';
import { reportOccurrencePayment } from '@/app/app/compromissos/recorrencias/actions';
import { HiddenValues } from '@/components/privacy';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/compromissos/recorrencias/actions', () => ({
  reportOccurrencePayment: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const occurrenceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const navigation = {
  page: 1,
  pageSize: 20,
  total: 1,
  previousHref: null,
  nextHref: null,
};
const route = '/app/compromissos/calendario';
const row = {
  id: occurrenceId,
  description: 'Energia sintética',
  due_date: '2027-02-28',
  expected_cents: null,
  estimated_cents: '10001',
  calendar_payment_status: 'MISSING_PAYMENT',
};
const query = 'periodo=2027-02';

it('reutiliza a estimativa por ocorrência entre a lista e a data selecionada no calendário', () => {
  const results = (calendar: boolean, hidden: boolean) => (
    <HiddenValues.Provider value={hidden}>
      <CalendarResults
        rows={[row]}
        dayCounts={
          calendar
            ? [
                { due_date: '2027-02-02', total: 27 },
                { due_date: '2027-02-28', total: 1 },
              ]
            : []
        }
        month="2027-02"
        mode={calendar ? 'calendar' : 'list'}
        date={calendar ? row.due_date : null}
        query={calendar ? `${query}&visao=calendario&dia=${row.due_date}` : query}
        pagination={navigation}
      />
    </HiddenValues.Provider>
  );
  const { rerender } = render(results(false, false));
  const items = () => within(screen.getByRole('list', { name: 'Vencimentos no período' }));
  expect(items().getByText('Estimativa por ocorrência')).toBeVisible();
  expect(items().getByText(/100,01/)).toBeVisible();
  expect(items().getByText('Pagamento não localizado')).toBeVisible();
  expect(screen.queryByRole('table', { name: 'Dias do mês' })).toBeNull();
  rerender(results(true, false));
  const calendar = within(screen.getByRole('table', { name: 'Dias do mês' }));
  expect(calendar.getByRole('link', { name: '02/02/2027 · 27 compromissos' })).toBeVisible();
  expect(calendar.getByRole('link', { name: /^28\/02\/2027/ })).toHaveAttribute(
    'aria-current',
    'date',
  );
  expect(items().getByText(/100,01/)).toBeVisible();
  expect(items().getByRole('link', { name: row.description })).toHaveAttribute(
    'href',
    `${route}/${occurrenceId}?${query}&visao=calendario&dia=2027-02-28`,
  );
  rerender(results(true, true));
  expect(items().queryByText(/100,01/)).toBeNull();
  expect(items().getByRole('link', { name: row.description })).toHaveAttribute(
    'href',
    `${route}/${occurrenceId}?${query}&visao=calendario&dia=2027-02-28&ocultar=1`,
  );
});

it('preserva o informe e reenvia a chave e versão da ocorrência após uma falha de rede', async () => {
  const save = vi.mocked(reportOccurrencePayment);
  save.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ok: true,
    data: { id: occurrenceId },
    version: 8,
    correlationId: crypto.randomUUID(),
  });
  const form = (version: number) => <PaymentReportForm id={occurrenceId} version={version} />;
  const { rerender } = render(form(7));
  fireEvent.change(screen.getByLabelText('Data do pagamento'), { target: { value: '27/02/2027' } });
  fireEvent.change(screen.getByLabelText('Valor informado'), { target: { value: '100,01' } });
  fireEvent.change(screen.getByLabelText('Justificativa'), {
    target: { value: 'Pagamento sintético' },
  });
  const submit = screen.getByRole('button', { name: 'Informar pagamento' });
  fireEvent.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  rerender(form(8));
  expect(screen.getByLabelText('Valor informado')).toHaveValue('100,01');
  fireEvent.click(submit);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
  expect(save.mock.calls[0][0]).toMatchObject({
    id: occurrenceId,
    version: 7,
    paidOn: '2027-02-27',
    cents: '10001',
    reason: 'Pagamento sintético',
  });
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Pagamento informado. Aguardando conciliação.',
  );
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('US-08-02: obrigação quitada conserva separadamente a situação do informe escolhido', () => {
  const settled = {
    ...row,
    calendar_payment_status: 'SETTLED',
    reported_version: 2,
    reported_payment_id: null,
  };
  const { rerender } = render(<CalendarPaymentStatus row={settled} />);
  expect(screen.getByText('Quitada')).toBeVisible();
  expect(screen.getByText('Informe aguardando conciliação')).toBeVisible();
  rerender(
    <CalendarPaymentStatus
      row={{ ...settled, reported_payment_id: '11111111-1111-4111-8111-111111111111' }}
    />,
  );
  expect(screen.getByText('Informe conciliado')).toBeVisible();
  expect(screen.queryByText('Informe aguardando conciliação')).toBeNull();
});

it('US-08-03: calendário mostra regular previsto e devido ajustado em linhas distintas', () => {
  render(
    <dl>
      <CalendarAmount
        row={{
          ...row,
          expected_cents: '262500',
          estimated_cents: null,
          adjusted_due_cents: '268000',
        }}
      />
    </dl>,
  );
  expect(screen.getByText('Valor previsto')).toBeVisible();
  expect(screen.getByText(/2\.625,00/)).toBeVisible();
  expect(screen.getByText('Devido ajustado')).toBeVisible();
  expect(screen.getByText(/2\.680,00/)).toBeVisible();
});
