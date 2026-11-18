// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CardPurchasePlanEditor } from '@/app/app/contas/parcelamentos/plan-editor';
import { HiddenValues } from '@/components/privacy';
import {
  previewCardPurchasePlan,
  type CardPurchasePlanPreview,
  type CardPurchasePlanTerms,
} from '@/domain/card-purchase-plans';
import { resolveIncomeBasis } from '@/domain/money/income';
import type { ManualCatalog } from '@/server/manual-catalog';

const accountId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const categoryId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const planId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const correlationId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const members = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
] as const;
const card = {
  id: accountId,
  name: 'Cartão sintético',
  type: 'CREDIT_CARD',
  ownership: 'JOINT',
  ownerId: null,
  version: 1,
  balanceCents: null,
  balanceDate: null,
} as const;
const category = {
  id: categoryId,
  name: 'Consumo sintético',
  kind: 'CONSUMPTION',
  archived: false,
  version: 1,
} as const;
const catalog: ManualCatalog = {
  accounts: [card, { ...card, id: planId, type: 'BANK', name: 'Conta corrente' }],
  categories: [category, { ...category, id: planId, archived: true, name: 'Categoria arquivada' }],
  members: [
    { id: members[0], name: 'Integrante A' },
    { id: members[1], name: 'Integrante B' },
  ],
};
const initialTerms: CardPurchasePlanTerms = {
  accountId,
  categoryId,
  description: 'Compra sintética',
  contractDate: '2026-11-20',
  firstPeriod: '2026-12-01',
  firstDueDate: '2027-01-31',
  totalCents: '120000',
  installmentCount: 6,
  responsibility: { mode: 'HALF' },
};
const preview = (terms: CardPurchasePlanTerms) =>
  previewCardPurchasePlan(terms, resolveIncomeBasis('2026-11-01', members, []), members);
const success = { ok: true, data: { id: planId }, version: 1, correlationId } as const;
const reviewLabel = 'Revisar parcelamento';
const contractLabel = 'Data da compra';
const descriptionLabel = 'Descrição da compra';
const adoptionNumberLabel = 'Parcela desta compra';
const adoption = {
  accountId,
  transactionId: '11111111-1111-4111-8111-111111111111',
  transactionVersion: 3,
  obligationId: '22222222-2222-4222-8222-222222222222',
  obligationVersion: 2,
  description: 'Lançamento já classificado sintético',
  cents: '20000',
  period: '2027-03-01',
};
const adoptionPointer = {
  number: 4,
  transactionId: adoption.transactionId,
  transactionVersion: adoption.transactionVersion,
  obligationId: adoption.obligationId,
  obligationVersion: adoption.obligationVersion,
};
const adoptionSnapshot: NonNullable<CardPurchasePlanPreview['adoptOccurrences']>[number] = {
  ...adoptionPointer,
  approval: {
    ...preview(initialTerms).occurrences[3].approval,
    contract: undefined,
    description: adoption.description,
    dueDate: '2027-04-15',
  },
  transaction: {
    transactionId: adoption.transactionId,
    canonicalId: adoption.transactionId,
    accountId,
    version: adoption.transactionVersion,
    date: '2027-03-04',
    description: adoption.description,
    cents: adoption.cents,
    originalCents: adoption.cents,
    originalCurrency: 'BRL',
    direction: 'OUT',
    economicType: 'EXPENSE',
    categoryId,
    operatorId: null,
    reviewState: 'CONFIRMED',
    responsibility: 'SHARED',
    needsReview: false,
    importUndoneAt: null,
    obligations: [
      { id: adoption.obligationId, version: adoption.obligationVersion, cents: adoption.cents },
    ],
    provenance: [],
  },
};

