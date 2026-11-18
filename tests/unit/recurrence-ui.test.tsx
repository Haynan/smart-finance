// @vitest-environment jsdom
import React from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { RecurrenceWizard } from '@/app/app/compromissos/recorrencias/nova/wizard';
import { ChargeForm } from '@/app/app/compromissos/recorrencias/[id]/charge-form';
import { createRecurrence, setRecurrenceCharge } from '@/app/app/compromissos/recorrencias/actions';
import { HiddenValues } from '@/components/privacy';

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock('@/app/app/compromissos/recorrencias/actions', () => ({
  createRecurrence: vi.fn(),
  setRecurrenceCharge: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const memberA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memberB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const categoryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const recurrenceId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const catalog = {
  members: [
    { id: memberA, name: 'Integrante A' },
    { id: memberB, name: 'Integrante B' },
  ] as [{ id: string; name: string }, { id: string; name: string }],
  categories: [{ id: categoryId, name: 'Casa' }],
  accounts: [],
};

it.each([
  <RecurrenceWizard key="wizard" catalog={catalog} period="2026-11" shell="" />,
  <ChargeForm key="charge" id={recurrenceId} period="2026-11" version={1} />,
])('desabilita o envio de dados no HTML anterior à hidratação', (editor) => {
  const document = new DOMParser().parseFromString(renderToString(editor), 'text/html');
  expect(document.querySelector('fieldset:disabled')).not.toBeNull();
  expect(document.querySelector('button[type="submit"]:disabled')).not.toBeNull();
});

function update(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function toValueStep(kind: 'FIXED' | 'VARIABLE' | 'ADJUSTABLE', interval = '1') {
  update('Nome', 'Moradia sintética');
  update('Tipo', kind);
  update('Categoria', categoryId);
  click('Avançar');
  update('Primeiro vencimento', '30/11/2026');
  update('Intervalo em meses', interval);
  click('Avançar');
  update('Responsável operacional', memberB);
}

it('mantém os passos, exige o valor fixo e preserva revisão, privacidade e chave após falha', async () => {
  const call = vi.mocked(createRecurrence);
  call.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ok: true,
    data: { id: recurrenceId },
    version: 1,
    correlationId: crypto.randomUUID(),
  });
  const wizard = (hidden: boolean) => (
    <HiddenValues.Provider value={hidden}>
      <RecurrenceWizard catalog={catalog} period="2026-11" shell="periodo=2026-11" />
    </HiddenValues.Provider>
  );
  const { rerender } = render(wizard(false));
  toValueStep('FIXED');
  click('Avançar');
  expect(screen.getByRole('alert')).toHaveTextContent('Informe o valor regular');
  expect(screen.getByLabelText('Valor regular')).toHaveFocus();
  update('Valor regular', '123,45');
  click('Voltar');
  expect(screen.getByLabelText('Primeiro vencimento')).toHaveValue('30/11/2026');
  click('Avançar');
  expect(screen.getByLabelText('Valor regular')).toHaveValue('123,45');
  rerender(wizard(true));
  expect(screen.queryByLabelText('Valor regular')).toBeNull();
  rerender(wizard(false));
  click('Avançar');
  expect(screen.getByText(/123,45/)).toBeVisible();
  click('Criar recorrência');
  expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  expect(screen.getByText(/123,45/)).toBeVisible();
  click('Criar recorrência');
  await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
  expect(call.mock.calls[0][0]).toEqual(call.mock.calls[1][0]);
  expect(call.mock.calls[0][0]).toMatchObject({
    payload: {
      kind: 'FIXED',
      firstPeriod: '2026-11-01',
      firstDueDate: '2026-11-30',
      regularCents: '12345',
      estimatedCents: null,
      operationalPayerId: memberB,
    },
  });
});

it.each([
  { kind: 'ADJUSTABLE', regularCents: '20000', estimatedCents: null },
  { kind: 'VARIABLE', regularCents: null, estimatedCents: '20000' },
] as const)('distingue o valor %s e aceita índice ausente', async (expected) => {
  const call = vi.mocked(createRecurrence);
  call.mockResolvedValue({
    ok: true,
    data: { id: recurrenceId },
    version: 1,
    correlationId: crypto.randomUUID(),
  });
  render(<RecurrenceWizard catalog={catalog} period="2026-11" shell="" />);
  const variable = expected.kind === 'VARIABLE';
  toValueStep(expected.kind, variable ? '12' : '1');
  update(variable ? 'Estimativa por ocorrência' : 'Valor regular', '200,00');
  update('Rateio', 'CUSTOM_PERCENT');
  update('Percentual de Integrante A', '33,33');
  update('Percentual de Integrante B', '66,67');
  click('Avançar');
  if (expected.kind === 'ADJUSTABLE') expect(screen.getByText('A confirmar')).toBeVisible();
  if (variable) {
    expect(screen.getByText('Anual')).toBeVisible();
    expect(screen.getByText('Estimativa por ocorrência')).toBeVisible();
  }
  click('Criar recorrência');
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  expect(call.mock.calls[0][0]).toMatchObject({
    payload: {
      ...expected,
      intervalMonths: variable ? 12 : 1,
      adjustmentIndex: null,
      responsibility: { mode: 'CUSTOM_PERCENT', points: ['3333', '6667'] },
    },
  });
});

it('confere o término, os dados contratuais e os valores exatos do rateio', async () => {
  const call = vi.mocked(createRecurrence);
  call.mockResolvedValue({
    ok: true,
    data: { id: recurrenceId },
    version: 1,
    correlationId: crypto.randomUUID(),
  });
  render(<RecurrenceWizard catalog={catalog} period="2026-11" shell="" />);
  update('Nome', 'Aluguel sintético');
  update('Tipo', 'ADJUSTABLE');
  update('Categoria', categoryId);
  click('Avançar');
  update('Primeiro vencimento', '30/11/2026');
  update('Última competência', '05/2027');
  click('Avançar');
  update('Responsável operacional', memberA);
  update('Valor regular', '123,45');
  update('Titularidade do gasto', memberB);
  update('Rateio', 'CUSTOM_AMOUNT');
  update('Valor de Integrante A', '23,44');
  update('Valor de Integrante B', '100,00');
  click('Avançar');
  expect(screen.getByRole('alert')).toHaveTextContent('Os valores devem somar o valor regular');
  update('Valor de Integrante A', '23,45');
  const extra = screen.getByText('Condições de reajuste');
  fireEvent.click(extra);
  update('Intervalo de reajuste em meses', '12');
  update('Data de revisão', '30/04/2027');
  update('Evidência contratual', 'Cláusula sintética');
  click('Avançar');
  expect(screen.getByText('A confirmar')).toBeVisible();
  expect(screen.getByText('05/2027')).toBeVisible();
  click('Criar recorrência');
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  expect(call.mock.calls[0][0]).toMatchObject({
    payload: {
      adjustmentIndex: null,
      endPeriod: '2027-05-01',
      adjustmentIntervalMonths: 12,
      adjustmentEvidence: 'Cláusula sintética',
      reviewDate: '2027-04-30',
      expenseOwnerId: memberB,
      responsibility: { mode: 'CUSTOM_AMOUNT', amounts: ['2345', '10000'] },
    },
  });
});

it('envia a cobrança de uma competência com a mesma chave e a versão original após falha', async () => {
  const call = vi.mocked(setRecurrenceCharge);
  call.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ok: true,
    data: { id: recurrenceId },
    version: 3,
    correlationId: crypto.randomUUID(),
  });
  const form = (version: number) => (
    <ChargeForm id={recurrenceId} period="2026-11" version={version} />
  );
  const { rerender } = render(form(2));
  update('Competência da cobrança', '12/2026');
  update('Valor da cobrança', '100,01');
  update('Justificativa', 'Cobrança de dezembro');
  click('Registrar cobrança');
  expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  rerender(form(3));
  expect(screen.getByLabelText('Valor da cobrança')).toHaveValue('100,01');
  click('Registrar cobrança');
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(call.mock.calls[0][0]).toEqual(call.mock.calls[1][0]);
  expect(call.mock.calls[0][0]).toMatchObject({
    id: recurrenceId,
    period: '2026-12-01',
    cents: '10001',
    version: 2,
    reason: 'Cobrança de dezembro',
  });
  expect(screen.getByRole('status')).toHaveTextContent('Cobrança registrada');
  expect(screen.getByLabelText('Valor da cobrança')).toHaveValue('');
});
