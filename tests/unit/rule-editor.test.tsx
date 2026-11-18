// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { renderToString } from 'react-dom/server';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RuleEditor } from '@/app/app/configuracoes/regras/rule-editor';
import { HiddenValues } from '@/components/privacy';
import type { ManualCatalog } from '@/server/manual-catalog';
const mocks = vi.hoisted(() => ({ save: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/app/app/configuracoes/regras/actions', () => ({ saveRule: mocks.save }));
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Integrante A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Integrante B' },
  ],
};
const transactionId = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue({ ok: true, data: { id: transactionId }, version: 1 });
});
afterEach(cleanup);

test('US-05-02: o HTML inicial bloqueia a digitação até a hidratação do editor', () => {
  const page = document.createElement('div');
  page.innerHTML = renderToString(<RuleEditor catalog={catalog} shell="" />);
  expect(page.querySelector('input[name="name"]')).toBeDisabled();
});

function fill() {
  fireEvent.change(screen.getByLabelText('Nome da regra'), {
    target: { value: 'Mercado sintético' },
  });
  fireEvent.change(screen.getByLabelText('Descrição contém'), {
    target: { value: '  MERCADO  teste  ' },
  });
  fireEvent.change(screen.getByLabelText('Tipo econômico da regra'), {
    target: { value: 'INCOME' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da regra'), {
    target: { value: 'Reaproveitar classificação sintética' },
  });
}
test('US-05-02: sugestão é padrão, critérios são AND e salvar não retroage', async () => {
  render(<RuleEditor catalog={catalog} shell="periodo=2026-11" />);
  fill();
  expect(screen.getByLabelText('Classificar automaticamente novos registros')).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar regra' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('Todos os critérios devem corresponder');
  expect(dialog).toHaveTextContent('não altera lançamentos existentes');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0][0]).toMatchObject({
    id: null,
    version: 0,
    payload: {
      mode: 'SUGGESTION',
      criteria: {
        description: 'mercado teste',
        accountId: null,
        minCents: null,
        maxCents: null,
        counterpartyTransactionId: null,
      },
    },
  });
});

test('US-05-05: regra concentra explicações na ajuda sem repetir o título da página', () => {
  render(<RuleEditor catalog={catalog} shell="" />);
  expect(screen.queryByRole('heading', { name: 'Configuração da regra' })).not.toBeInTheDocument();
  const priority = screen.getByText(/O maior número vence/);
  const criteria = screen.getByText(/Texto literal normalizado/);
  const counterparty = screen.getByText(/Critério de contraparte disponível/);
  for (const text of [priority, criteria, counterparty]) expect(text).not.toBeVisible();
  fireEvent.click(screen.getByText('Como funciona', { selector: 'summary' }));
  for (const text of [priority, criteria, counterparty]) expect(text).toBeVisible();
  expect(screen.getByLabelText('Nome da regra')).toBeVisible();
});
test('US-05-02: AUTO de consumo exige aceite das datas e usa política explícita', async () => {
  render(<RuleEditor catalog={catalog} shell="" />);
  fill();
  fireEvent.change(screen.getByLabelText('Tipo econômico da regra'), {
    target: { value: 'EXPENSE' },
  });
  fireEvent.change(screen.getByLabelText('Responsabilidade da regra'), {
    target: { value: 'HALF' },
  });
  fireEvent.click(screen.getByLabelText('Classificar automaticamente novos registros'));
  fireEvent.click(screen.getByRole('button', { name: 'Revisar regra' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Confirme competência');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText(/Confirmo competência pelo mês do movimento/));
  fireEvent.click(screen.getByRole('button', { name: 'Revisar regra' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0][0].payload).toMatchObject({
    mode: 'AUTO',
    dateBasisConfirmed: true,
    classification: { policy: { mode: 'HALF' } },
  });
});
test('US-05-02: contraparte só parte de origem observada; privacidade mantém rascunho', async () => {
  const { rerender } = render(
    <HiddenValues.Provider value={false}>
      <RuleEditor
        catalog={catalog}
        shell=""
        context={{ transactionId, counterpartyEligible: true }}
      />
    </HiddenValues.Provider>,
  );
  fill();
  fireEvent.click(screen.getByLabelText('Mesma contraparte identificada no lançamento de origem'));
  rerender(
    <HiddenValues.Provider value>
      <RuleEditor
        catalog={catalog}
        shell=""
        context={{ transactionId, counterpartyEligible: true }}
      />
    </HiddenValues.Provider>,
  );
  expect(screen.queryByRole('button', { name: 'Revisar regra' })).not.toBeInTheDocument();
  rerender(
    <HiddenValues.Provider value={false}>
      <RuleEditor
        catalog={catalog}
        shell=""
        context={{ transactionId, counterpartyEligible: true }}
      />
    </HiddenValues.Provider>,
  );
  expect(screen.getByLabelText('Nome da regra')).toHaveValue('Mercado sintético');
  fireEvent.click(screen.getByRole('button', { name: 'Revisar regra' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0][0].payload.criteria.counterpartyTransactionId).toBe(
    transactionId,
  );
  expect(document.body.textContent).not.toContain(transactionId);
});

test('US-05-02: percentual inválido mostra erro no campo e devolve o foco sem perder edição', async () => {
  render(<RuleEditor catalog={catalog} shell="" />);
  fill();
  fireEvent.change(screen.getByLabelText('Tipo econômico da regra'), {
    target: { value: 'EXPENSE' },
  });
  fireEvent.change(screen.getByLabelText('Responsabilidade da regra'), {
    target: { value: 'CUSTOM_PERCENT' },
  });
  const percentage = screen.getByLabelText('Percentual de Integrante A');
  fireEvent.change(percentage, { target: { value: 'inválido' } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar regra' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Informe um valor válido');
  expect(percentage).toHaveFocus();
  expect(percentage).toHaveValue('inválido');
  expect(screen.getByLabelText('Nome da regra')).toHaveValue('Mercado sintético');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(mocks.save).not.toHaveBeenCalled();
});
