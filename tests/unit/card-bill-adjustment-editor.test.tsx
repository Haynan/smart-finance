// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  CardBillAdjustmentEditor,
  type CardBillAdjustmentEditorProps,
} from '@/app/app/contas/faturas/[billId]/card-bill-adjustment-editor';
import { HiddenValues } from '@/components/privacy';
import type {
  CardBillAdjustmentPayload,
  CardBillAdjustmentPreview,
} from '@/domain/card-bill-adjustments';

const id = (digit: string) => [digit.repeat(8), '0000', '4000', '8000', digit.repeat(12)].join('-');
const bill = { id: id('1'), version: 7 };
const refund = {
  id: id('2'),
  version: 4,
  description: 'Crédito de estorno sintético',
  date: '2027-01-03',
  cents: '5000',
};
const original = {
  itemId: id('3'),
  billId: id('4'),
  description: 'Compra original sintética',
  availableCents: '10000',
};
const second = { ...original, itemId: id('5'), description: 'Outra compra original sintética' };
const fee = { itemId: id('6'), description: 'Tarifa informada sintética', cents: '2000' };
const refundLine = { itemId: id('7'), description: 'Linha de estorno sintética', cents: '-5000' };
const carryLine = { itemId: id('8'), description: 'Saldo anterior discriminado', cents: '2000' };
const prior = { id: original.billId, label: 'Fatura anterior sintética' };
const carry = {
  priorBillId: prior.id,
  sourceItemId: original.itemId,
  description: 'Saldo da compra original',
  availableCents: '4000',
};
const category = { id: id('9'), name: 'Encargos sintéticos' };
const receipt = { ok: true, data: { id: id('a') }, correlationId: id('b'), version: 8 } as const;
const base = { billId: bill.id, billVersion: bill.version, postingDate: '2027-01-04' };
const refundPayload: CardBillAdjustmentPayload = {
  ...base,
  kind: 'REFUND',
  transactionId: refund.id,
  transactionVersion: refund.version,
  itemId: refundLine.itemId,
  originals: [
    { itemId: original.itemId, cents: '3500' },
    { itemId: second.itemId, cents: '1500' },
  ],
};
const sourceEffect = {
  itemId: original.itemId,
  obligationId: id('c'),
  amountCents: '3500',
  shares: ['-2450', '-1050'] as [string, string],
  components: [
    {
      componentId: id('d'),
      kind: 'BASE' as const,
      cents: '-3500',
      shares: ['-2450', '-1050'] as [string, string],
    },
  ],
  dueBefore: ['2500', '1000'] as [string, string],
  dueAfter: ['500', '0'] as [string, string],
  creditReviewCents: '500',
};
function approved(payload: CardBillAdjustmentPayload): CardBillAdjustmentPreview {
  const basis = { evidenceVersion: 4, snapshot: { source: 'synthetic' } };
  if (payload.kind === 'REFUND')
    return {
      ...payload,
      amountCents: '5000',
      basis,
      effect: {
        kind: 'REFUND',
        originals: [
          sourceEffect,
          {
            ...sourceEffect,
            itemId: second.itemId,
            obligationId: id('e'),
            amountCents: '1500',
            shares: ['-750', '-750'],
            components: [
              { componentId: id('f'), kind: 'BASE', cents: '-1500', shares: ['-750', '-750'] },
            ],
            dueBefore: ['0', '0'],
            dueAfter: ['0', '0'],
            creditReviewCents: '1500',
          },
        ],
        unpaidReductionCents: '3000',
        creditReviewCents: '2000',
      },
    };
  if (payload.kind === 'FEE')
    return {
      ...payload,
      amountCents: '2000',
      basis,
      effect: {
        kind: 'FEE',
        itemId: fee.itemId,
        obligationId: id('c'),
        shares: ['1200', '800'],
        reused: true,
      },
    };
  return {
    ...payload,
    amountCents: payload.cents,
    basis,
    effect: {
      kind: 'CARRY',
      priorBillId: prior.id,
      sourceItemId: carry.sourceItemId,
      originItemId: original.itemId,
      obligationId: id('c'),
      carriedCents: payload.cents,
      eligibleCents: '4000',
    },
  };
}

