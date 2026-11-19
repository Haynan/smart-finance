// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  CardBillPaymentEditor,
  type CardBillPaymentEditorProps,
} from '@/app/app/contas/faturas/[billId]/card-bill-payment-editor';
import { HiddenValues } from '@/components/privacy';
import type {
  CardBillPaymentPayload,
  CardBillPaymentPreview,
} from '@/domain/money/card-bill-payments';

const id = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
const bill = { id: id('1'), version: 7, openCents: '20000' };
const origin = {
  transferId: id('2'),
  transferVersion: 4,
  transactionId: id('3'),
  description: 'Saída bancária sintética',
  amountCents: '10000',
  paidOn: '2026-12-02',
  confirmable: true,
  accountType: 'BANK' as const,
};
const incomingOnly = {
  ...origin,
  transferId: id('4'),
  transactionId: null,
  description: 'Entrada no cartão sintética',
  amountCents: null,
  paidOn: null,
  confirmable: false,
};
const targets = [
  { itemId: id('5'), description: 'Compra classificada sintética', openCents: '10000' },
  { itemId: id('6'), description: 'Compra em revisão sintética', openCents: '10000' },
  { itemId: null, description: 'Diferença de cobertura', openCents: null },
];
const names: [string, string] = ['Integrante A', 'Integrante B'];
const paymentId = id('7');
const correlationId = id('8');
const receipt = { ok: true, data: { id: paymentId }, version: 1, correlationId } as const;
const settlementDate = 'Data do lançamento no acerto';
const sourceLabel = 'Origem do pagamento';
const reasonLabel = 'Motivo do registro';
const confirmLabel = /Confirmar desembolso/;
const trigger = 'Revisar pagamento da fatura';

const payload: CardBillPaymentPayload = {
  operation: 'RECORD',
  billId: bill.id,
  billVersion: bill.version,
  transferId: origin.transferId,
  transferVersion: origin.transferVersion,
  paymentId: null,
  paymentVersion: 0,
  postingDate: '2026-12-03',
  confirmed: true,
  contributions: ['10000', '0'],
  distribution: { mode: 'PROPORTIONAL', targets: [] },
};

function approved(input: CardBillPaymentPayload): CardBillPaymentPreview {
  const base: CardBillPaymentPreview = {
    ...input,
    contextBefore: null,
    transactionId: origin.transactionId,
    transactionVersion: 3,
    incomingId: id('9'),
    paidOn: origin.paidOn,
    amountCents: origin.amountCents,
    members: [id('a'), id('b')],
    evidence: {
      accountType: 'BANK',
      outgoing: {
        id: origin.transactionId,
        version: 3,
        accountId: id('a'),
        accountType: 'BANK',
        source: 'CSV',
        status: 'POSTED',
        date: origin.paidOn,
        cents: origin.amountCents,
      },
      incoming: {
        id: id('9'),
        version: 1,
        accountId: id('b'),
        accountType: 'CREDIT_CARD',
        source: 'CSV',
        status: 'POSTED',
        date: origin.paidOn,
        cents: origin.amountCents,
      },
      proofIds: [origin.transactionId],
      confirmable: true,
    },
    allocationBasis: [{ itemId: targets[0].itemId, capacityCents: '10000', usedCents: '0' }],
    allocations: [
      {
        itemId: targets[0].itemId!,
        obligationId: id('c'),
        obligationVersion: 2,
        cents: '5000',
        approved: ['10000', '0'],
        fundedBefore: ['0', '0'],
        preserved: ['0', '0'],
        additional: ['5000', '0'],
        financed: ['5000', '0'],
      },
    ],
    pendingTargets: [{ itemId: targets[1].itemId, cents: '5000', reason: 'UNCLASSIFIED' }],
    appliedContributions: ['5000', '0'],
    pendingContributions: ['5000', '0'],
    responsibility: ['5000', '0'],
    credits: ['0', '0'],
    before: { paidCents: '0', reservedCents: '0', openCents: '20000' },
    after: { paidCents: '10000', reservedCents: '0', openCents: '10000' },
  };
  if (input.operation === 'REVIEW_PENDING')
    return {
      ...base,
      allocations: [
        { ...base.allocations[0], preserved: ['5000', '0'], additional: ['0', '0'] },
        {
          ...base.allocations[0],
          itemId: targets[1].itemId!,
          obligationId: id('d'),
          approved: ['0', '10000'],
          additional: ['0', '5000'],
          financed: ['0', '5000'],
        },
      ],
      pendingTargets: [],
      appliedContributions: ['10000', '0'],
      pendingContributions: ['0', '0'],
      responsibility: ['5000', '5000'],
      credits: ['5000', '-5000'],
      before: base.after,
    };
  return base;
}

