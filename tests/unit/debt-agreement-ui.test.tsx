// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DebtAgreementEditor } from '@/app/app/compromissos/terceiros/acordos/[id]/debt-agreement-editor';
import { HiddenValues } from '@/components/privacy';
import { installmentDates } from '@/domain/dates/calendar';
import type {
  DebtAgreement,
  DebtAgreementPayload,
  DebtAgreementPreview,
} from '@/domain/debt-agreement';

const id = (value: string) => '00000000-0000-4000-8000-' + value.padStart(12, '0');
const debtId = id('1');
const members: [string, string] = [id('2'), id('3')];
const names: [string, string] = ['Integrante A', 'Integrante B'];
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const correlationId = id('4');
const debt: DebtAgreement = {
  id: debtId,
  version: 1,
  kind: 'THIRD_PARTY_CARD',
  description: 'Compra sintética',
  members,
  openCents: '160000',
  paidCents: '80000',
  nextDueDate: '2070-06-10',
};
const reason = 'Novo acordo sintético após duas parcelas pagas';
const scope = { debtId, debtVersion: 1, adjustmentDate: '2070-05-12' };
const renegotiate: DebtAgreementPayload = {
  ...scope,
  action: 'RENEGOTIATE',
  firstDueDate: '2070-07-31',
  installmentCount: 4,
  chargesCents: '5000',
  discountCents: '0',
};
const replaced = installmentDates('2070-06-10', 4).map((dueDate, index) => ({
  obligationId: id(String(index + 10)),
  version: 1,
  dueDate,
  paidCents: '0',
  openCents: '40000',
  shares: ['28000', '12000'] as [string, string],
}));
const schedule = installmentDates('2070-07-31', 4).map((dueDate, index) => ({
  sequence: index + 1,
  period: dueDate.slice(0, 7) + '-01',
  dueDate,
  totalCents: '41250',
  shares: ['28875', '12375'] as [string, string],
  components: [
    {
      kind: 'TRANSFERRED_BALANCE' as const,
      signedCents: '40000',
      shares: ['28000', '12000'] as [string, string],
    },
    { kind: 'CHARGE' as const, signedCents: '1250', shares: ['875', '375'] as [string, string] },
  ],
}));
function previewOf(payload: DebtAgreementPayload): DebtAgreementPreview {
  const changesCalendar = payload.action === 'RENEGOTIATE';
  return {
    payload,
    kind: debt.kind,
    description: debt.description,
    members,
    paidCents: '80000',
    previousOpenCents: '160000',
    nextOpenCents: changesCalendar ? '165000' : '0',
    previousShares: ['112000', '48000'],
    nextShares: changesCalendar ? ['115500', '49500'] : ['0', '0'],
    replaced,
    installments: changesCalendar ? schedule : [],
  };
}
const shell = 'periodo=2070-05&perspectiva=casal';

function setup(source = debt) {
  const previewAction = vi.fn(async (payload: DebtAgreementPayload) => ({
    ok: true as const,
    data: { ...previewOf(payload), kind: source.kind, paidCents: source.paidCents },
    version: 1,
    correlationId,
  }));
  const recordAction = vi.fn().mockResolvedValue({
    ok: true,
    data: { id: debtId },
    version: 2,
    correlationId,
  });
  const renderEditor = (hidden = false) => (
    <HiddenValues.Provider value={hidden}>
      <DebtAgreementEditor
        source={source}
        names={names}
        debtHref={`/app/compromissos/terceiros/cartoes/${debtId}?${shell}`}
        previewAction={previewAction}
        recordAction={recordAction}
      />
    </HiddenValues.Provider>
  );
  const view = render(renderEditor());
  return {
    previewAction,
    recordAction,
    hideValues: (hidden: boolean) => view.rerender(renderEditor(hidden)),
  };
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function fillRenegotiation() {
  fill('Ação do acordo', 'RENEGOTIATE');
  fill('Data do ajuste', '12/05/2070');
  fill('Primeiro vencimento do novo acordo', '31/07/2070');
  fill('Número de parcelas', '4');
  fill('Acréscimo do acordo', '50,00');
  fill('Desconto do acordo', '0,00');
  fill('Justificativa', reason);
}
async function review() {
  click('Prévia do acordo');
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Confirmar alteração do acordo' }),
  );
  expect(dialog.getByRole('heading', { name: 'Confirmar alteração do acordo' })).toHaveFocus();
  return dialog;
}
function fact(scope: ReturnType<typeof within>, label: string, expected: string | RegExp) {
  expect(scope.getByText(label).parentElement).toHaveTextContent(expected);
}

