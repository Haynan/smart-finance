// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThirdPartyCardEditor } from '@/app/app/compromissos/terceiros/cartoes/nova/card-editor';
import { HiddenValues } from '@/components/privacy';
import type { ThirdPartyCardPayload, ThirdPartyCardPreview } from '@/domain/third-party-card';
import { installmentDates } from '@/domain/dates/calendar';

const id = (value: string) => '00000000-0000-4000-8000-' + value.padStart(12, '0');
const memberIds: [string, string] = [id('1'), id('2')];
const members = [
  { id: memberIds[0], name: 'Integrante A' },
  { id: memberIds[1], name: 'Integrante B' },
] as const;
const categories = [{ id: id('3'), name: 'Equipamentos sintéticos' }];
const cardId = id('4');
const correlationId = id('5');
const shell = 'periodo=2026-12&perspectiva=casal';
const reason = 'Compra sintética no cartão de terceiro';
const e04: ThirdPartyCardPayload = {
  description: 'Compra sintética parcelada',
  creditor: { kind: 'NEW', name: 'Titular sintético' },
  categoryId: categories[0].id,
  acquiredOn: '2026-11-20',
  acquisitionCents: '240000',
  chargesCents: '0',
  responsibility: { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] },
  acquisition: { firstDueDate: '2026-12-10', installmentCount: 6 },
  repayment: { firstDueDate: '2026-12-10', installmentCount: 6 },
};
const e05: ThirdPartyCardPayload = {
  ...e04,
  repayment: { firstDueDate: '2027-01-15', installmentCount: 3 },
};

function previewFixture(payload: ThirdPartyCardPayload): ThirdPartyCardPreview {
  const plan = ({ firstDueDate, installmentCount }: ThirdPartyCardPayload['acquisition']) => {
    const dates = installmentDates(firstDueDate, installmentCount);
    const perInstallment = 240000n / BigInt(installmentCount);
    const shares: [string, string] = [(perInstallment * 7n) / 10n, (perInstallment * 3n) / 10n].map(
      String,
    ) as [string, string];
    return {
      totalCents: payload.acquisitionCents,
      firstDueDate,
      lastDueDate: dates[dates.length - 1],
      shares: ['168000', '72000'] as [string, string],
      installments: dates.map((dueDate, index) => ({
        sequence: index + 1,
        period: dueDate.slice(0, 7) + '-01',
        dueDate,
        cents: perInstallment.toString(),
        shares,
        chargeCents: '0',
      })),
    };
  };
  return {
    payload,
    members: memberIds,
    incomeBasis: null,
    acquisition: plan(payload.acquisition),
    repayment: plan(payload.repayment),
  };
}

function setup(civilToday = '2026-11-21') {
  const previewAction = vi.fn(async (payload: ThirdPartyCardPayload) => ({
    ok: true as const,
    data: previewFixture(payload),
    version: 1,
    correlationId,
  }));
  const createAction = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { id: cardId }, version: 1, correlationId });
  const component = (hidden: boolean) => (
    <HiddenValues.Provider value={hidden}>
      <ThirdPartyCardEditor
        creditors={[]}
        members={members}
        categories={categories}
        shell={shell}
        civilToday={civilToday}
        previewAction={previewAction}
        createAction={createAction}
      />
    </HiddenValues.Provider>
  );
  const { rerender } = render(component(false));
  return {
    previewAction,
    createAction,
    setHidden: (hidden: boolean) => rerender(component(hidden)),
  };
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function fillBase() {
  fill('Descrição', e04.description);
  fill('Titular do cartão', 'NEW');
  fill('Nome do titular', 'Titular sintético');
  fill('Categoria de consumo', categories[0].id);
  fill('Data da compra', '20/11/2026');
  fill('Valor da compra', '2.400,00');
  fill('Encargos do reembolso', '0,00');
  fill('Primeiro vencimento da compra', '10/12/2026');
  fill('Parcelas da compra', '6');
  fill('Responsabilidade', 'CUSTOM_PERCENT');
  fill('Percentual de Integrante A', '70');
  fill('Percentual de Integrante B', '30');
  fill('Justificativa', reason);
}
async function review() {
  click('Prévia da compra');
  const dialog = within(
    await screen.findByRole('dialog', { name: 'Confirmar compra no cartão de terceiro' }),
  );
  expect(
    dialog.getByRole('heading', { name: 'Confirmar compra no cartão de terceiro' }),
  ).toHaveFocus();
  return dialog;
}
function fact(scope: ReturnType<typeof within>, label: string, expected: string | RegExp) {
  expect(scope.getByText(label).parentElement).toHaveTextContent(expected);
}

afterEach(cleanup);

