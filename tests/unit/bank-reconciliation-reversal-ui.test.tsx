// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { HiddenValues } from '@/components/privacy';
import { BankReconciliationReversal } from '@/app/app/conciliacao/reversoes/[paymentId]/bank-reconciliation-reversal';
import {
  previewBankReconciliationReversal,
  recordBankReconciliationReversal,
} from '@/app/app/conciliacao/reversoes/[paymentId]/actions';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/conciliacao/reversoes/[paymentId]/actions', () => ({
  previewBankReconciliationReversal: vi.fn(),
  recordBankReconciliationReversal: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const paymentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const movementId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const energyId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const internetId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const correlationId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const paymentVersion = 3;
const reason = 'Baixa sintética em obrigação incorreta';
const members: [string, string] = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
];
const energy = {
  obligationId: energyId,
  description: 'Energia sintética',
  cents: '40000',
  hasReport: true,
};
const internet = {
  obligationId: internetId,
  description: 'Internet sintética',
  cents: '40000',
  hasReport: true,
};
const basis = {
  paymentId,
  paymentVersion,
  paidOn: '2070-04-16',
  postingDate: '2070-04-18',
  amountCents: '80000',
  pendingCents: '0',
  members,
  credits: ['40000', '-40000'] as [string, string],
  sourceNeedsReview: false,
  sourcePeriodClosed: false,
  allocations: [energy, internet],
};
const choice = {
  paymentId,
  paymentVersion,
  postingDate: '2070-05-02',
  allocations: [{ obligationId: energyId, cents: '15000' }],
};
const impact = {
  payload: choice,
  paidOn: basis.paidOn,
  previousPostingDate: basis.postingDate,
  sourceNeedsReview: false,
  previousPeriodClosed: false,
  resultPaymentVersion: paymentVersion + 2,
  resultStatus: 'CONFIRMED' as const,
  members,
  amountCents: basis.amountCents,
  pendingBeforeCents: '0',
  pendingAfterCents: '15000',
  creditsBefore: basis.credits,
  creditsAfter: ['32500', '-32500'] as [string, string],
  creditsDelta: ['-7500', '7500'] as [string, string],
  allocations: [
    {
      obligationId: energyId,
      description: energy.description,
      appliedBeforeCents: '40000',
      unappliedCents: '15000',
      appliedAfterCents: '25000',
      remainingCents: '15000',
      reportAction: 'RELEASED' as const,
    },
    {
      obligationId: internetId,
      description: internet.description,
      appliedBeforeCents: '40000',
      unappliedCents: '0',
      appliedAfterCents: '40000',
      remainingCents: '0',
      reportAction: 'RETAINED' as const,
    },
  ],
};
const preview = vi.mocked(previewBankReconciliationReversal);
const record = vi.mocked(recordBankReconciliationReversal);

function success<T>(data: T, version = paymentVersion) {
  return { ok: true as const, data, version, correlationId };
}

function view(hidden = false, sourceNeedsReview = false, sourcePeriodClosed = false) {
  return (
    <HiddenValues.Provider value={hidden}>
      <BankReconciliationReversal
        source={{ ...basis, sourceNeedsReview, sourcePeriodClosed }}
        names={['Integrante A', 'Integrante B']}
        movementHref={`/app/lancamentos/${movementId}?periodo=2070-05`}
        paymentHref={`/app/acerto/pagamentos/${paymentId}?periodo=2070-05`}
      />
    </HiddenValues.Provider>
  );
}

function edit(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function openEditor() {
  return within(screen.getByRole('region', { name: 'Desfazer conciliação bancária' }));
}

function selectEnergy(amount = '150,00') {
  const toggle = screen.getByRole('checkbox', { name: 'Desfazer em Energia sintética' });
  expect(toggle).not.toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: 'Desfazer em Internet sintética' }),
  ).not.toBeChecked();
  fireEvent.click(toggle);
  edit('Valor a desfazer em Energia sintética', amount);
  edit('Data contábil do ajuste', '02/05/2070');
  edit('Justificativa', reason);
}

async function openPreview() {
  const trigger = screen.getByRole('button', { name: 'Prévia da reversão' });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Confirmar reversão de conciliação' }),
  );
  expect(dialog.getByRole('heading', { name: 'Confirmar reversão de conciliação' })).toHaveFocus();
  return { trigger, dialog };
}

