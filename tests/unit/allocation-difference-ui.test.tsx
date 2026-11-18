// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { AllocationDifference } from '@/app/app/conciliacao/[obligationId]/diferenca/[paymentId]/allocation-difference';
import {
  previewAllocationDifference,
  saveAllocationDifference,
} from '@/app/app/conciliacao/[obligationId]/diferenca/[paymentId]/actions';
import { HiddenValues } from '@/components/privacy';
import type {
  BankDifference,
  BankDifferencePayload,
  BankDifferencePreview,
} from '@/domain/bank-difference';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/conciliacao/[obligationId]/diferenca/[paymentId]/actions', () => ({
  previewAllocationDifference: vi.fn(),
  saveAllocationDifference: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const obligationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const paymentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const recurrenceId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const transactionId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const members = [
  { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Integrante A' },
  { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Integrante B' },
] as const;
const preview = vi.mocked(previewAllocationDifference);
const save = vi.mocked(saveAllocationDifference);
const reason = 'Conferência de extrato sintético';
const financing: BankDifference = {
  obligationId,
  obligationVersion: 3,
  paymentId,
  paymentVersion: 2,
  explanationVersion: 0,
  description: 'Financiamento sintético',
  period: '2070-04-01',
  members: [members[0].id, members[1].id],
  originalCents: '250000',
  regularCents: '250000',
  adjustedDueCents: '250000',
  confirmedCents: '250000',
  pendingMovementCents: '18000',
  remainingCents: '0',
  differenceCents: '0',
  unexplainedCents: '0',
  avoidableCents: '0',
  status: 'UNEXPLAINED',
  recurrence: { id: recurrenceId, version: 4, nextPeriod: '2070-05-01' },
};
const internet: BankDifference = {
  ...financing,
  description: 'Internet sintética',
  originalCents: '12000',
  regularCents: '12000',
  adjustedDueCents: '12000',
  confirmedCents: '11500',
  pendingMovementCents: '0',
  remainingCents: '500',
  differenceCents: '-500',
  unexplainedCents: '-500',
  recurrence: null,
};
const base: BankDifferencePayload = {
  paymentId,
  paymentVersion: 2,
  obligationId,
  obligationVersion: 3,
  explanationVersion: 0,
  decision: 'EXPLAIN',
  regularCents: null,
  future: null,
  adjustments: [],
  applyPendingCents: '0',
  settle: false,
};
const discount: BankDifferencePayload['adjustments'][number] = {
  kind: 'DISCOUNT',
  signedCents: '-500',
  policy: { mode: 'MATCH_REGULAR' },
  avoidable: false,
  reason: 'Desconto indicado no comprovante sintético',
  categoryId: null,
};
const explainedInternet: BankDifferencePreview = {
  payload: { ...base, settle: true, adjustments: [discount] },
  before: internet,
  after: {
    ...internet,
    adjustedDueCents: '11500',
    remainingCents: '0',
    unexplainedCents: '0',
    status: 'COMPLETE',
  },
  adjustments: [{ ...discount, shares: ['-250', '-250'] }],
  future: null,
  newPayment: null,
};

function view(difference: BankDifference, hidden = false) {
  return (
    <HiddenValues.Provider value={hidden}>
      <AllocationDifference
        difference={difference}
        members={members}
        categories={[]}
        futureCustomAmounts={false}
        paymentHref={`/app/acerto/pagamentos/${paymentId}?periodo=2070-04`}
      />
    </HiddenValues.Provider>
  );
}

function begin() {
  fireEvent.click(screen.getByRole('button', { name: 'Explicar diferença' }));
}

function edit(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function addAdjustment(kind: string, amount: string, policy: string, reason: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar ajuste' }));
  expect(screen.getByLabelText('Tipo de ajuste')).toHaveValue('');
  edit('Tipo de ajuste', kind);
  edit('Valor do ajuste', amount);
  edit('Rateio do ajuste', policy);
  edit('Justificativa do ajuste', reason);
}

function success<T>(data: T) {
  return { ok: true as const, data, version: 2, correlationId: crypto.randomUUID() };
}

async function openPreview() {
  const trigger = screen.getByRole('button', { name: 'Prévia da diferença' });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Confirmar explicação da diferença' }),
  );
  expect(dialog.getByRole('heading', { name: 'Confirmar explicação da diferença' })).toHaveFocus();
  return { dialog, trigger };
}

function expectValue(scope: ReturnType<typeof within>, label: string, value: RegExp) {
  expect(scope.getByText(label).parentElement).toHaveTextContent(value);
}

it.each([
  {
    mode: 'MATCH_REGULAR' as const,
    shares: ['3850', '1650'] as [string, string],
    financed: ['187600', '80400'] as [string, string],
    amountA: /R\$\s*1\.876,00/,
    amountB: /R\$\s*804,00/,
  },
  {
    mode: 'PERSONAL_A' as const,
    shares: ['5500', '0'] as [string, string],
    financed: ['189250', '78750'] as [string, string],
    amountA: /R\$\s*1\.892,50/,
    amountB: /R\$\s*787,50/,
  },
])(
  'E02: preserva o regular e mostra os encargos com rateio $mode',
  async ({ mode, shares, financed, amountA, amountB }) => {
    const adjustment = {
      kind: 'LATE_FEE' as const,
      signedCents: '5500',
      policy: { mode },
      avoidable: true,
      reason: 'Multa indicada no documento',
      categoryId: null,
    };
    const payload: BankDifferencePayload = {
      ...base,
      regularCents: '262500',
      future: { period: '2070-05-01', version: 4, customAmounts: null },
      adjustments: [adjustment],
      applyPendingCents: '18000',
      settle: true,
    };
    const scenario: BankDifferencePreview = {
      payload,
      before: financing,
      after: {
        ...financing,
        regularCents: '262500',
        adjustedDueCents: '268000',
        confirmedCents: '268000',
        pendingMovementCents: '0',
        differenceCents: '5500',
        avoidableCents: '5500',
        status: 'COMPLETE',
      },
      adjustments: [
        {
          kind: adjustment.kind,
          signedCents: '5500',
          shares,
          avoidable: true,
          reason: adjustment.reason,
        },
      ],
      future: {
        payload: {
          id: recurrenceId,
          kind: 'AMOUNT',
          period: '2070-05-01',
          cents: '262500',
          customAmounts: null,
        },
        version: 4,
        currentRegularCents: '250000',
        until: null,
        occurrences: [],
      },
      newPayment: {
        transactionId,
        transactionVersion: 3,
        paymentId,
        paymentVersion: 2,
        paidOn: '2070-04-04',
        amountCents: '268000',
        members: financing.members,
        contributions: ['268000', '0'],
        pendingCents: '0',
        pendingContributions: ['0', '0'],
        credits: [financed[1], `-${financed[1]}`],
        proofStamp: 'f'.repeat(64),
        allocations: [
          {
            obligationId,
            obligationVersion: 3,
            description: financing.description,
            openBeforeCents: '268000',
            openAfterCents: '0',
            cents: '268000',
            financed,
            report: null,
          },
        ],
      },
    };
    preview.mockResolvedValueOnce(success(scenario));
    render(view(financing));
    const panel = within(screen.getByRole('region', { name: 'Diferença da alocação' }));
    expectValue(panel, 'Previsto originalmente', /R\$\s*2\.500,00/);
    expectValue(panel, 'Excedente sem alocação', /R\$\s*180,00/);
    begin();
    edit('Novo valor regular', '2.625,00');
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Aplicar reajuste às próximas ocorrências' }),
    );
    expect(screen.getByLabelText('Vigência do reajuste')).toHaveValue('05/2070');
    addAdjustment('LATE_FEE', '55,00', mode, adjustment.reason);
    const avoidable = screen.getByRole('checkbox', { name: 'Considerar custo evitável' });
    expect(avoidable).not.toBeChecked();
    fireEvent.click(avoidable);
    edit('Valor do excedente a aplicar', '180,00');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Solicitar baixa integral' }));
    edit('Justificativa', reason);
    const { dialog } = await openPreview();
    expect(preview).toHaveBeenCalledWith(payload);
    expectValue(dialog, 'Devido ajustado', /R\$\s*2\.680,00/);
    expectValue(dialog, 'Próximo valor regular', /R\$\s*2\.625,00/);
    expectValue(dialog, 'Custo evitável', /R\$\s*55,00/);
    expectValue(dialog, 'Excedente aplicado nesta operação', /R\$\s*180,00/);
    expectValue(dialog, 'Saldo restante', /R\$\s*0,00/);
    expectValue(dialog, 'Diferença a explicar', /R\$\s*0,00/);
    expect(dialog.getByText(amountA)).toBeVisible();
    expect(
      dialog.getAllByText(amountB).some((element) => element.textContent?.includes('R$')),
    ).toBe(true);
    expect(save).not.toHaveBeenCalled();
  },
);

it('E03: conserva saldo de R$ 5,00 até o desconto explícito e mostra quitação na prévia', async () => {
  preview.mockResolvedValueOnce(success(explainedInternet));
  render(view(internet));
  const panel = within(screen.getByRole('region', { name: 'Diferença da alocação' }));
  expectValue(panel, 'Saldo restante', /R\$\s*5,00/);
  expectValue(panel, 'Diferença a explicar', /-R\$\s*5,00/);
  begin();
  addAdjustment('DISCOUNT', '5,00', 'MATCH_REGULAR', discount.reason);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Solicitar baixa integral' }));
  edit('Justificativa', reason);
  const { dialog } = await openPreview();
  expect(preview).toHaveBeenCalledWith(explainedInternet.payload);
  expectValue(dialog, 'Devido ajustado', /R\$\s*115,00/);
  expectValue(dialog, 'Saldo restante', /R\$\s*0,00/);
  expectValue(dialog, 'Diferença a explicar', /R\$\s*0,00/);
  expect(save).not.toHaveBeenCalled();
});

it('A esclarecer conserva saldo e diferença sem ajuste e sem baixa', async () => {
  const payload: BankDifferencePayload = { ...base, decision: 'NEEDS_REVIEW' };
  preview.mockResolvedValueOnce(
    success({
      payload,
      before: internet,
      after: internet,
      adjustments: [],
      future: null,
      newPayment: null,
    }),
  );
  render(view(internet));
  begin();
  addAdjustment('DISCOUNT', '5,00', 'MATCH_REGULAR', discount.reason);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Solicitar baixa integral' }));
  edit('Tratamento da diferença', 'NEEDS_REVIEW');
  edit('Justificativa', reason);
  const { dialog } = await openPreview();
  expect(dialog.getByText('A esclarecer')).toBeVisible();
  expectValue(dialog, 'Saldo restante', /R\$\s*5,00/);
  expectValue(dialog, 'Diferença a explicar', /-R\$\s*5,00/);
  expect(preview).toHaveBeenCalledWith(payload);
});

it('bloqueia um ajuste sem motivo e preserva o rascunho ao ocultar valores', async () => {
  const { rerender } = render(view(financing));
  begin();
  addAdjustment('LATE_FEE', '55,00', 'PERSONAL_A', '');
  edit('Justificativa', reason);
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da diferença' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/justificativa/i);
  expect(preview).not.toHaveBeenCalled();
  rerender(view(financing, true));
  expect(screen.queryByLabelText('Valor do ajuste')).toBeNull();
  expect(screen.queryByText(/R\$\s*2\.500,00/)).toBeNull();
  rerender(view(financing));
  expect(screen.getByLabelText('Valor do ajuste')).toHaveValue('55,00');
  expect(screen.getByLabelText('Rateio do ajuste')).toHaveValue('PERSONAL_A');
});

it('pede nova prévia e conserva o rascunho em conflito de versão', async () => {
  preview.mockResolvedValueOnce(success(explainedInternet));
  save.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'A alocação mudou. Confira uma nova prévia.',
    correlationId: crypto.randomUUID(),
  });
  render(view(internet));
  begin();
  addAdjustment('DISCOUNT', '5,00', 'MATCH_REGULAR', discount.reason);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Solicitar baixa integral' }));
  edit('Justificativa', reason);
  const { dialog, trigger } = await openPreview();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('A alocação mudou');
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(save).toHaveBeenCalledTimes(1);
  const cancel = dialog.getByRole('button', { name: 'Cancelar' });
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.getByLabelText('Valor do ajuste')).toHaveValue('5,00');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
});
