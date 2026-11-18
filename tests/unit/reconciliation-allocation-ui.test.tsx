// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ReconciliationCandidates } from '@/app/app/conciliacao/[obligationId]/reconciliation-candidates';
import {
  confirmReconciliationAllocation,
  listAllocationTargets,
  previewReconciliationAllocation,
} from '@/app/app/conciliacao/actions';
import type { BankReconciliationPreview } from '@/domain/bank-reconciliation';
import type { Candidates } from '@/domain/payment-match';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/conciliacao/actions', () => ({
  previewPaymentMatchEvidence: vi.fn(),
  approvePaymentMatchEvidence: vi.fn(),
  previewReconciliationAllocation: vi.fn(),
  confirmReconciliationAllocation: vi.fn(),
  listAllocationTargets: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const commitmentId = '11111111-1111-4111-8111-111111111111';
const secondId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const movementId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const paymentId = '33333333-3333-4333-8333-333333333333';
const occurrenceId = '44444444-4444-4444-8444-444444444444';
const accountId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const period = '2070-04-01';
const names = ['Integrante A', 'Integrante B'] as const;
const members = [
  { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: names[0] },
  { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: names[1] },
] as const;
const current = {
  id,
  commitmentId,
  version: 3,
  description: 'Energia sintética',
  dueDate: '2070-04-14',
  openCents: '40000',
  expectedAccountId: accountId,
  status: 'OPEN' as const,
  reported: null,
};
const second = {
  ...current,
  id: secondId,
  commitmentId: '22222222-2222-4222-8222-222222222222',
  version: 2,
  description: 'Internet sintética',
  dueDate: '2070-05-20',
  reported: { paidOn: '2070-05-19', cents: '40100', version: 3 },
};

function screenFor(
  cents: string,
  availableCents = cents,
  lockedContributions: [string, string] | null = null,
  obligation: Candidates['obligation'] = current,
  candidate: Partial<Candidates['rows'][number]> = {},
) {
  const difference = BigInt(availableCents) - BigInt(obligation.openCents);
  return (
    <ReconciliationCandidates
      obligation={obligation}
      suggestions={[
        {
          id: movementId,
          version: 5,
          date: '2070-04-16',
          description: 'Saída sintética',
          accountId,
          accountName: 'Conta sintética',
          cents,
          availableCents,
          lockedContributions,
          blockedReason: null,
          score: 80,
          dateDistance: 2,
          amountDistance: (difference < 0n ? -difference : difference).toString(),
          tied: false,
          factors: [
            { kind: 'REFERENCE', points: 40 },
            { kind: 'BENEFICIARY', points: 30 },
            { kind: 'DATE_NEAR', points: 10 },
          ],
          evidenceKinds: [],
          ...candidate,
        },
      ]}
      searchResults={null}
      shell="periodo=2070-04"
      allocation={{ period, members }}
    />
  );
}

function start(
  cents: string,
  availableCents = cents,
  lockedContributions: [string, string] | null = null,
) {
  render(screenFor(cents, availableCents, lockedContributions));
  const movement = screen.getByRole('radio', { name: /Saída sintética/ });
  expect(movement).not.toBeChecked();
  expect(screen.queryByRole('region', { name: 'Alocar pagamento' })).toBeNull();
  fireEvent.click(movement);
  return within(screen.getByRole('region', { name: 'Alocar pagamento' }));
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function addSecond() {
  vi.mocked(listAllocationTargets).mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: crypto.randomUUID(),
    data: { page: 1, pageSize: 20, total: 1, rows: [second] },
  });
  fill('Competência das obrigações', '05/2070');
  fireEvent.click(screen.getByRole('button', { name: 'Buscar obrigações' }));
  await screen.findByRole('option', { name: /Internet sintética/ });
  expect(listAllocationTargets).toHaveBeenCalledWith({ period: '2070-05-01', page: 1 });
  fill('Obrigações da competência', secondId);
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar obrigação' }));
}

function fillContributions(first: string, second: string) {
  fill(`Contribuição de ${names[0]}`, first);
  fill(`Contribuição de ${names[1]}`, second);
  fill('Justificativa', 'Conciliação de pagamento sintético');
}