function setup(initial: Partial<CardBillPaymentEditorProps> = {}) {
  const previewAction = vi.fn<CardBillPaymentEditorProps['previewAction']>(async (input) => ({
    ...receipt,
    data: approved(input),
  }));
  const saveAction = vi.fn<CardBillPaymentEditorProps['saveAction']>().mockResolvedValue(receipt);
  const editor = (hidden: boolean, override: Partial<CardBillPaymentEditorProps> = {}) => (
    <HiddenValues.Provider value={hidden}>
      <CardBillPaymentEditor
        bill={bill}
        origins={[origin, incomingOnly]}
        targets={targets}
        pendingPayments={[]}
        names={names}
        query="periodo=2026-12"
        previewAction={previewAction}
        saveAction={saveAction}
        {...initial}
        {...override}
      />
    </HiddenValues.Provider>
  );
  const view = render(editor(false));
  return {
    previewAction,
    saveAction,
    context: (hidden: boolean, override?: Partial<CardBillPaymentEditorProps>) =>
      view.rerender(editor(hidden, override)),
  };
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function fillRecord() {
  fill(sourceLabel, origin.transferId);
  fill(settlementDate, '03/12/2026');
  fill('Contribuição de Integrante A', '100,00');
  fill('Contribuição de Integrante B', '0,00');
  fill(reasonLabel, '  Pagamento sintético  ');
}
function openPreview() {
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  return screen.findByRole('dialog');
}
function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
}
afterEach(cleanup);

it('US-06-03: exige uma saída e contribuições explícitas antes de confirmar a prévia com pendência', async () => {
  const { previewAction, saveAction } = setup();
  expect(screen.getByRole('option', { name: /Entrada no cartão sintética/ })).toBeDisabled();
  fill(sourceLabel, origin.transferId);
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveValue('');
  expect(screen.getByLabelText('Contribuição de Integrante B')).toHaveValue('');
  expect(screen.getByRole('checkbox', { name: confirmLabel })).not.toBeChecked();
  fillRecord();
  fireEvent.click(screen.getByRole('checkbox', { name: confirmLabel }));
  const dialog = await openPreview();
  expect(
    within(dialog).getByRole('heading', { name: 'Confirmar pagamento da fatura' }),
  ).toHaveFocus();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(payload);
  expect(dialog).toHaveTextContent('02/12/2026');
  expect(dialog).toHaveTextContent('03/12/2026');
  expect(dialog).toHaveTextContent('Contribuição pendente');
  expect(dialog).toHaveTextContent('R$ 50,00');
  expect(dialog).toHaveTextContent('Compra em revisão sintética');
  expect(saveAction).not.toHaveBeenCalled();
  confirm();
  expect(await screen.findByRole('link', { name: 'Ver pagamento registrado' })).toHaveAttribute(
    'href',
    `/app/acerto/pagamentos/${paymentId}?periodo=2026-12`,
  );
  expect(saveAction).toHaveBeenCalledExactlyOnceWith({
    payload,
    preview: approved(payload),
    expectedVersion: 0,
    idempotencyKey: expect.any(String),
    reason: 'Pagamento sintético',
  });
});

