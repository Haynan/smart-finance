// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CashLoanWizard } from '@/app/app/compromissos/terceiros/novo/cash-loan-wizard';
import { HiddenValues } from '@/components/privacy';
import type { CashLoanPayload, CashLoanPreview } from '@/domain/cash-loans';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const loanId = id(20);
const correlationId = id(21);
const shell = 'periodo=2055-01&perspectiva=casal';
const members = [
  { id: id(4), name: 'Integrante A' },
  { id: id(5), name: 'Integrante B' },
] as const;
const reason = 'Empréstimo sintético conferido';
const bank = {
  id: id(1),
  version: 3,
  accountId: id(2),
  accountName: 'Banco sintético',
  civilDate: '2055-01-21',
  requiresCashConfirmation: false,
  description: 'Crédito bancário sintético',
  cents: '120000',
  economicType: 'UNCLASSIFIED',
} as const;
const cash = {
  ...bank,
  id: id(7),
  accountId: id(8),
  accountName: 'Carteira sintética',
  requiresCashConfirmation: true,
  description: 'Recebimento em espécie sintético',
} as const;
const base: CashLoanPayload = {
  description: 'Empréstimo novo sintético',
  creditor: { kind: 'NEW', name: 'Credor sintético' },
  contractDate: '2055-01-20',
  principalCents: '120000',
  chargesCents: '0',
  totalToRepayCents: '120000',
  forgiveness: null,
  responsibility: { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] },
  firstDueDate: '2055-01-31',
  installmentCount: 6,
  receipt: {
    kind: 'NEW',
    transactionId: bank.id,
    transactionVersion: bank.version,
    confirmCash: false,
  },
};
const opening: CashLoanPayload = {
  ...base,
  description: 'Empréstimo anterior sintético',
  principalCents: null,
  chargesCents: null,
  totalToRepayCents: null,
  installmentCount: 4,
  firstDueDate: '2055-01-31',
  receipt: {
    kind: 'OPENING',
    asOfDate: '2055-01-28',
    balanceCents: '160000',
    remainingPrincipalCents: null,
    remainingChargesCents: null,
    priorPaidCount: 2,
    priorPaidCents: '80000',
  },
};

const dates = ['2055-01-31', '2055-02-28', '2055-03-31', '2055-04-30', '2055-05-31', '2055-06-30'];
function previewFixture(payload: CashLoanPayload): CashLoanPreview {
  const prior = payload.receipt.kind === 'OPENING';
  const totalCents = prior ? '40000' : '20000';
  const shares: [string, string] = prior ? ['28000', '12000'] : ['14000', '6000'];
  const installments = dates.slice(0, payload.installmentCount).map((dueDate, index) => ({
    sequence: index + 1,
    period: dueDate.slice(0, 7) + '-01',
    dueDate,
    totalCents,
    shares,
    components: [
      {
        kind: prior ? ('UNDECOMPOSED_BALANCE' as const) : ('PRINCIPAL' as const),
        signedCents: totalCents,
        shares,
      },
    ],
  }));
  const entrance =
    payload.receipt.kind === 'NEW' && payload.receipt.transactionId === cash.id ? cash : bank;
  return {
    payload,
    receipt: prior
      ? null
      : {
          id: entrance.id,
          version: entrance.version,
          accountId: entrance.accountId,
          accountName: entrance.accountName,
          receivedOn: entrance.civilDate,
          previousEconomicType: entrance.economicType,
        },
    outstandingCents: prior ? '160000' : '120000',
    composition: prior ? 'PENDING' : 'COMPLETE',
    firstDueDate: installments[0].dueDate,
    lastDueDate: installments[installments.length - 1].dueDate,
    approval: {
      members: [members[0].id, members[1].id],
      shares: prior ? ['112000', '48000'] : ['84000', '36000'],
      incomeBasis: null,
    },
    installments,
    warnings: prior ? ['UNDECOMPOSED_BALANCE'] : [],
  };
}