const preview = vi.mocked(previewReconciliationAllocation);
const confirm = vi.mocked(confirmReconciliationAllocation);
const reason = 'Conciliação de pagamento sintético';
const primaryRow: BankReconciliationPreview['allocations'][number] = {
  obligationId: id,
  obligationVersion: 3,
  description: current.description,
  openBeforeCents: '40000',
  cents: '25000',
  openAfterCents: '15000',
  financed: ['12500', '12500'],
  report: null,
};
const exactRows: BankReconciliationPreview['allocations'] = [
  { ...primaryRow, cents: '40000', openAfterCents: '0', financed: ['20000', '20000'] },
  {
    ...primaryRow,
    obligationId: secondId,
    obligationVersion: 2,
    description: second.description,
    cents: '40000',
    openAfterCents: '0',
    financed: ['20000', '20000'],
  },
];
const partial: BankReconciliationPreview = {
  transactionId: movementId,
  transactionVersion: 5,
  paymentId: null,
  paymentVersion: 0,
  paidOn: '2070-04-16',
  amountCents: '25000',
  members: [members[0].id, members[1].id],
  contributions: ['25000', '0'],
  pendingCents: '0',
  pendingContributions: ['0', '0'],
  credits: ['12500', '-12500'],
  allocations: [primaryRow],
  proofStamp: 'f'.repeat(64),
};

async function openPreview() {
  const trigger = screen.getByRole('button', { name: 'Prévia da conciliação' });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Confirmar conciliação' });
  expect(within(dialog).getByRole('heading', { name: 'Confirmar conciliação' })).toHaveFocus();
  return { dialog: within(dialog), trigger };
}

it('exige confirmação explícita para promover pagamento manual em espécie e preserva valores em conflito', async () => {
  const source: Partial<Candidates['rows'][number]> = {
    accountType: 'CASH',
    requiresCashConfirmation: true,
    evidenceKinds: ['REFERENCE'],
  };
  const target = { ...current, targetKind: 'THIRD_PARTY_CARD' as const };
  const view = render(screenFor('25000', '25000', null, target, source));
  const movement = screen.getByRole('radio', { name: /Saída sintética/ });
  expect(movement).toBeEnabled();
  fireEvent.click(movement);
  expect(screen.queryByRole('region', { name: 'Evidência da correspondência' })).toBeNull();
  const cash = screen.getByRole('checkbox', { name: 'Confirmo o pagamento em espécie' });
  expect(cash).not.toBeChecked();
  fill('Valor aplicado em Energia sintética', '250,00');
  fillContributions('250,00', '0,00');
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da conciliação' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Confirme o pagamento em espécie');
  expect(cash).toHaveFocus();
  expect(preview).not.toHaveBeenCalled();
  fireEvent.click(cash);
  const snapshot: BankReconciliationPreview = {
    ...partial,
    accountType: 'CASH',
    confirmCash: true,
  };
  preview.mockResolvedValueOnce({
    ok: true,
    data: snapshot,
    version: 1,
    correlationId: crypto.randomUUID(),
  });
  confirm.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'O movimento mudou.',
    correlationId: crypto.randomUUID(),
  });
  const { dialog, trigger } = await openPreview();
  expect(preview).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ confirmCash: true, transactionVersion: 5 }),
  );
  expect(dialog.getByText('Pagamento em espécie')).toBeVisible();
  expect(dialog.getByText('O movimento em espécie será confirmado.')).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('O movimento mudou.');
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(confirm).toHaveBeenCalledTimes(1);
  const cancel = dialog.getByRole('button', { name: 'Cancelar' });
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  await waitFor(() => expect(trigger).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar dados da conciliação' }));
  view.rerender(screenFor('25000', '25000', null, target, { ...source, version: 6 }));
  fireEvent.click(screen.getByRole('radio', { name: /Saída sintética/ }));
  expect(
    screen.getByRole('checkbox', { name: 'Confirmo o pagamento em espécie' }),
  ).not.toBeChecked();
  expect(screen.getByLabelText('Valor aplicado em Energia sintética')).toHaveValue('250,00');
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveValue('250,00');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
});