it('US-06-03: saldo desconhecido exige distribuição explícita por item e diferença de cobertura', async () => {
  const { previewAction } = setup({ bill: { ...bill, openCents: null } });
  fillRecord();
  expect(screen.getByRole('option', { name: 'Proporcional' })).toBeDisabled();
  expect(screen.getByLabelText('Distribuição do pagamento')).toHaveValue('EXPLICIT');
  fill('Alvo 1', targets[0].itemId!);
  fill('Valor alocado 1', '51,53');
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar alocação' }));
  fill('Alvo 2', 'gap');
  fill('Valor alocado 2', '48,46');
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(/somar o valor do pagamento/i),
  );
  expect(previewAction).not.toHaveBeenCalled();
  fill('Valor alocado 2', '48,47');
  await openPreview();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith({
    ...payload,
    confirmed: false,
    distribution: {
      mode: 'EXPLICIT',
      targets: [
        { itemId: targets[0].itemId, cents: '5153' },
        { itemId: null, cents: '4847' },
      ],
    },
  });
});

it('US-06-03: mantém snapshot e chave com ocultação e atualização da fatura, depois conserva recibo', async () => {
  const { previewAction, saveAction, context } = setup();
  let fail = () => {};
  saveAction.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error('Resultado indisponível'));
      }),
  );
  fillRecord();
  fireEvent.click(screen.getByRole('checkbox', { name: confirmLabel }));
  await openPreview();
  confirm();
  context(true, { bill: { ...bill, version: 8 } });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(origin.description);
  await act(async () => fail());
  context(false, { bill: { ...bill, version: 8 }, query: 'periodo=2027-01' });
  expect(screen.getByLabelText(reasonLabel)).toBeDisabled();
  await openPreview();
  confirm();
  const link = await screen.findByRole('link', { name: 'Ver pagamento registrado' });
  expect(link).toHaveAttribute('href', `/app/acerto/pagamentos/${paymentId}?periodo=2027-01`);
  expect(previewAction).toHaveBeenCalledTimes(1);
  expect(saveAction.mock.calls).toHaveLength(2);
  expect(saveAction.mock.calls[0][0]).toEqual(saveAction.mock.calls[1][0]);
  context(true);
  expect(document.body).not.toHaveTextContent(correlationId);
  context(false);
  expect(screen.getByRole('link', { name: 'Ver pagamento registrado' })).toBeVisible();
});

it('US-06-03: aplica somente a pendência selecionada no pagamento original', async () => {
  const pending: CardBillPaymentEditorProps['pendingPayments'][number] = {
    id: paymentId,
    version: 5,
    status: 'CONFIRMED',
    transferId: origin.transferId,
    transferVersion: origin.transferVersion,
    transactionId: origin.transactionId,
    description: 'Pagamento com acerto pendente',
    paidOn: origin.paidOn,
    postingDate: '2026-12-03',
    amountCents: origin.amountCents,
    contributions: ['10000', '0'],
    pendingTargets: [{ itemId: targets[1].itemId, cents: '5000', eligible: true }],
  };
  const { previewAction, saveAction } = setup({ pendingPayments: [pending] });
  fill('Operação do pagamento', pending.id);
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Contribuição de Integrante A')).toHaveValue('100,00');
  expect(screen.getByLabelText('Alvo 1')).toHaveValue('');
  expect(
    screen.queryByRole('option', { name: /Compra classificada sintética/ }),
  ).not.toBeInTheDocument();
  fill(settlementDate, '04/12/2026');
  fill('Alvo 1', targets[1].itemId!);
  fill('Valor alocado 1', '50,00');
  fill(reasonLabel, 'Resolver classificação posterior');
  const dialog = await openPreview();
  expect(dialog).toHaveTextContent('Mesmo pagamento');
  expect(dialog).toHaveTextContent('Financiamento antes');
  expect(dialog).toHaveTextContent('Financiamento depois');
  expect(dialog).toHaveTextContent('-R$ 50,00');
  const reviewPayload: CardBillPaymentPayload = {
    ...payload,
    operation: 'REVIEW_PENDING',
    paymentId,
    paymentVersion: 5,
    postingDate: '2026-12-04',
    distribution: { mode: 'EXPLICIT', targets: [{ itemId: targets[1].itemId, cents: '5000' }] },
  };
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(reviewPayload);
  confirm();
  await screen.findByRole('link', { name: 'Ver pagamento registrado' });
  expect(saveAction).toHaveBeenCalledExactlyOnceWith({
    payload: reviewPayload,
    preview: approved(reviewPayload),
    expectedVersion: 5,
    idempotencyKey: expect.any(String),
    reason: 'Resolver classificação posterior',
  });
});