function setup() {
  const previewAction = vi.fn(async (payload: CashLoanPayload) => ({
    ok: true as const,
    data: previewFixture(payload),
    version: 1,
    correlationId,
  }));
  const createAction = vi.fn().mockResolvedValue({
    ok: true,
    data: { id: loanId },
    version: 1,
    correlationId,
  });
  const readReceiptsAction = vi.fn().mockResolvedValue({
    ok: true,
    data: { rows: [bank, cash], page: 1, pageSize: 20, total: 2 },
    version: 1,
    correlationId,
  });
  const editor = (hidden = false) => (
    <HiddenValues.Provider value={hidden}>
      <CashLoanWizard
        creditors={[]}
        members={members}
        shell={shell}
        previewAction={previewAction}
        createAction={createAction}
        readReceiptsAction={readReceiptsAction}
      />
    </HiddenValues.Provider>
  );
  const view = render(editor());
  return {
    previewAction,
    createAction,
    readReceiptsAction,
    setHidden: (hidden: boolean) => view.rerender(editor(hidden)),
  };
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function button(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function origin(kind: 'NEW' | 'OPENING') {
  fill('Descrição', kind === 'NEW' ? base.description : opening.description);
  fill('Credor', 'NEW');
  fill('Nome do credor', 'Credor sintético');
  fill('Data do contrato', '20/01/2055');
  fill('Origem do empréstimo', kind);
}
async function findReceipts() {
  fill('Competência do recebimento', '01/2055');
  button('Buscar entradas');
  return screen.findByRole('radio', { name: bank.description });
}
function terms(count: string) {
  fill('Primeiro vencimento', '31/01/2055');
  fill('Número de parcelas', count);
}
function rate() {
  fill('Responsabilidade', 'CUSTOM_PERCENT');
  fill('Percentual de Integrante A', '70');
  fill('Percentual de Integrante B', '30');
  fill('Justificativa', reason);
}
async function review() {
  button('Prévia do empréstimo');
  const dialog = await screen.findByRole('dialog', { name: 'Confirmar empréstimo' });
  expect(within(dialog).getByRole('heading', { name: 'Confirmar empréstimo' })).toHaveFocus();
  return within(dialog);
}
function row(scope: ReturnType<typeof within>, label: string, expected: RegExp | string) {
  expect(scope.getByText(label).parentElement).toHaveTextContent(expected);
}

afterEach(cleanup);

it('exige uma entrada elegível, valida de 1 a 360 parcelas e mostra competência e rateio antes de criar', async () => {
  const { previewAction, createAction, readReceiptsAction } = setup();
  origin('NEW');
  const posted = await findReceipts();
  expect(posted).not.toBeChecked();
  expect(readReceiptsAction).toHaveBeenCalledExactlyOnceWith({ period: '2055-01-01', page: 1 });
  button('Continuar');
  expect(await screen.findByRole('alert')).toHaveTextContent(/escolha uma entrada/i);
  expect(previewAction).not.toHaveBeenCalled();
  fireEvent.click(posted);
  expect(screen.queryByRole('checkbox', { name: 'Confirmo o recebimento em espécie' })).toBeNull();
  button('Continuar');
  expect(await screen.findByRole('heading', { name: 'Valores e parcelas' })).toHaveFocus();
  fill('Principal recebido', '1.200,00');
  fill('Encargos manuais', '0,00');
  fill('Total a devolver', '1.200,00');
  terms('361');
  button('Continuar');
  expect(await screen.findByRole('alert')).toHaveTextContent(/1.*360/);
  expect(screen.getByLabelText('Número de parcelas')).toHaveFocus();
  fill('Número de parcelas', '6');
  button('Continuar');
  rate();
  const dialog = await review();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(base);
  expect(createAction).not.toHaveBeenCalled();
  row(dialog, 'Conta de entrada', 'Banco sintético');
  row(dialog, 'Último vencimento', '30/06/2055');
  expect(dialog.getByText(/entrada do empréstimo.*não.*renda/i)).toBeVisible();
  expect(dialog.getByText(/Competência 02\/2055/)).toBeVisible();
  expect(dialog.queryByText(/Parcela 7 de 6/)).toBeNull();
  row(dialog, 'Integrante A', /R\$\s*840,00/);
  row(dialog, 'Integrante B', /R\$\s*360,00/);
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(createAction).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: base,
      reason,
      key: expect.any(String),
    }),
  );
  const receipt = await screen.findByText('Empréstimo registrado.');
  await waitFor(() => expect(receipt).toHaveFocus());
  expect(screen.getByRole('link', { name: 'Ver empréstimo' })).toHaveAttribute(
    'href',
    `/app/compromissos/terceiros/${loanId}?${shell}`,
  );
});