it('mantém movimento bancário pendente bloqueado para parcela de terceiro', () => {
  const obligation = { ...current, targetKind: 'CASH_LOAN' as const };
  render(screenFor('25000', '25000', null, obligation, { blockedReason: 'NOT_POSTED' }));
  const movement = screen.getByRole('radio', { name: /Saída sintética/ });
  expect(movement).toBeDisabled();
  expect(movement).toHaveAccessibleDescription('Movimento bancário pendente');
  expect(screen.queryByRole('checkbox', { name: 'Confirmo o pagamento em espécie' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Alocar pagamento' })).toBeNull();
});

it.each([{ debtOnly: true as const }, {}])(
  'busca somente alvos compatíveis com a origem $debtOnly e foca o seletor de resultados',
  async ({ debtOnly }) => {
    const obligation = { ...current, targetKind: 'CASH_LOAN' as const };
    const debt = {
      ...second,
      id: 'abababab-abab-4aba-8aba-abababababab',
      description: 'Parcela de empréstimo sintético',
      targetKind: 'CASH_LOAN' as const,
    };
    vi.mocked(listAllocationTargets).mockImplementationOnce(async (input) => {
      const filtered = !!(
        input &&
        typeof input === 'object' &&
        'debtOnly' in input &&
        input.debtOnly
      );
      const rows = filtered ? [debt] : [debt, second];
      return {
        ok: true,
        version: 1,
        correlationId: crypto.randomUUID(),
        data: { page: 1, pageSize: 20, total: rows.length, rows },
      };
    });
    render(screenFor('25000', '25000', null, obligation, { debtOnly }));
    fireEvent.click(screen.getByRole('radio', { name: /Saída sintética/ }));
    fill('Competência das obrigações', '05/2070');
    fireEvent.click(screen.getByRole('button', { name: 'Buscar obrigações' }));
    expect(
      await screen.findByRole('option', { name: /Parcela de empréstimo sintético/ }),
    ).toBeVisible();
    expect(listAllocationTargets).toHaveBeenCalledExactlyOnceWith({
      period: '2070-05-01',
      page: 1,
      ...(debtOnly && { debtOnly }),
    });
    expect(screen.queryByRole('option', { name: /Internet sintética/ }) !== null).toBe(!debtOnly);
    await waitFor(() => expect(screen.getByLabelText('Obrigações da competência')).toHaveFocus());
  },
);

it('aplica só R$ 100,00 do movimento de R$ 900,00 sem reeditar as contribuições registradas', async () => {
  const recorded: [string, string] = ['60000', '30000'];
  preview.mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: crypto.randomUUID(),
    data: {
      ...partial,
      paymentId,
      paymentVersion: 2,
      amountCents: '90000',
      contributions: recorded,
      credits: ['15000', '-15000'],
      allocations: [
        { ...exactRows[1], cents: '80000', openBeforeCents: '80000', financed: ['40000', '40000'] },
        { ...primaryRow, cents: '10000', openAfterCents: '30000', financed: ['5000', '5000'] },
      ],
    },
  });
  const editor = start('90000', '10000', recorded);
  expect(editor.getByText('Contribuições registradas neste pagamento')).toBeVisible();
  const first = screen.getByLabelText('Contribuição de Integrante A');
  const secondMember = screen.getByLabelText('Contribuição de Integrante B');
  expect(first).toHaveValue('600,00');
  expect(secondMember).toHaveValue('300,00');
  expect(first).toHaveAttribute('readonly');
  expect(secondMember).toHaveAttribute('readonly');
  expect(first).toBeEnabled();
  fill('Valor aplicado em Energia sintética', '100,01');
  fill('Justificativa', reason);
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da conciliação' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('excede o valor disponível');
  expect(preview).not.toHaveBeenCalled();
  fill('Valor aplicado em Energia sintética', '100,00');
  await openPreview();
  expect(preview).toHaveBeenCalledWith({
    transactionId: movementId,
    transactionVersion: 5,
    contributions: recorded,
    allocations: [{ obligationId: id, obligationVersion: 3, cents: '10000', reportVersion: null }],
  });
});

it('exige adoção explícita quando as contribuições registradas mudam na atualização', () => {
  const { rerender } = render(screenFor('90000', '10000', ['60000', '30000']));
  fireEvent.click(screen.getByRole('radio', { name: /Saída sintética/ }));
  fill('Valor aplicado em Energia sintética', '100,00');
  fill('Justificativa', reason);
  rerender(screenFor('90000', '10000', ['65000', '25000']));
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveValue('600,00');
  expect(screen.getByRole('button', { name: 'Prévia da conciliação' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Usar contribuições atualizadas' }));
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveValue('650,00');
  expect(screen.getByLabelText('Contribuição de Integrante B')).toHaveValue('250,00');
  expect(screen.getByLabelText('Valor aplicado em Energia sintética')).toHaveValue('100,00');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
  expect(screen.getByRole('button', { name: 'Prévia da conciliação' })).toBeEnabled();
});

it('identifica alocação anterior mantida e exibe saldo só para a escolha atual', async () => {
  preview.mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: crypto.randomUUID(),
    data: {
      ...partial,
      paymentId,
      paymentVersion: 2,
      postingDate: '2070-05-02',
      amountCents: '90000',
      contributions: ['90000', '0'],
      pendingCents: '25000',
      pendingContributions: ['25000', '0'],
      credits: ['32500', '-32500'],
      allocations: [
        {
          ...primaryRow,
          obligationId: secondId,
          obligationVersion: 2,
          description: second.description,
        },
        exactRows[0],
      ],
    },
  });
  start('90000', '65000');
  fill('Valor aplicado em Energia sintética', '400,00');
  fillContributions('900,00', '0,00');
  const { dialog } = await openPreview();
  expect(dialog.getByText('Data contábil da aplicação')).toBeVisible();
  expect(dialog.getByText('02/05/2070')).toBeVisible();
  expect(preview).toHaveBeenCalledWith(
    expect.objectContaining({
      allocations: [
        { obligationId: id, obligationVersion: 3, cents: '40000', reportVersion: null },
      ],
    }),
  );
  const retained = within(dialog.getByRole('heading', { name: second.description }).closest('li')!);
  expect(retained.getByText('Alocação mantida')).toBeVisible();
  expect(retained.queryByText('Saldo anterior')).toBeNull();
  expect(retained.queryByText('Saldo restante')).toBeNull();
  expect(retained.queryByText(/R\$\s*150,00/)).toBeNull();
  const requested = within(
    dialog.getByRole('heading', { name: current.description }).closest('li')!,
  );
  expect(requested.getByText('Saldo restante').parentElement).toHaveTextContent(/R\$\s*0,00/);
});

it('mostra os valores desta operação ao reaplicar excedente na mesma obrigação', async () => {
  const recorded: [string, string] = ['35000', '0'];
  preview.mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: crypto.randomUUID(),
    data: {
      ...partial,
      paymentId,
      paymentVersion: 2,
      amountCents: '35000',
      contributions: recorded,
      pendingCents: '9000',
      pendingContributions: ['9000', '0'],
      credits: ['13000', '-13000'],
      allocations: [
        {
          ...primaryRow,
          openBeforeCents: '30000',
          cents: '26000',
          openAfterCents: '4000',
          financed: ['13000', '13000'],
        },
      ],
    },
  });
  render(screenFor('35000', '10000', recorded, { ...current, openCents: '5000' }));
  fireEvent.click(screen.getByRole('radio', { name: /Saída sintética/ }));
  fill('Valor aplicado em Energia sintética', '10,00');
  fill('Justificativa', reason);
  const { dialog } = await openPreview();
  const row = within(dialog.getByRole('heading', { name: current.description }).closest('li')!);
  expect(row.getByText('Saldo anterior').parentElement).toHaveTextContent(/R\$\s*50,00/);
  expect(row.getByText('Valor aplicado').parentElement).toHaveTextContent(/R\$\s*10,00/);
  expect(row.getByText('Saldo restante').parentElement).toHaveTextContent(/R\$\s*40,00/);
});