function field(scope: ReturnType<typeof within>, label: string, value: string | RegExp) {
  expect(scope.getByText(label).parentElement).toHaveTextContent(value);
}

it('exige seleção explícita e não permite desfazer mais que a alocação selecionada', async () => {
  render(view());
  const editor = openEditor();
  expect(editor.queryByLabelText('Valor a desfazer em Energia sintética')).toBeNull();
  selectEnergy('400,01');
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da reversão' }));
  expect(await editor.findByRole('alert')).toHaveTextContent(/valor alocado/i);
  expect(editor.getByLabelText('Valor a desfazer em Energia sintética')).toHaveFocus();
  expect(preview).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
});

it('exige alocação, data não anterior ao lançamento contábil e justificativa antes da prévia', async () => {
  render(view());
  const editor = openEditor();
  const trigger = editor.getByRole('button', { name: 'Prévia da reversão' });
  fireEvent.click(trigger);
  expect(await editor.findByRole('alert')).toHaveTextContent('Selecione pelo menos uma alocação');
  expect(editor.getByLabelText('Desfazer em Energia sintética')).toHaveFocus();

  selectEnergy();
  edit('Data contábil do ajuste', '16/04/2070');
  fireEvent.click(trigger);
  expect(await editor.findByRole('alert')).toHaveTextContent('lançamento contábil anterior');
  expect(editor.getByLabelText('Data contábil do ajuste')).toHaveFocus();

  edit('Data contábil do ajuste', '02/05/2070');
  edit('Justificativa', ' ');
  fireEvent.click(trigger);
  expect(await editor.findByRole('alert')).toHaveTextContent('Informe uma justificativa');
  expect(editor.getByLabelText('Justificativa')).toHaveFocus();
  expect(preview).not.toHaveBeenCalled();
});

