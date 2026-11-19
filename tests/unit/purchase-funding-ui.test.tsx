// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PurchaseFundingEditor } from '@/app/app/compromissos/[obligationId]/purchase-funding-editor';
import { HiddenValues } from '@/components/privacy';
import {
  purchaseFundingPreviewSchema,
  purchaseFundingSchema,
  type PurchaseFunding,
  type PurchaseFundingPayload,
  type PurchaseFundingPreview,
} from '@/domain/purchase-funding';

const id = (value: string) => '00000000-0000-4000-8000-' + value.padStart(12, '0');
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const obligationId = id('1');
const componentId = id('2');
const loanId = id('3');
const memberIds: [string, string] = [id('4'), id('5')];
const names: [string, string] = ['Integrante A', 'Integrante B'];
const correlationId = id('6');
const reason = 'Parte da compra coberta pelo empréstimo sintético';
const base: PurchaseFunding = {
  id: obligationId,
  obligationVersion: 3,
  fundingVersion: 0,
  description: 'Compra sintética',
  period: '2070-05-01',
  totalCents: '120000',
  members: memberIds,
  blockedReason: null,
  originStatus: 'PENDING',
  fundedCents: '0',
  ownCents: '120000',
  components: [
    {
      id: componentId,
      description: 'Consumo sintético',
      cents: '120000',
      shares: ['84000', '36000'],
    },
  ],
  links: [],
  loans: [
    {
      id: loanId,
      version: 2,
      description: 'Empréstimo sintético',
      receivedOn: '2070-04-03',
      principalCents: '120000',
      availableCents: '60000',
    },
  ],
};
const link: PurchaseFundingPayload = {
  obligationId,
  obligationVersion: 3,
  fundingVersion: 0,
  action: 'LINK',
  componentId,
  loanId,
  loanVersion: 2,
  cents: '60000',
  confirmShareDifference: false,
};
const linked: PurchaseFunding = {
  ...base,
  fundingVersion: 1,
  originStatus: 'LINKED',
  fundedCents: '60000',
  ownCents: '60000',
  links: [
    {
      componentId,
      loanId,
      loanDescription: 'Empréstimo sintético',
      cents: '60000',
      purchaseShares: ['42000', '18000'],
      loanShares: ['30000', '30000'],
    },
  ],
  loans: [{ ...base.loans[0], availableCents: '0' }],
};