function setup(initial: Partial<CardBillAdjustmentEditorProps> = {}) {
  const previewAction = vi.fn<CardBillAdjustmentEditorProps['previewAction']>(async (input) => ({
    ...receipt,
    data: approved(input),
  }));
  const saveAction = vi
    .fn<CardBillAdjustmentEditorProps['saveAction']>()
    .mockResolvedValue(receipt);
  const editor = (hidden: boolean, override: Partial<CardBillAdjustmentEditorProps> = {}) => (
    <HiddenValues.Provider value={hidden}>
      <CardBillAdjustmentEditor
        bill={bill}
        refundSources={[refund]}
        originals={[original, second]}
        adjustmentItems={[refundLine, carryLine]}
        feeItems={[fee]}
        priorBills={[prior]}
        carrySources={[carry]}
        categories={[category]}
        names={['Integrante A', 'Integrante B']}
        query="periodo=2027-01"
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
    context: (hidden: boolean, override?: Partial<CardBillAdjustmentEditorProps>) =>
      view.rerender(editor(hidden, override)),
  };
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function common(kind: CardBillAdjustmentPayload['kind']) {
  fill('Tipo de ajuste', kind);
  fill('Data do ajuste', '04/01/2027');
  fill('Motivo do registro', '  Ajuste sintético  ');
}
function fillRefund() {
  common('REFUND');
  fill('Crédito do estorno', refund.id);
  fill('Linha de ajuste existente', refundLine.itemId);
  fill('Compra original 1', original.itemId);
  fill('Valor do estorno 1', '35,00');
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar compra original' }));
  fill('Compra original 2', second.itemId);
  fill('Valor do estorno 2', '15,00');
}
function openPreview() {
  fireEvent.click(screen.getByRole('button', { name: 'Revisar ajuste da fatura' }));
  return screen.findByRole('dialog');
}
function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
}
afterEach(cleanup);

it('US-06-04: conserva o estorno em revisão se falta compra original comprovada', async () => {
  const { previewAction, saveAction } = setup({ originals: [] });
  common('REFUND');
  fill('Crédito do estorno', refund.id);
  expect(screen.getByText(/Sem compra original comprovada.*revisão/i)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar ajuste da fatura' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/compra original/i);
  expect(previewAction).not.toHaveBeenCalled();
  expect(saveAction).not.toHaveBeenCalled();
});

it('US-06-04: estorna duas compras explicitamente e confirma a prévia com redução e crédito em revisão', async () => {
  const { previewAction, saveAction } = setup();
  fillRefund();
  fill('Valor do estorno 2', '14,99');
  fireEvent.click(screen.getByRole('button', { name: 'Revisar ajuste da fatura' }));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(/somar o valor do estorno/i),
  );
  expect(previewAction).not.toHaveBeenCalled();
  fill('Valor do estorno 2', '15,00');
  const dialog = await openPreview();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(refundPayload);
  expect(within(dialog).getByRole('heading', { name: 'Confirmar ajuste da fatura' })).toHaveFocus();
  expect(dialog).toHaveTextContent('Redução do saldo a pagar');
  expect(dialog).toHaveTextContent('R$ 30,00');
  expect(dialog).toHaveTextContent('Crédito para revisão');
  expect(dialog).toHaveTextContent('R$ 20,00');
  expect(dialog).toHaveTextContent('-R$ 24,50');
  expect(saveAction).not.toHaveBeenCalled();
  confirm();
  expect(await screen.findByRole('link', { name: 'Consultar histórico' })).toHaveAttribute(
    'href',
    `/app/contas/faturas/${bill.id}?periodo=2027-01#ajuste-${receipt.data.id}`,
  );
  expect(saveAction).toHaveBeenCalledExactlyOnceWith({
    payload: refundPayload,
    preview: approved(refundPayload),
    expectedVersion: bill.version,
    idempotencyKey: expect.any(String),
    reason: 'Ajuste sintético',
  });
});

it('US-06-04: registra o encargo informado e confere o reaproveitamento da obrigação', async () => {
  const { previewAction } = setup();
  common('FEE');
  fill('Encargo da fatura', fee.itemId);
  fill('Categoria do encargo', category.id);
  expect(screen.getByLabelText('Responsabilidade')).toHaveValue('');
  fill('Responsabilidade', 'CUSTOM_PERCENT');
  fill('Percentual de Integrante A', '60');
  fill('Percentual de Integrante B', '40');
  const dialog = await openPreview();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith({
    ...base,
    kind: 'FEE',
    itemId: fee.itemId,
    categoryId: category.id,
    responsibility: { mode: 'CUSTOM_PERCENT', points: ['6000', '4000'] },
  });
  expect(dialog).toHaveTextContent('Obrigação de encargo existente');
  expect(dialog).toHaveTextContent('R$ 12,00');
  expect(dialog).toHaveTextContent('R$ 8,00');
});