it.each([
  'VERSION_CONFLICT',
  'PERIOD_CLOSED',
  'VALIDATION_ERROR',
  'ALLOCATION_EXCEEDS_BALANCE',
] as const)(
  'US-06-03: libera novo envio após %s e preserva a chave sob bloqueio de sessão',
  async (code) => {
    const { previewAction, saveAction } = setup();
    saveAction
      .mockResolvedValueOnce({
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Resultado indisponível.',
        correlationId,
      })
      .mockResolvedValueOnce({
        ok: false,
        code: 'MFA_REQUIRED',
        message: 'Confirme a segurança da sessão.',
        correlationId,
      })
      .mockResolvedValueOnce({
        ok: false,
        code,
        message: 'Revise a quitação da fatura.',
        correlationId,
      });
    fillRecord();
    await openPreview();
    confirm();
    await screen.findByText(/Resultado não confirmado/);
    confirm();
    await screen.findByText('Confirme a segurança da sessão.');
    expect(screen.getByLabelText(reasonLabel)).toBeDisabled();
    confirm();
    await screen.findByText('Revise a quitação da fatura.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByLabelText(reasonLabel)).toBeEnabled();
    expect(screen.getByLabelText(reasonLabel)).toHaveValue('  Pagamento sintético  ');
    const first = saveAction.mock.calls[0][0];
    expect(saveAction.mock.calls.slice(0, 3).map(([request]) => request)).toEqual([
      first,
      first,
      first,
    ]);
    await openPreview();
    confirm();
    await screen.findByRole('link', { name: 'Ver pagamento registrado' });
    expect(previewAction).toHaveBeenCalledTimes(2);
    expect(saveAction.mock.calls.at(-1)?.[0].idempotencyKey).not.toBe(first.idempotencyKey);
  },
);

it('US-06-03: reaplica pagamento revertido com a mesma saída e informa a mudança de fatura e transferência', async () => {
  const previousBillId = id('e');
  const newTransfer = { ...origin, transferId: id('f'), transferVersion: 2 };
  const reversed: CardBillPaymentEditorProps['pendingPayments'][number] = {
    id: paymentId,
    version: 7,
    status: 'REVERSED',
    transferId: origin.transferId,
    transferVersion: origin.transferVersion,
    transactionId: origin.transactionId,
    description: 'Pagamento revertido sintético',
    paidOn: origin.paidOn,
    postingDate: '2026-12-03',
    amountCents: origin.amountCents,
    contributions: ['10000', '0'],
    pendingTargets: [],
  };
  const { previewAction } = setup({
    origins: [newTransfer, { ...origin, transactionId: id('c'), description: 'Outra saída' }],
    pendingPayments: [reversed],
  });
  const request: CardBillPaymentPayload = {
    ...payload,
    transferId: newTransfer.transferId,
    transferVersion: newTransfer.transferVersion,
    paymentId,
    paymentVersion: reversed.version,
  };
  previewAction.mockResolvedValueOnce({
    ...receipt,
    data: {
      ...approved(request),
      contextBefore: { billId: previousBillId, transferId: reversed.transferId },
    },
  });
  fill('Operação do pagamento', reversed.id);
  expect(screen.queryByRole('option', { name: /Outra saída/ })).not.toBeInTheDocument();
  fill(sourceLabel, newTransfer.transferId);
  fireEvent.click(screen.getByRole('checkbox', { name: confirmLabel }));
  fill(reasonLabel, 'Corrigir a fatura da saída');
  const dialog = await openPreview();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(request);
  expect(dialog).toHaveTextContent('A transferência selecionada será usada com a mesma saída');
  expect(within(dialog).getByRole('link', { name: 'Conferir fatura anterior' })).toHaveAttribute(
    'href',
    `/app/contas/faturas/${previousBillId}?periodo=2026-12`,
  );
});

it('US-06-03: registra contribuições dos dois integrantes como provisórias enquanto falta prova bancária', async () => {
  const { previewAction } = setup({ origins: [{ ...origin, confirmable: false }] });
  const provisional: CardBillPaymentPayload = {
    ...payload,
    contributions: ['6035', '3965'],
    confirmed: false,
  };
  const preview = approved(provisional);
  previewAction.mockResolvedValueOnce({
    ...receipt,
    data: {
      ...preview,
      evidence: { ...preview.evidence, confirmable: false, proofIds: [] },
      appliedContributions: ['3018', '1982'],
      pendingContributions: ['3017', '1983'],
      credits: ['-1982', '1982'],
      after: { paidCents: '0', reservedCents: '10000', openCents: '10000' },
    },
  });
  fillRecord();
  fill('Contribuição de Integrante A', '60,35');
  fill('Contribuição de Integrante B', '39,65');
  expect(screen.queryByRole('checkbox', { name: confirmLabel })).not.toBeInTheDocument();
  const dialog = await openPreview();
  expect(dialog).toHaveTextContent('Relato provisório');
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(provisional);
});

it('distingue a contribuição física da parcela financiada na prévia da fatura', async () => {
  const { previewAction, saveAction, context } = setup();
  fillRecord();
  expect(screen.queryByLabelText('Parte financiada usada por Integrante A')).toBeNull();
  fill('Contribuição de Integrante A', '60,00');
  fill('Contribuição de Integrante B', '40,00');
  fill('Parte financiada usada por Integrante A', '0,00');
  context(true);
  expect(screen.queryByLabelText('Parte financiada usada por Integrante A')).toBeNull();
  context(false);
  expect(screen.getByLabelText('Parte financiada usada por Integrante A')).toHaveValue('0,00');
  fireEvent.click(screen.getByRole('checkbox', { name: confirmLabel }));
  const funded = {
    ...payload,
    contributions: ['6000', '4000'] as [string, string],
    borrowedContributionA: '0',
  };
  const snapshot: CardBillPaymentPreview = {
    ...approved(funded),
    appliedContributions: ['3000', '2000'],
    pendingContributions: ['3000', '2000'],
    credits: ['-1000', '1000'],
    funding: {
      contributions: ['0', '1000'],
      responsibility: ['1000', '0'],
      allocations: [{ obligationId: id('c'), shares: ['1000', '0'] }],
    },
  };
  previewAction.mockResolvedValueOnce({ ...receipt, data: snapshot });

  const dialog = within(await openPreview());
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(funded);
  expect(dialog.getAllByText('Contribuição própria aplicada')[1]).toHaveTextContent('R$ 10,00');
  expect(dialog.getAllByText('Responsabilidade com recursos próprios')[0]).toHaveTextContent(
    'R$ 40,00',
  );
  confirm();
  await screen.findByRole('link', { name: 'Ver pagamento registrado' });
  expect(saveAction).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ payload: funded, preview: snapshot }),
  );
});