function setup(source = base) {
  const previewAction = vi.fn(async (payload: PurchaseFundingPayload) => {
    const after: PurchaseFunding =
      payload.action === 'LINK'
        ? linked
        : {
            ...source,
            fundingVersion: source.fundingVersion + 1,
            originStatus: 'OWN_FUNDS',
          };
    const data: PurchaseFundingPreview = {
      payload,
      before: source,
      after,
      shareDifference: payload.action === 'LINK',
    };
    return { ok: true as const, data, version: 1, correlationId };
  });
  const recordAction = vi.fn().mockResolvedValue({
    ok: true,
    data: { id: obligationId },
    version: 1,
    correlationId,
  });
  const editor = (hidden: boolean) => (
    <HiddenValues.Provider value={hidden}>
      <PurchaseFundingEditor
        source={source}
        names={names}
        previewAction={previewAction}
        recordAction={recordAction}
      />
    </HiddenValues.Provider>
  );
  const view = render(editor(false));
  return { previewAction, recordAction, hide: (hidden: boolean) => view.rerender(editor(hidden)) };
}
function button(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function fillLink(amount = '600,00') {
  button('Editar origem');
  fill('Ação da origem', 'LINK');
  fill('Componente da compra', componentId);
  fill('Empréstimo recebido', loanId);
  fill('Valor financiado', amount);
  fill('Justificativa', reason);
}
async function review() {
  button('Prévia da origem');
  const dialog = within(await screen.findByRole('dialog', { name: 'Confirmar origem financiada' }));
  expect(dialog.getByRole('heading', { name: 'Confirmar origem financiada' })).toHaveFocus();
  return dialog;
}
function fact(scope: ReturnType<typeof within>, label: string, expected: RegExp) {
  expect(scope.getByText(label).parentElement).toHaveTextContent(expected);
}

afterEach(cleanup);

it('rejeita prévias que não avançam a versão ou escondem diferença entre cotas', () => {
  const preview = { payload: link, before: base, after: linked, shareDifference: true };
  expect(purchaseFundingPreviewSchema.safeParse(preview).success).toBe(true);
  expect(
    purchaseFundingPreviewSchema.safeParse({ ...preview, shareDifference: false }).success,
  ).toBe(false);
  expect(
    purchaseFundingPreviewSchema.safeParse({ ...preview, after: { ...linked, fundingVersion: 0 } })
      .success,
  ).toBe(false);
  expect(purchaseFundingSchema.safeParse({ ...linked, ownCents: '60001' }).success).toBe(false);
});

it('exige escolhas explícitas e limita a fração ao empréstimo disponível em centavos', async () => {
  const { previewAction } = setup();
  expect(screen.getByText('Origem pendente de revisão.')).toBeVisible();
  button('Editar origem');
  expect(screen.getByLabelText('Ação da origem')).toHaveValue('');
  fill('Ação da origem', 'LINK');
  expect(screen.getByLabelText('Componente da compra')).toHaveValue('');
  expect(screen.getByLabelText('Empréstimo recebido')).toHaveValue('');
  fill('Componente da compra', componentId);
  fill('Empréstimo recebido', loanId);
  fill('Valor financiado', '600,01');
  fill('Justificativa', reason);
  button('Prévia da origem');
  expect(await screen.findByRole('alert')).toHaveTextContent(/disponível do empréstimo/i);
  expect(screen.getByLabelText('Valor financiado')).toHaveFocus();
  expect(previewAction).not.toHaveBeenCalled();
});

it('exige aceite da divergência com prévia equivalente e preserva o acerto da parte própria', async () => {
  const { previewAction, recordAction } = setup();
  fillLink();
  const dialog = await review();
  fact(dialog, 'Valor financiado', /R\$\s*600,00/);
  fact(dialog, 'Base de acerto com recursos próprios', /R\$\s*600,00/);
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(link);
  const acceptance = dialog.getByRole('checkbox', {
    name: 'Aceito a divergência de responsabilidade',
  });
  expect(acceptance).not.toBeChecked();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent(/aceite.*divergência/i);
  await waitFor(() => expect(acceptance).toHaveFocus());
  expect(recordAction).not.toHaveBeenCalled();
  fireEvent.click(acceptance);
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(previewAction).toHaveBeenNthCalledWith(2, { ...link, confirmShareDifference: true });
  await waitFor(() =>
    expect(recordAction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        payload: { ...link, confirmShareDifference: true },
        preview: expect.objectContaining({
          payload: { ...link, confirmShareDifference: true },
          after: linked,
        }),
        version: 0,
        key: expect.any(String),
        reason,
      }),
    ),
  );
  const receipt = await screen.findByText('Origem registrada.');
  await waitFor(() => expect(receipt).toHaveFocus());
  expect(screen.getByText('Origem financiada vinculada.')).toBeVisible();
});

it('preserva o rascunho ao ocultar valores e mantém visível o aviso de revisão', () => {
  const { hide } = setup();
  fillLink();
  hide(true);
  expect(screen.getByText('Origem pendente de revisão.')).toBeVisible();
  expect(screen.queryByLabelText('Valor financiado')).toBeNull();
  expect(screen.queryByText(/R\$\s*1\.200,00/)).toBeNull();
  hide(false);
  expect(screen.getByLabelText('Valor financiado')).toHaveValue('600,00');
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
});

it('com pagamento ativo só permite declarar recursos próprios, conservando a base', async () => {
  const { previewAction } = setup({ ...base, blockedReason: 'PAYMENT_HISTORY' });
  button('Editar origem');
  expect(screen.queryByRole('option', { name: 'Vincular empréstimo' })).toBeNull();
  expect(screen.queryByRole('option', { name: 'Retirar vínculo' })).toBeNull();
  fill('Ação da origem', 'OWN_FUNDS');
  fill('Justificativa', reason);
  const dialog = await review();
  fact(dialog, 'Base de acerto com recursos próprios', /R\$\s*1\.200,00/);
  expect(dialog.queryByRole('checkbox')).toBeNull();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith({
    obligationId,
    obligationVersion: 3,
    fundingVersion: 0,
    action: 'OWN_FUNDS',
  });
});