afterEach(cleanup);

it('CT-33: renegocia apenas o saldo ainda aberto e retoma a mesma confirmação após resposta incerta', async () => {
  const { previewAction, recordAction, hideValues } = setup();
  recordAction
    .mockReset()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      ok: true,
      data: { id: debtId },
      version: 2,
      correlationId,
    });
  fillRenegotiation();
  hideValues(true);
  expect(screen.queryByLabelText('Acréscimo do acordo')).toBeNull();
  expect(screen.queryByText(/R\$\s*1\.600,00/)).toBeNull();
  hideValues(false);
  expect(screen.getByLabelText('Acréscimo do acordo')).toHaveValue('50,00');
  const dialog = await review();
  fact(dialog, 'Pagamentos registrados no app', /R\$\s*800,00/);
  fact(dialog, 'Saldo anterior', /R\$\s*1\.600,00/);
  fact(dialog, 'Novo saldo', /R\$\s*1\.650,00/);
  fact(dialog, 'Acréscimo do acordo', /R\$\s*50,00/);
  expect(dialog.getByRole('list', { name: 'Parcelas substituídas' }).children).toHaveLength(4);
  expect(dialog.getByRole('list', { name: 'Novo calendário' }).children).toHaveLength(4);
  fact(dialog, 'Último vencimento do novo acordo', '31/10/2070');
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(renegotiate);
  expect(recordAction).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent(/resultado não confirmado/i);
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(recordAction.mock.calls[0][0]).toEqual(recordAction.mock.calls[1][0]);
  expect(recordAction).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: renegotiate,
      preview: previewOf(renegotiate),
      version: 1,
      reason,
      key: expect.any(String),
    }),
  );
  const receipt = await screen.findByText('Acordo registrado.');
  await waitFor(() => expect(receipt).toHaveFocus());
  expect(screen.getByRole('link', { name: 'Ver dívida' })).toHaveAttribute(
    'href',
    `/app/compromissos/terceiros/cartoes/${debtId}?${shell}`,
  );
});

it.each([
  ['FORGIVE', 'Perdão do saldo'],
  ['CANCEL', 'Cancelamento do saldo'],
] as const)(
  'exige escolha explícita e conserva %s como encerramento próprio',
  async (action, label) => {
    const { previewAction, recordAction } = setup();
    const select = screen.getByLabelText('Ação do acordo');
    expect(select).toHaveValue('');
    click('Prévia do acordo');
    expect(await screen.findByRole('alert')).toHaveTextContent(/escolha uma ação/i);
    expect(select).toHaveFocus();
    expect(previewAction).not.toHaveBeenCalled();
    fill('Ação do acordo', action);
    fill('Data do ajuste', '12/05/2070');
    fill('Justificativa', reason);
    expect(screen.queryByLabelText('Primeiro vencimento do novo acordo')).toBeNull();
    const dialog = await review();
    expect(dialog.getByText(label)).toBeVisible();
    fact(dialog, 'Novo saldo', /R\$\s*0,00/);
    fact(dialog, 'Pagamentos registrados no app', /R\$\s*800,00/);
    expect(dialog.queryByRole('list', { name: 'Novo calendário' })).toBeNull();
    expect(previewAction).toHaveBeenCalledExactlyOnceWith({ ...scope, action });
    expect(recordAction).not.toHaveBeenCalled();
  },
);

it('rejeita novo calendário com mais de 360 parcelas com foco no campo', async () => {
  const { previewAction } = setup();
  fillRenegotiation();
  fill('Número de parcelas', '361');
  click('Prévia do acordo');
  expect(await screen.findByRole('alert')).toHaveTextContent(/1.*360/);
  expect(screen.getByLabelText('Número de parcelas')).toHaveFocus();
  expect(previewAction).not.toHaveBeenCalled();
});

it('distingue pagamentos registrados no app no saldo anterior, na prévia e no recibo', async () => {
  setup({ ...debt, kind: 'CASH_LOAN', paidCents: '0' });
  const editor = within(screen.getByRole('region', { name: 'Alterar acordo' }));
  const registered = 'Pagamentos registrados no app';
  fact(editor, registered, /R\$\s*0,00/);
  fill('Ação do acordo', 'FORGIVE');
  fill('Data do ajuste', '12/05/2070');
  fill('Justificativa', reason);
  const dialog = await review();
  fact(dialog, registered, /R\$\s*0,00/);
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByText('Acordo registrado.')).toBeVisible();
  fact(editor, registered, /R\$\s*0,00/);
});