function setup(source?: typeof adoption) {
  const previewAction = vi.fn<ComponentProps<typeof CardPurchasePlanEditor>['previewAction']>(
    async ({ adoptOccurrences, ...terms }) => ({
      ok: true as const,
      data: {
        ...preview(terms),
        ...(adoptOccurrences.length > 0 && { adoptOccurrences: [adoptionSnapshot] }),
      },
      version: 1,
      correlationId,
    }),
  );
  const createAction = vi
    .fn<ComponentProps<typeof CardPurchasePlanEditor>['createAction']>()
    .mockResolvedValue(success);
  const editor = (hidden: boolean, query = 'periodo=2026-11') => (
    <HiddenValues.Provider value={hidden}>
      <CardPurchasePlanEditor
        catalog={{ ...catalog }}
        adoption={source}
        query={query}
        previewAction={previewAction}
        createAction={createAction}
      />
    </HiddenValues.Provider>
  );
  const view = render(editor(false));
  return {
    previewAction,
    createAction,
    setContext: (hidden: boolean, query?: string) => view.rerender(editor(hidden, query)),
  };
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function fillDraft(chooseAccount = true) {
  if (chooseAccount) fill('Cartão', accountId);
  fill(descriptionLabel, 'Compra sintética');
  fill('Categoria', categoryId);
  fill('Primeira competência', '12/2026');
  fill('Primeiro vencimento', '31/01/2027');
  fill('Total em reais', '1.200,00');
  fill('Número de parcelas', '6');
  fill('Motivo do registro', 'Planejamento sintético');
}
function review() {
  fireEvent.click(screen.getByRole('button', { name: reviewLabel }));
  return screen.findByRole('dialog');
}
function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
}
afterEach(cleanup);

it('US-06-02: cria plano adotando a obrigação existente após escolher a parcela de forma explícita', async () => {
  const { previewAction, createAction, setContext } = setup(adoption);
  expect(screen.getByLabelText('Cartão')).toBeDisabled();
  expect(screen.getByLabelText('Cartão')).toHaveValue(accountId);
  expect(screen.getByLabelText(contractLabel)).toHaveValue('');
  expect(screen.getByLabelText(adoptionNumberLabel)).toHaveValue('');
  expect(screen.getByText(adoption.description)).toBeVisible();
  expect(screen.getByText(/Competência 03\/2027/)).toHaveTextContent('R$ 200,00');
  fillDraft(false);
  fill(contractLabel, '20/11/2026');
  fireEvent.click(screen.getByRole('button', { name: reviewLabel }));
  await waitFor(() => expect(screen.getByLabelText(adoptionNumberLabel)).toHaveFocus());
  expect(previewAction).not.toHaveBeenCalled();
  fill(adoptionNumberLabel, '7');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: reviewLabel }));
  });
  await waitFor(() => expect(screen.getByLabelText(adoptionNumberLabel)).toBeInvalid());
  expect(previewAction).not.toHaveBeenCalled();
  fill(adoptionNumberLabel, '4');
  setContext(true);
  expect(document.body).not.toHaveTextContent(adoption.description);
  setContext(false);
  expect(screen.getByLabelText(adoptionNumberLabel)).toHaveValue('4');
  const dialog = await review();
  const payload = { ...initialTerms, adoptOccurrences: [adoptionPointer] };
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(payload);
  expect(dialog).toHaveTextContent('Parcela 4 · Compra classificada');
  expect(dialog).toHaveTextContent('A classificação e o rateio originais serão preservados');
  expect(dialog).toHaveTextContent('15/04/2027');
  expect(dialog).toHaveTextContent('30/04/2027');
  expect(createAction).not.toHaveBeenCalled();
  confirm();
  await screen.findByRole('link', { name: 'Ver parcelamento registrado' });
  expect(createAction).toHaveBeenCalledExactlyOnceWith({
    payload,
    preview: { ...preview(initialTerms), adoptOccurrences: [adoptionSnapshot] },
    version: 0,
    key: expect.any(String),
    reason: 'Planejamento sintético',
  });
});

it('US-06-02: exige a data da compra independentemente das datas iniciais e restringe o catálogo', async () => {
  const { previewAction } = setup();
  fillDraft();
  expect(screen.getByLabelText(contractLabel)).toHaveValue('');
  expect(screen.queryByRole('option', { name: 'Conta corrente' })).not.toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'Categoria arquivada' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: reviewLabel }));
  await waitFor(() => expect(screen.getByLabelText(contractLabel)).toHaveFocus());
  expect(screen.getByLabelText(contractLabel)).toBeInvalid();
  expect(previewAction).not.toHaveBeenCalled();
});