it('aplica R$ 250,00 na obrigação de R$ 400,00 e apresenta o saldo de R$ 150,00', async () => {
  const snapshot = partial;
  preview.mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: crypto.randomUUID(),
    data: snapshot,
  });
  confirm.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: crypto.randomUUID(),
    data: { id: paymentId },
  });
  const allocation = start('25000');
  expect(allocation.getByLabelText('Valor aplicado em Energia sintética')).toBeVisible();
  fill('Valor aplicado em Energia sintética', '250,00');
  fillContributions('250,00', '0,00');
  const { dialog } = await openPreview();
  expect(dialog.getByText('Saldo restante')).toBeVisible();
  expect(dialog.getByText(/R\$\s*150,00/)).toBeVisible();
  expect(dialog.getByRole('heading', { name: 'Efeito no acerto' })).toBeVisible();
  expect(dialog.getAllByText(/R\$\s*125,00/).length).toBeGreaterThan(0);
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  expect(confirm.mock.calls[0][0]).toEqual(confirm.mock.calls[1][0]);
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ preview: snapshot, reason }));
  const receipt = await screen.findByText('Conciliação registrada.');
  await waitFor(() => expect(receipt).toHaveFocus());
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Ver pagamento no acerto' })).toHaveAttribute(
    'href',
    `/app/acerto/pagamentos/${paymentId}?periodo=2070-04`,
  );
});