it('pede confirmação explícita só para recebimento manual em espécie pendente', async () => {
  const { previewAction } = setup();
  origin('NEW');
  await findReceipts();
  fireEvent.click(screen.getByRole('radio', { name: cash.description }));
  const confirmation = screen.getByRole('checkbox', { name: 'Confirmo o recebimento em espécie' });
  expect(confirmation).not.toBeChecked();
  button('Continuar');
  expect(await screen.findByRole('alert')).toHaveTextContent(/confirme.*espécie/i);
  expect(confirmation).toHaveFocus();
  fireEvent.click(confirmation);
  button('Continuar');
  fill('Principal recebido', '1.200,00');
  fill('Encargos manuais', '0,00');
  fill('Total a devolver', '1.200,00');
  terms('6');
  button('Continuar');
  rate();
  await review();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith({
    ...base,
    receipt: { kind: 'NEW', transactionId: cash.id, transactionVersion: 3, confirmCash: true },
  });
});

it('no saldo anterior agenda só o remanescente e protege o rascunho na troca de privacidade', async () => {
  const { previewAction, createAction, setHidden } = setup();
  origin('OPENING');
  expect(screen.queryByRole('button', { name: 'Buscar entradas' })).toBeNull();
  fill('Data de referência do saldo', '28/01/2055');
  button('Continuar');
  fill('Saldo remanescente', '1.600,00');
  fill('Parcelas já pagas', '2');
  fill('Valor já pago', '800,00');
  fill('Próximo vencimento', '31/01/2055');
  fill('Parcelas restantes', '4');
  setHidden(true);
  expect(screen.queryByLabelText('Saldo remanescente')).toBeNull();
  expect(screen.queryByText(/R\$\s*(1\.600|800),00/)).toBeNull();
  setHidden(false);
  expect(screen.getByLabelText('Saldo remanescente')).toHaveValue('1.600,00');
  expect(screen.getByLabelText('Parcelas restantes')).toHaveValue(4);
  button('Continuar');
  rate();
  const dialog = await review();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(opening);
  expect(dialog.getByText('Histórico anterior ao sistema')).toBeVisible();
  expect(dialog.getByText('Composição do saldo a confirmar')).toBeVisible();
  row(dialog, 'Saldo a agendar', /R\$\s*1\.600,00/);
  row(dialog, 'Último vencimento', '30/04/2055');
  expect(dialog.getByRole('list', { name: 'Parcelas previstas' }).children).toHaveLength(4);
  expect(dialog.queryByText('Conta de entrada')).toBeNull();
  expect(createAction).not.toHaveBeenCalled();
});

it('confere no passo de valores se o saldo histórico e os pagamentos somam o total conhecido', async () => {
  setup();
  origin('OPENING');
  fill('Data de referência do saldo', '28/01/2055');
  button('Continuar');
  fill('Saldo remanescente', '1.600,00');
  fill('Valor já pago', '800,00');
  fill('Próximo vencimento', '31/01/2055');
  fill('Parcelas restantes', '4');
  fireEvent.click(screen.getByText('Termos originais do contrato'));
  fill('Total original a devolver', '2.300,00');
  button('Continuar');
  expect(await screen.findByRole('alert')).toHaveTextContent(/valor já pago.*saldo.*total/i);
  expect(screen.getByLabelText('Total original a devolver')).toHaveFocus();
  expect(screen.getByLabelText('Saldo remanescente')).toHaveValue('1.600,00');
  fill('Total original a devolver', '2.400,00');
  button('Continuar');
  expect(await screen.findByRole('heading', { name: 'Responsabilidade e revisão' })).toHaveFocus();
});