it.each(['CONFIRMED', 'PROVISIONAL'] as const)(
  'ajusta a declaração financiada ao revisar o pagamento %s',
  (status) => {
    const pending = {
      id: paymentId,
      version: 5,
      status,
      transferId: origin.transferId,
      transferVersion: origin.transferVersion,
      transactionId: origin.transactionId,
      description: 'Pagamento sintético revisado',
      paidOn: origin.paidOn,
      postingDate: '2026-12-03',
      amountCents: origin.amountCents,
      contributions: ['6000', '4000'],
      borrowedContributions: ['1500', '1000'],
      pendingTargets: [{ itemId: targets[1].itemId, cents: '5000', eligible: true }],
    } satisfies CardBillPaymentEditorProps['pendingPayments'][number];
    setup({ pendingPayments: [pending] });
    fill('Operação do pagamento', paymentId);

    expect(screen.getByLabelText('Parte financiada usada por Integrante A')).toHaveValue('');
    const existing = screen.queryByText('Parte financiada já usada por Integrante A');
    if (status === 'CONFIRMED') {
      expect(existing).toHaveTextContent('R$ 15,00');
      expect(screen.getByText(/parte financiada das novas alocações/)).toBeVisible();
    } else {
      expect(existing).toBeNull();
      expect(screen.queryByText(/parte financiada das novas alocações/)).toBeNull();
    }
  },
);