it('E04: copia o calendário por padrão, mantém seis parcelas e apresenta o rateio 70/30', async () => {
  const { previewAction, createAction } = setup();
  fillBase();
  expect(screen.getByRole('checkbox', { name: 'Usar o calendário da compra' })).toBeChecked();
  expect(screen.getByLabelText('Primeiro vencimento do reembolso')).toHaveValue('10/12/2026');
  expect(screen.getByLabelText('Parcelas do reembolso')).toHaveValue(6);
  expect(screen.getByLabelText('Parcelas do reembolso')).toHaveAttribute('readonly');
  const dialog = await review();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(e04);
  expect(createAction).not.toHaveBeenCalled();
  const acquisition = within(dialog.getByRole('region', { name: 'Calendário da compra' }));
  const repayment = within(dialog.getByRole('region', { name: 'Calendário do reembolso' }));
  fact(acquisition, 'Total da compra', /R\$\s*2\.400,00/);
  fact(repayment, 'Total do reembolso', /R\$\s*2\.400,00/);
  fact(acquisition, 'Último vencimento', '10/05/2027');
  fact(repayment, 'Último vencimento', '10/05/2027');
  expect(acquisition.getByRole('list', { name: 'Parcelas da compra' }).children).toHaveLength(6);
  expect(repayment.getByRole('list', { name: 'Parcelas do reembolso' }).children).toHaveLength(6);
  const first = within(repayment.getAllByRole('listitem')[0]);
  fact(first, 'Integrante A', /R\$\s*280,00/);
  fact(first, 'Integrante B', /R\$\s*120,00/);
});

it('E05: mantém aquisição e reembolso independentes, preserva privacidade e só grava com confirmação', async () => {
  const { previewAction, createAction, setHidden } = setup();
  fillBase();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Usar o calendário da compra' }));
  expect(screen.getByLabelText('Parcelas do reembolso')).not.toHaveAttribute('readonly');
  expect(screen.getByLabelText('Parcelas do reembolso')).toHaveValue(6);
  fill('Primeiro vencimento do reembolso', '15/01/2027');
  fill('Parcelas do reembolso', '3');
  fill('Primeiro vencimento da compra', '11/12/2026');
  expect(screen.getByLabelText('Primeiro vencimento do reembolso')).toHaveValue('15/01/2027');
  fill('Primeiro vencimento da compra', '10/12/2026');
  setHidden(true);
  expect(screen.queryByLabelText('Valor da compra')).toBeNull();
  expect(screen.queryByText(/R\$\s*2\.400,00/)).toBeNull();
  setHidden(false);
  expect(screen.getByLabelText('Parcelas do reembolso')).toHaveValue(3);
  const dialog = await review();
  const acquisition = within(dialog.getByRole('region', { name: 'Calendário da compra' }));
  const repayment = within(dialog.getByRole('region', { name: 'Calendário do reembolso' }));
  expect(acquisition.getAllByRole('listitem')).toHaveLength(6);
  expect(repayment.getAllByRole('listitem')).toHaveLength(3);
  expect(acquisition.getByText(/Competência 04\/2027/)).toBeVisible();
  expect(repayment.getByText(/Competência 03\/2027/)).toBeVisible();
  fact(acquisition, 'Último vencimento', '10/05/2027');
  fact(repayment, 'Último vencimento', '15/03/2027');
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(e05);
  expect(createAction).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(createAction).toHaveBeenCalledWith(
    expect.objectContaining({ payload: e05, reason, version: 0, key: expect.any(String) }),
  );
  const receipt = await screen.findByText('Compra registrada.');
  await waitFor(() => expect(receipt).toHaveFocus());
  expect(screen.getByRole('link', { name: 'Ver compra' })).toHaveAttribute(
    'href',
    `/app/compromissos/terceiros/cartoes/${cardId}?${shell}`,
  );
});

it('exige categoria e limita cada calendário a 360 parcelas com foco no campo', async () => {
  const { previewAction } = setup();
  fillBase();
  fill('Categoria de consumo', '');
  click('Prévia da compra');
  expect(await screen.findByRole('alert')).toHaveTextContent(/categoria de consumo/i);
  expect(screen.getByLabelText('Categoria de consumo')).toHaveFocus();
  fill('Categoria de consumo', categories[0].id);
  fill('Parcelas da compra', '361');
  click('Prévia da compra');
  expect(await screen.findByRole('alert')).toHaveTextContent(/1.*360/);
  expect(screen.getByLabelText('Parcelas da compra')).toHaveFocus();
  fill('Parcelas da compra', '6');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Usar o calendário da compra' }));
  fill('Parcelas do reembolso', '361');
  click('Prévia da compra');
  expect(await screen.findByRole('alert')).toHaveTextContent(/1.*360/);
  expect(screen.getByLabelText('Parcelas do reembolso')).toHaveFocus();
  expect(previewAction).not.toHaveBeenCalled();
});

it('avisa que o primeiro reembolso está no passado e permite confirmação após prévia autorizada', async () => {
  const { createAction } = setup('2026-12-11');
  fillBase();
  expect(screen.getByText('O primeiro vencimento do reembolso está no passado.')).toBeVisible();
  const dialog = await review();
  expect(dialog.getByText('O primeiro vencimento do reembolso está no passado.')).toBeVisible();
  expect(createAction).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByText('Compra registrada.')).toBeVisible();
});