it('US-06-04: carrega saldo de uma compra anterior, preservando sua obrigação', async () => {
  const { previewAction } = setup();
  common('CARRY');
  fill('Fatura anterior', prior.id);
  fill('Origem do saldo', carry.sourceItemId);
  fill('Linha de ajuste existente', carryLine.itemId);
  fill('Saldo a carregar', '40,01');
  fireEvent.click(screen.getByRole('button', { name: 'Revisar ajuste da fatura' }));
  await waitFor(() => expect(screen.getByLabelText('Saldo a carregar')).toBeInvalid());
  expect(previewAction).not.toHaveBeenCalled();
  fill('Saldo a carregar', '20,00');
  const dialog = await openPreview();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith({
    ...base,
    kind: 'CARRY',
    priorBillId: prior.id,
    sourceItemId: carry.sourceItemId,
    cents: '2000',
    itemId: carryLine.itemId,
  });
  expect(dialog).toHaveTextContent('O saldo continua vinculado à obrigação original');
  expect(dialog).toHaveTextContent('R$ 40,00');
  expect(within(dialog).getByRole('link', { name: prior.label })).toHaveAttribute(
    'href',
    '/app/contas/faturas/' + prior.id + '?periodo=2027-01',
  );
});

it('US-06-04: confere o saldo bruto discriminado quando o estorno já reduziu o aberto', async () => {
  const { previewAction } = setup({ adjustmentItems: [{ ...carryLine, cents: '5000' }] });
  common('CARRY');
  fill('Fatura anterior', prior.id);
  fill('Origem do saldo', carry.sourceItemId);
  fill('Linha de ajuste existente', carryLine.itemId);
  fill('Saldo a carregar', '50,00');
  const dialog = await openPreview();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: 'CARRY',
      cents: '5000',
      itemId: carryLine.itemId,
    }),
  );
  expect(dialog).toHaveTextContent('R$ 40,00');
});

it('US-06-04: exibe a origem incompleta do saldo em revisão antes de qualquer confirmação', () => {
  const { previewAction } = setup({ carrySources: [{ ...carry, availableCents: null }] });
  common('CARRY');
  fill('Fatura anterior', prior.id);
  const choice = screen.getByRole('option', { name: /Origem em revisão$/ });
  expect(choice).toBeDisabled();
  expect(previewAction).not.toHaveBeenCalled();
});

it('US-06-04: preserva snapshot, chave e recibo enquanto a fatura atualiza ou oculta dados', async () => {
  const { previewAction, saveAction, context } = setup();
  let fail = () => {};
  saveAction.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error('Resposta interrompida'));
      }),
  );
  fillRefund();
  await openPreview();
  confirm();
  context(true, { bill: { ...bill, version: 8 }, refundSources: [] });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(refund.description);
  await act(async () => fail());
  context(false, { bill: { ...bill, version: 8 }, refundSources: [] });
  expect(screen.getByLabelText('Motivo do registro')).toBeDisabled();
  await openPreview();
  confirm();
  await screen.findByRole('link', { name: 'Consultar histórico' });
  expect(previewAction).toHaveBeenCalledTimes(1);
  expect(saveAction.mock.calls[0][0]).toEqual(saveAction.mock.calls[1][0]);
  context(true);
  expect(document.body).not.toHaveTextContent(receipt.correlationId);
  context(false);
  expect(screen.getByRole('link', { name: 'Consultar histórico' })).toBeVisible();
});

it('US-06-04: reabre a prévia após fechamento conclusivo e preserva a tentativa em bloqueio de sessão', async () => {
  const { previewAction, saveAction } = setup();
  saveAction
    .mockResolvedValueOnce({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Resultado desconhecido.',
      correlationId: receipt.correlationId,
    })
    .mockResolvedValueOnce({
      ok: false,
      code: 'MFA_REQUIRED',
      message: 'Confirme a segurança da sessão.',
      correlationId: receipt.correlationId,
    })
    .mockResolvedValueOnce({
      ok: false,
      code: 'PERIOD_CLOSED',
      message: 'A competência do ajuste fechou.',
      correlationId: receipt.correlationId,
    });
  fillRefund();
  await openPreview();
  confirm();
  await screen.findByText(/Resultado não confirmado/);
  confirm();
  await screen.findByText('Confirme a segurança da sessão.');
  expect(screen.getByLabelText('Motivo do registro')).toBeDisabled();
  confirm();
  await screen.findByText('A competência do ajuste fechou.');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.getByLabelText('Motivo do registro')).toBeEnabled();
  expect(screen.getByLabelText('Data do ajuste')).toHaveValue('04/01/2027');
  fill('Data do ajuste', '04/02/2027');
  await openPreview();
  confirm();
  await screen.findByRole('link', { name: 'Consultar histórico' });
  expect(previewAction).toHaveBeenCalledTimes(2);
  const first = saveAction.mock.calls[0][0];
  expect(saveAction.mock.calls.slice(0, 3).map(([request]) => request)).toEqual([
    first,
    first,
    first,
  ]);
  expect(saveAction.mock.calls[3][0].idempotencyKey).not.toBe(first.idempotencyKey);
});
