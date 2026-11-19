// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HiddenValues } from '@/components/privacy';
import { ExportEditor } from '@/app/app/relatorios/exportar/export-editor';

const mocks = vi.hoisted(() => ({
  collect: vi.fn(),
  createUrl: vi.fn(),
  revokeUrl: vi.fn(),
  click: vi.fn(),
}));
vi.mock('@/app/app/relatorios/export-client', () => ({ collectFinancialExport: mocks.collect }));

const period = '2047-04-01';
const filters = {
  dataset: 'TRANSACTIONS',
  from: period,
  to: '2047-05-01',
  status: 'POSTED',
  origin: 'CSV',
};
const filename = 'lancamentos-2047-04-a-2047-05.csv';

function view(hidden = false) {
  return (
    <HiddenValues value={hidden}>
      <ExportEditor period={period} />
    </HiddenValues>
  );
}

function edit(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function transactionFilters() {
  edit('Tipo de arquivo', 'TRANSACTIONS');
  edit('Período final', '05/2047');
  edit('Situação', 'POSTED');
  edit('Origem', 'CSV');
}

function delayedDownload() {
  let finish: (value: { blob: Blob; filename: string }) => void = () => undefined;
  const reply = new Promise<{ blob: Blob; filename: string }>((resolve) => {
    finish = resolve;
  });
  const blob = new Blob(['origem;centavos\r\nCSV;100\r\n'], { type: 'text/csv' });
  mocks.collect.mockImplementation((_filter, options) => {
    options.onProgress(2, 5);
    return reply;
  });
  return { finish: () => finish({ blob, filename }), blob };
}

beforeEach(() => {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = mocks.createUrl;
      static revokeObjectURL = mocks.revokeUrl;
    },
  );
  mocks.createUrl.mockReturnValue('blob:https://local.invalid/arquivo-sintetico');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(mocks.click);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

test('usa a competência do shell como padrão e exporta somente os filtros escolhidos', async () => {
  const done = delayedDownload();
  render(view());
  const dataset = screen.getByRole('combobox', { name: 'Tipo de arquivo' });
  expect(dataset).toHaveValue('');
  for (const name of ['Lançamentos', 'Obrigações', 'Rateios', 'Dívidas', 'Conciliações'])
    expect(screen.getByRole('option', { name })).toBeInTheDocument();
  expect(screen.getByLabelText('Período inicial')).toHaveValue('04/2047');
  expect(screen.getByLabelText('Período final')).toHaveValue('04/2047');
  transactionFilters();
  fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
  expect(await screen.findByText('Exportando 2 de 5 registros')).toBeInTheDocument();
  expect(mocks.collect).toHaveBeenCalledWith(
    filters,
    expect.objectContaining({ signal: expect.any(AbortSignal), onProgress: expect.any(Function) }),
  );
  expect(mocks.createUrl).not.toHaveBeenCalled();
  await act(async () => {
    done.finish();
  });
  expect(await screen.findByText('CSV pronto.')).toHaveFocus();
  expect(mocks.createUrl).toHaveBeenCalledWith(done.blob);
  expect(mocks.click).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(mocks.revokeUrl).toHaveBeenCalledWith('blob:https://local.invalid/arquivo-sintetico'),
  );
});

test('cancela a coleta sem acionar download parcial e devolve o foco ao formulário', async () => {
  const done = delayedDownload();
  render(view());
  transactionFilters();
  fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
  expect(await screen.findByText('Exportando 2 de 5 registros')).toBeInTheDocument();
  const signal = mocks.collect.mock.calls[0][1].signal as AbortSignal;
  expect(signal.aborted).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar exportação' }));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    done.finish();
  });
  expect(screen.getByText('Exportação cancelada.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Exportar CSV' })).toHaveFocus();
  expect(screen.getByLabelText('Período final')).toHaveValue('05/2047');
  expect(mocks.createUrl).not.toHaveBeenCalled();
  expect(mocks.click).not.toHaveBeenCalled();
});

test('impede exportar enquanto oculto e perde a coleta ao ocultar no meio do envio', async () => {
  const done = delayedDownload();
  const { rerender } = render(view(true));
  expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBeDisabled();
  expect(mocks.collect).not.toHaveBeenCalled();
  rerender(view());
  transactionFilters();
  fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
  await screen.findByText('Exportando 2 de 5 registros');
  rerender(view(true));
  expect(mocks.collect.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    done.finish();
  });
  expect(mocks.createUrl).not.toHaveBeenCalled();
  rerender(view());
  expect(screen.getByLabelText('Origem')).toHaveValue('CSV');
});

test('descarta filtros de um tipo ao trocar o arquivo e aponta um intervalo invertido', () => {
  render(view());
  transactionFilters();
  edit('Tipo de arquivo', 'SHARES');
  edit('Tipo de arquivo', 'TRANSACTIONS');
  expect(screen.getByLabelText('Origem')).toHaveValue('');
  expect(screen.getByLabelText('Situação')).toHaveValue('');
  edit('Período final', '03/2047');
  fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    'O período final deve ser igual ou posterior ao inicial.',
  );
  expect(screen.getByLabelText('Período final')).toHaveFocus();
  expect(mocks.collect).not.toHaveBeenCalled();
});

test('explica a data de cada arquivo e oferece somente filtros aplicáveis', () => {
  render(view());
  edit('Tipo de arquivo', 'TRANSACTIONS');
  expect(screen.getByText('Filtro pela data de caixa.')).toBeInTheDocument();
  edit('Tipo de arquivo', 'OBLIGATIONS');
  expect(screen.getByText('Filtro pela competência da obrigação.')).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Aquisição registrada' })).toHaveValue('ACQUIRED');
  edit('Tipo de arquivo', 'SHARES');
  expect(screen.getByText('Filtro pela competência do rateio.')).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Aprovado' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Projetado' })).toBeInTheDocument();
  edit('Tipo de arquivo', 'DEBTS');
  expect(screen.getByText('Filtro pelo primeiro vencimento da dívida.')).toBeInTheDocument();
  edit('Tipo de arquivo', 'RECONCILIATIONS');
  expect(screen.getByText('Filtro pela data contábil da conciliação.')).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'CSV' })).not.toBeInTheDocument();
});

test('preserva filtros e não entrega bytes quando uma página falha', async () => {
  mocks.collect.mockImplementation(async (_filter, options) => {
    options.onProgress(2, 5);
    throw new Error('Os registros mudaram. Tente novamente.');
  });
  render(view());
  transactionFilters();
  fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Os registros mudaram. Tente novamente.',
  );
  expect(screen.getByRole('alert')).toHaveFocus();
  expect(screen.getByLabelText('Origem')).toHaveValue('CSV');
  expect(screen.getByLabelText('Situação')).toHaveValue('POSTED');
  expect(mocks.createUrl).not.toHaveBeenCalled();
});