it('US-06-02: mostra a prévia aprovada e grava só após confirmar o snapshot e CAS zero', async () => {
  const { previewAction, createAction } = setup();
  fillDraft();
  fill(contractLabel, '20/11/2026');
  const dialog = await review();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith({ ...initialTerms, adoptOccurrences: [] });
  expect(createAction).not.toHaveBeenCalled();
  expect(within(dialog).getByRole('heading', { name: 'Confirmar parcelamento' })).toHaveFocus();
  expect(dialog).toHaveTextContent('Total informativo');
  expect(dialog).toHaveTextContent('R$ 1.200,00');
  expect(dialog).toHaveTextContent('31/01/2027');
  expect(dialog).toHaveTextContent('30/06/2027');
  expect(dialog).toHaveTextContent('R$ 200,00');
  expect(dialog).toHaveTextContent('R$ 100,00');
  confirm();
  expect(await screen.findByRole('link', { name: 'Ver parcelamento registrado' })).toHaveAttribute(
    'href',
    `/app/contas/parcelamentos/${planId}?periodo=2026-11`,
  );
  expect(createAction).toHaveBeenCalledExactlyOnceWith({
    payload: { ...initialTerms, adoptOccurrences: [] },
    preview: preview(initialTerms),
    version: 0,
    key: expect.any(String),
    reason: 'Planejamento sintético',
  });
});

it('US-06-02: envia percentuais e valores sobre o total em unidades inteiras', async () => {
  const { previewAction } = setup();
  fillDraft();
  fill(contractLabel, '20/11/2026');
  const modes = screen.getByLabelText('Responsabilidade') as HTMLSelectElement;
  expect(Array.from(modes.options, (option) => option.value)).toEqual([
    'PERSONAL_A',
    'PERSONAL_B',
    'INCOME_RATIO',
    'HALF',
    'CUSTOM_PERCENT',
    'CUSTOM_AMOUNT',
  ]);
  fill('Responsabilidade', 'CUSTOM_PERCENT');
  fill('Percentual de Integrante A', '62,50');
  fill('Percentual de Integrante B', '37,50');
  await review();
  expect(previewAction).toHaveBeenLastCalledWith(
    expect.objectContaining({
      responsibility: { mode: 'CUSTOM_PERCENT', points: ['6250', '3750'] },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fill('Responsabilidade', 'CUSTOM_AMOUNT');
  fill('Valor de Integrante A', '1.199,99');
  fill('Valor de Integrante B', '0,01');
  await review();
  expect(previewAction).toHaveBeenLastCalledWith(
    expect.objectContaining({
      responsibility: { mode: 'CUSTOM_AMOUNT', amounts: ['119999', '1'] },
    }),
  );
});

it('US-06-02: cancelar uma prévia ou editar exige prévia nova e nova chave após resposta definitiva', async () => {
  const { previewAction, createAction } = setup();
  createAction.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'A base de renda mudou.',
    correlationId,
  });
  fillDraft();
  fill(contractLabel, '20/11/2026');
  await review();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.getByRole('button', { name: reviewLabel })).toHaveFocus());
  await review();
  expect(previewAction).toHaveBeenCalledTimes(2);
  confirm();
  expect(await screen.findByRole('alert')).toHaveTextContent('A base de renda mudou.');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fill(descriptionLabel, 'Compra sintética corrigida');
  await review();
  const firstKey = createAction.mock.calls[0][0].key;
  confirm();
  await screen.findByRole('link', { name: 'Ver parcelamento registrado' });
  expect(previewAction).toHaveBeenCalledTimes(3);
  expect(createAction).toHaveBeenLastCalledWith(
    expect.objectContaining({
      payload: expect.objectContaining({ description: 'Compra sintética corrigida' }),
      key: expect.any(String),
    }),
  );
  expect(createAction.mock.calls[1][0].key).not.toBe(firstKey);
});