it.each([
  { movement: '80000', expected: '800,00', extra: '0', extraText: '0,00' },
  { movement: '90000', expected: '900,00', extra: '10000', extraText: '100,00' },
])(
  'aloca duas obrigações no movimento de $expected e expõe o excedente',
  async ({ movement, expected, extra, extraText }) => {
    const attach = extra !== '0';
    const report = { ...second.reported, occurrenceId };
    const snapshot: BankReconciliationPreview = {
      ...partial,
      amountCents: movement,
      allocations: [exactRows[0], { ...exactRows[1], report: attach ? report : null }],
      pendingCents: extra,
      pendingContributions: [extra, '0'],
      contributions: [movement, '0'],
      credits: ['40000', '-40000'],
    };
    preview.mockResolvedValueOnce({
      ok: true,
      version: 1,
      correlationId: crypto.randomUUID(),
      data: snapshot,
    });
    start(movement);
    await addSecond();
    fill('Valor aplicado em Energia sintética', '400,00');
    fill('Valor aplicado em Internet sintética', '400,00');
    fillContributions(expected, '0,00');
    const checkbox = screen.getByRole('checkbox', {
      name: 'Associar informe a Internet sintética',
    });
    expect(checkbox).not.toBeChecked();
    if (attach) fireEvent.click(checkbox);
    const { dialog } = await openPreview();
    expect(dialog.getByText(current.description)).toBeVisible();
    expect(dialog.getByText(second.description)).toBeVisible();
    const extraLabel = dialog.getByText('Excedente sem alocação');
    expect(extraLabel.parentElement).toHaveTextContent(extraText);
    if (attach) expect(dialog.getByText('Informe associado')).toBeVisible();
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        allocations: expect.arrayContaining([
          expect.objectContaining({ obligationId: id, cents: '40000' }),
          expect.objectContaining({
            obligationId: secondId,
            cents: '40000',
            reportVersion: attach ? 3 : null,
          }),
        ]),
        contributions: [movement, '0'],
      }),
    );
    expect(confirm).not.toHaveBeenCalled();
  },
);

it('exige contribuições explícitas que fechem o movimento todo, incluindo excedente', async () => {
  start('90000');
  await addSecond();
  fill('Valor aplicado em Energia sintética', '400,00');
  fill('Valor aplicado em Internet sintética', '400,00');
  fillContributions('800,00', '0,00');
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da conciliação' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'As contribuições precisam somar o valor do movimento.',
  );
  expect(preview).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

it('preserva o rascunho e exige nova prévia quando o saldo muda durante a confirmação', async () => {
  preview.mockResolvedValueOnce({
    ok: true,
    version: 1,
    correlationId: crypto.randomUUID(),
    data: partial,
  });
  confirm.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'O saldo mudou. Confira uma nova prévia.',
    correlationId: crypto.randomUUID(),
  });
  start('25000');
  fill('Valor aplicado em Energia sintética', '250,00');
  fillContributions('250,00', '0,00');
  const { dialog, trigger } = await openPreview();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('O saldo mudou');
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(confirm).toHaveBeenCalledTimes(1);
  const cancel = dialog.getByRole('button', { name: 'Cancelar' });
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.getByLabelText('Valor aplicado em Energia sintética')).toHaveValue('250,00');
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveValue('250,00');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
  const reload = screen.getByRole('button', { name: 'Atualizar dados da conciliação' });
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(reload);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
});

it.each([true, false])(
  'discrimina os recursos próprios da conciliação com detalhamento por alocação: %s',
  async (detailed) => {
    start('40000');
    fill('Valor aplicado em Energia sintética', '250,00');
    fillContributions('200,00', '200,00');
    fill('Parte financiada usada por Integrante A', '0,00');
    preview.mockResolvedValueOnce({
      ok: true,
      version: 1,
      correlationId: crypto.randomUUID(),
      data: {
        ...partial,
        amountCents: '40000',
        contributions: ['20000', '20000'],
        pendingCents: '15000',
        pendingContributions: ['7500', '7500'],
        credits: ['6000', '-6000'],
        funding: {
          contributions: ['0', '10000'],
          responsibility: ['6000', '4000'],
          ...(detailed && { allocations: [{ obligationId: id, shares: ['6000', '4000'] }] }),
        },
      },
    });

    const { dialog } = await openPreview();
    expect(preview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        contributions: ['20000', '20000'],
        borrowedContributionA: '0',
      }),
    );
    expect(dialog.getAllByText('Contribuição própria aplicada')[1]).toHaveTextContent('R$ 25,00');
    if (detailed) {
      expect(
        dialog.getByText('Responsabilidade com recursos próprios de Integrante B').parentElement,
      ).toHaveTextContent('R$ 85,00');
    } else {
      expect(dialog.getAllByText('Responsabilidade com recursos próprios')[1]).toHaveTextContent(
        'R$ 85,00',
      );
    }
  },
);

it('permite declarar somente o novo financiamento quando há saldo disponível na geração registrada', () => {
  start('40000', '25000', ['20000', '20000']);
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Parte financiada usada por Integrante A')).toHaveValue('');
  expect(screen.getByText(/parte financiada das novas alocações/)).toBeVisible();
});