it('reverte R$ 150,00 de uma entre duas alocações, conserva a origem e libera o valor após confirmar', async () => {
  preview.mockResolvedValueOnce(success(impact));
  record.mockResolvedValueOnce(success({ id: paymentId }, paymentVersion + 2));
  render(view());
  openEditor();
  selectEnergy();
  const { dialog } = await openPreview();
  expect(preview).toHaveBeenCalledWith(choice);
  field(dialog, 'Data original do pagamento', '16/04/2070');
  field(dialog, 'Data contábil anterior', '18/04/2070');
  field(dialog, 'Data contábil do ajuste', '02/05/2070');
  field(dialog, 'Excedente devolvido ao movimento', /R\$\s*150,00/);
  expect(dialog.getByText('Informe liberado')).toBeVisible();
  expect(dialog.getByText('Informe mantido')).toBeVisible();
  const rows = dialog.getByRole('list', { name: 'Efeito nas alocações' });
  const reopened = within(within(rows).getByText(energy.description).closest('li')!);
  field(reopened, 'Saldo após reversão', /R\$\s*150,00/);
  const credits = within(dialog.getByRole('region', { name: 'Efeito no acerto' }));
  field(credits, 'Integrante A', /-R\$\s*75,00/);
  expect(record).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: choice,
      preview: impact,
      reason,
      key: expect.any(String),
    }),
  );
  const receipt = await screen.findByText('Reversão registrada.');
  await waitFor(() => expect(receipt).toHaveFocus());
  expect(screen.getByRole('link', { name: 'Ver movimento de caixa' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${movementId}?periodo=2070-05`,
  );
});

it('mantém a data da prova e exige ajuste no aberto quando o mês proposto está fechado', async () => {
  preview
    .mockResolvedValueOnce({
      ok: false,
      code: 'PERIOD_CLOSED',
      message: 'Escolha uma data em competência aberta.',
      correlationId,
    })
    .mockResolvedValueOnce(success({ ...impact, previousPeriodClosed: true }));
  render(view(false, false, true));
  openEditor();
  expect(screen.getByLabelText('Data contábil do ajuste')).toHaveValue('');
  selectEnergy();
  edit('Data contábil do ajuste', '18/04/2070');
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da reversão' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('competência aberta');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
  expect(screen.getByLabelText('Valor a desfazer em Energia sintética')).toHaveValue('150,00');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(record).not.toHaveBeenCalled();
  edit('Data contábil do ajuste', '02/05/2070');
  const { dialog } = await openPreview();
  field(dialog, 'Data original do pagamento', '16/04/2070');
  field(dialog, 'Data contábil anterior', '18/04/2070');
  field(dialog, 'Data contábil do ajuste', '02/05/2070');
  expect(dialog.getByText(/competência anterior fechada/i)).toBeVisible();
});

it('confirma reversão integral com avanço de uma versão e preserva a origem', async () => {
  const total = {
    ...choice,
    allocations: [energy, internet].map(({ obligationId, cents }) => ({ obligationId, cents })),
  };
  const fullImpact = {
    ...impact,
    payload: total,
    resultPaymentVersion: paymentVersion + 1,
    resultStatus: 'REVERSED' as const,
    pendingAfterCents: '80000',
    creditsAfter: ['0', '0'] as [string, string],
    creditsDelta: ['-40000', '40000'] as [string, string],
    allocations: impact.allocations.map((allocation) => ({
      ...allocation,
      unappliedCents: '40000',
      appliedAfterCents: '0',
      remainingCents: '40000',
      reportAction: 'RELEASED' as const,
    })),
  };
  preview.mockResolvedValueOnce(success(fullImpact));
  record.mockResolvedValueOnce(success({ id: paymentId }, paymentVersion + 1));
  render(view());
  openEditor();
  selectEnergy('400,00');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Desfazer em Internet sintética' }));
  edit('Valor a desfazer em Internet sintética', '400,00');
  const { dialog } = await openPreview();
  expect(preview).toHaveBeenCalledWith(total);
  expect(dialog.getByText('Reversão integral')).toBeVisible();
  field(dialog, 'Excedente devolvido ao movimento', /R\$\s*800,00/);
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByText('Reversão registrada.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Ver movimento de caixa' })).toBeVisible();
});

it('expõe revisão do provedor sem disparar reversão ao abrir ou consultar', async () => {
  preview.mockResolvedValueOnce(success({ ...impact, sourceNeedsReview: true }));
  render(view(false, true));
  const editor = openEditor();
  expect(editor.getByText(/movimento em revisão após alteração do provedor/i)).toBeVisible();
  expect(preview).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  selectEnergy();
  const { dialog } = await openPreview();
  expect(dialog.getByText(/movimento em revisão após alteração do provedor/i)).toBeVisible();
  expect(record).not.toHaveBeenCalled();
});

it('mantém seleção, centavos e motivo em conflito de versão e devolve o foco à prévia', async () => {
  preview.mockResolvedValueOnce(success(impact));
  record.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'A conciliação mudou. Atualize os dados.',
    correlationId,
  });
  render(view());
  openEditor();
  selectEnergy();
  const { dialog, trigger } = await openPreview();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('A conciliação mudou.');
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(record).toHaveBeenCalledTimes(1);
  const cancel = dialog.getByRole('button', { name: 'Cancelar' });
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.getByRole('checkbox', { name: 'Desfazer em Energia sintética' })).toBeChecked();
  expect(screen.getByLabelText('Valor a desfazer em Energia sintética')).toHaveValue('150,00');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
});

it('retoma o mesmo comando quando o resultado da confirmação for incerto', async () => {
  preview.mockResolvedValueOnce(success(impact));
  record
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(success({ id: paymentId }, paymentVersion + 2));
  render(view());
  openEditor();
  selectEnergy();
  const { dialog } = await openPreview();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent(/resultado não confirmado/i);
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByText('Reversão registrada.')).toBeVisible();
  expect(record.mock.calls[0][0]).toEqual(record.mock.calls[1][0]);
});

it('oculta o diálogo e os centavos e restaura o rascunho quando os valores voltam', async () => {
  preview.mockResolvedValueOnce(success(impact));
  const { rerender } = render(view());
  openEditor();
  selectEnergy();
  await openPreview();
  rerender(view(true));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByLabelText('Valor a desfazer em Energia sintética')).toBeNull();
  expect(screen.queryByText(/R\$\s*(400|150),00/)).toBeNull();
  expect(record).not.toHaveBeenCalled();
  rerender(view());
  expect(screen.getByLabelText('Valor a desfazer em Energia sintética')).toHaveValue('150,00');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
});