it('US-06-02: oculta o rascunho e o recibo sem perder um envio pendente ou a chave de repetição', async () => {
  const { previewAction, createAction, setContext } = setup();
  let fail = () => {};
  createAction.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error('Resposta interrompida'));
      }),
  );
  fillDraft();
  fill(contractLabel, '20/11/2026');
  await review();
  confirm();
  setContext(true);
  expect(screen.queryByLabelText(descriptionLabel)).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent('R$ 1.200,00');
  await act(async () => fail());
  setContext(false, 'periodo=2027-01&perspectiva=a');
  expect(screen.getByLabelText(descriptionLabel)).toHaveValue('Compra sintética');
  expect(screen.getByLabelText(descriptionLabel)).toBeDisabled();
  await review();
  expect(previewAction).toHaveBeenCalledTimes(1);
  confirm();
  expect(await screen.findByRole('link', { name: 'Ver parcelamento registrado' })).toHaveAttribute(
    'href',
    `/app/contas/parcelamentos/${planId}?periodo=2027-01&perspectiva=a`,
  );
  expect(createAction).toHaveBeenCalledTimes(2);
  expect(createAction.mock.calls[0]).toEqual(createAction.mock.calls[1]);
  setContext(true, 'periodo=2027-01&ocultar=1');
  expect(
    screen.queryByRole('link', { name: 'Ver parcelamento registrado' }),
  ).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(correlationId);
  setContext(false, 'periodo=2027-02');
  expect(screen.getByRole('link', { name: 'Ver parcelamento registrado' })).toHaveAttribute(
    'href',
    `/app/contas/parcelamentos/${planId}?periodo=2027-02`,
  );
});

it.each(['VERSION_CONFLICT', 'PERIOD_CLOSED', 'VALIDATION_ERROR', 'IDEMPOTENCY_CONFLICT'] as const)(
  'US-06-02: preserva envio incerto durante bloqueios de sessão e destrava após %s',
  async (code) => {
    const { previewAction, createAction } = setup();
    const sessionErrors = [
      ['AUTH_REQUIRED', 'Autentique-se novamente.'],
      ['MFA_REQUIRED', 'Confirme a segurança da sessão.'],
      ['FORBIDDEN', 'A sessão não pode concluir o comando.'],
    ] as const;
    createAction.mockResolvedValueOnce({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Resultado indisponível.',
      correlationId,
    });
    for (const [code, message] of sessionErrors)
      createAction.mockResolvedValueOnce({ ok: false, code, message, correlationId });
    createAction.mockResolvedValueOnce({
      ok: false,
      code,
      message: 'Revise a prévia do parcelamento.',
      correlationId,
    });
    fillDraft();
    fill(contractLabel, '20/11/2026');
    await review();
    confirm();
    await screen.findByText(/Resultado não confirmado/);
    for (const [, message] of sessionErrors) {
      confirm();
      await screen.findByText(message);
      expect(screen.getByLabelText(descriptionLabel)).toBeDisabled();
    }
    confirm();
    await screen.findByText('Revise a prévia do parcelamento.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByLabelText(descriptionLabel)).toBeEnabled();
    expect(screen.getByLabelText(descriptionLabel)).toHaveValue('Compra sintética');
    expect(screen.getByLabelText(contractLabel)).toHaveValue('20/11/2026');
    const initialRequest = createAction.mock.calls[0][0];
    expect(createAction.mock.calls.map(([request]) => request)).toEqual(
      Array(sessionErrors.length + 2).fill(initialRequest),
    );
    await review();
    confirm();
    await screen.findByRole('link', { name: 'Ver parcelamento registrado' });
    expect(previewAction).toHaveBeenCalledTimes(2);
    expect(createAction.mock.calls.at(-1)?.[0].key).not.toBe(initialRequest.key);
  },
);

it('US-06-02: limita a contagem e exibe todas as ocorrências longas sob demanda', async () => {
  const { previewAction } = setup();
  fillDraft();
  fill(contractLabel, '20/11/2026');
  fill('Número de parcelas', '1201');
  fireEvent.click(screen.getByRole('button', { name: reviewLabel }));
  await waitFor(() => expect(screen.getByLabelText('Número de parcelas')).toBeInvalid());
  expect(previewAction).not.toHaveBeenCalled();
  fill('Número de parcelas', '1200');
  const dialog = await review();
  expect(dialog).toHaveTextContent('Parcela 1 de 1200');
  expect(dialog).toHaveTextContent('Parcela 1200 de 1200');
  expect(dialog).not.toHaveTextContent('Parcela 600 de 1200');
  fireEvent.click(within(dialog).getByText('Mostrar 1198 parcelas intermediárias'));
  expect(await within(dialog).findByText('Parcela 600 de 1200')).toBeVisible();
});
