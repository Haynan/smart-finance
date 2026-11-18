// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CardPurchaseMatchEditor } from '@/app/app/contas/parcelamentos/match-editor';
import { HiddenValues } from '@/components/privacy';
import { previewCardPurchasePlan } from '@/domain/card-purchase-plans';
import { resolveIncomeBasis } from '@/domain/money/income';

type Props = ComponentProps<typeof CardPurchaseMatchEditor>;
const id = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
const planId = id('1');
const occurrenceId = id('2');
const matchId = id('3');
const correlationId = id('4');
const obligationId = id('5');
const candidate = {
  id: id('6'),
  version: 3,
  description: 'Compra importada sintética',
  date: '2026-12-03',
  cents: '20000',
  installmentNumber: null,
  needsReview: false,
  source: 'CSV' as const,
};
const second = { ...candidate, id: id('7'), description: 'Outro lançamento sintético' };
const withoutConversion = {
  ...candidate,
  id: id('8'),
  description: 'Movimento em moeda estrangeira',
  cents: null,
  needsReview: true,
};
const names: [string, string] = ['Integrante A', 'Integrante B'];
const members = [id('a'), id('b')] as const;
const terms = {
  accountId: id('c'),
  categoryId: id('d'),
  description: 'Compra prevista sintética',
  totalCents: '40000',
  contractDate: '2026-11-28',
  firstPeriod: '2026-12-01',
  firstDueDate: '2026-12-31',
  installmentCount: 2,
  responsibility: { mode: 'HALF' },
};
const [first, next] = previewCardPurchasePlan(
  terms,
  resolveIncomeBasis('2026-11-01', members, []),
  members,
).occurrences.map((occurrence) => occurrence.approval);
const payload = {
  occurrenceId,
  transactionId: candidate.id,
  transactionVersion: 3,
  decision: 'CONFIRM_MATCH',
} as const;
const receipt = {
  ok: true,
  version: 5,
  correlationId,
  data: { id: matchId, occurrenceId },
} as const;
const transaction = {
  transactionId: candidate.id,
  canonicalId: candidate.id,
  accountId: terms.accountId,
  version: candidate.version,
  date: candidate.date,
  description: candidate.description,
  cents: candidate.cents,
  originalCents: candidate.cents,
  originalCurrency: 'BRL',
  direction: 'OUT',
  economicType: 'UNCLASSIFIED',
  categoryId: null,
  operatorId: null,
  reviewState: 'UNREVIEWED',
  responsibility: 'UNASSIGNED',
  needsReview: false,
  importUndoneAt: null,
  obligations: [],
  provenance: [],
} as const;
const releasePreview = {
  matchId,
  occurrenceId,
  occurrenceVersion: 5,
  transactionId: candidate.id,
  obligationId,
  transaction: { ...transaction, obligations: [], provenance: [] },
  forecast: { id: obligationId, version: 2, approval: first },
};

function setup(activeMatch: Props['activeMatch'] = null) {
  const previewAction = vi.fn<Props['previewAction']>(async (request) => ({
    ok: true,
    version: 4,
    correlationId,
    data: {
      ...request,
      occurrenceVersion: 4,
      planId,
      planVersion: 1,
      transaction: releasePreview.transaction,
      forecast: { id: obligationId, version: 2, approval: first },
      existing: null,
      replacements: [],
      difference: ['0', '0'],
      activeMatchId: null,
    },
  }));
  const saveAction = vi.fn<Props['saveAction']>().mockResolvedValue(receipt);
  const releasePreviewAction = vi.fn<Props['releasePreviewAction']>().mockResolvedValue({
    ok: true,
    version: 5,
    correlationId,
    data: releasePreview,
  });
  const releaseAction = vi.fn<Props['releaseAction']>().mockResolvedValue(receipt);
  const editor = (hidden: boolean, candidates: Props['candidates'], query: string) => (
    <HiddenValues.Provider value={hidden}>
      <CardPurchaseMatchEditor
        planId={planId}
        occurrenceId={occurrenceId}
        activeMatch={activeMatch}
        candidates={candidates}
        names={names}
        query={query}
        previewAction={previewAction}
        saveAction={saveAction}
        releasePreviewAction={releasePreviewAction}
        releaseAction={releaseAction}
      />
    </HiddenValues.Provider>
  );
  const view = render(editor(false, [candidate, second, withoutConversion], 'periodo=2026-12'));
  return {
    previewAction,
    saveAction,
    releasePreviewAction,
    releaseAction,
    context: ({
      hidden = false,
      candidates = [candidate, second, withoutConversion],
      query = 'periodo=2026-12',
    } = {}) => view.rerender(editor(hidden, candidates, query)),
  };
}

function candidateButton(description: string) {
  return within(screen.getByRole('table')).getByRole('button', {
    name: `Selecionar ${description}`,
  });
}
function selectCandidate() {
  fireEvent.click(candidateButton(candidate.description));
}
function fillReason() {
  fireEvent.change(screen.getByLabelText('Motivo do registro'), {
    target: { value: '  Conferência sintética  ' },
  });
}
function review(label = 'Revisar vínculo') {
  fireEvent.click(screen.getByRole('button', { name: label }));
  return screen.findByRole('dialog');
}
function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
}
afterEach(cleanup);

it('US-06-02: exige escolha explícita, identifica numeral ausente e bloqueia lançamento sem conversão', async () => {
  const { previewAction } = setup();
  expect(
    within(screen.getByRole('table')).getAllByText(/Número da parcela não confirmado/),
  ).toHaveLength(3);
  expect(
    within(screen.getByRole('table')).getByText('Conversão em reais ausente'),
  ).toBeInTheDocument();
  expect(candidateButton(withoutConversion.description)).toBeDisabled();
  expect(candidateButton(candidate.description)).toHaveAttribute('aria-pressed', 'false');
  expect(
    within(screen.getByRole('table')).getByRole('link', { name: candidate.description }),
  ).toHaveAttribute('href', `/app/lancamentos/${candidate.id}?periodo=2026-12`);
  fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Selecione um lançamento');
  expect(previewAction).not.toHaveBeenCalled();
});

it('US-06-02: confirma um único lançamento com snapshot, versão da ocorrência e motivo', async () => {
  const { previewAction, saveAction } = setup();
  selectCandidate();
  fillReason();
  const dialog = await review();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith(payload);
  expect(saveAction).not.toHaveBeenCalled();
  expect(
    within(dialog).getByRole('heading', { name: 'Confirmar vínculo da parcela' }),
  ).toHaveFocus();
  expect(dialog).toHaveTextContent(candidate.description);
  expect(dialog).toHaveTextContent('Previsão do plano');
  confirm();
  expect(await screen.findByRole('link', { name: 'Voltar ao parcelamento' })).toHaveAttribute(
    'href',
    `/app/contas/parcelamentos/${planId}?periodo=2026-12`,
  );
  expect(saveAction).toHaveBeenCalledExactlyOnceWith({
    payload,
    preview: expect.objectContaining({ transaction, occurrenceVersion: 4 }),
    version: 4,
    key: expect.any(String),
    reason: 'Conferência sintética',
  });
});

it('US-06-02: só recompõe por consentimento explícito e expõe a diferença e o antes/depois', async () => {
  const { previewAction } = setup();
  const result = await previewAction(payload);
  if (!result.ok) throw new Error(result.message);
  previewAction.mockClear();
  previewAction.mockResolvedValueOnce({
    ok: true,
    version: 4,
    correlationId,
    data: {
      ...result.data,
      decision: 'ADOPT_EXISTING_AND_REPLAN_OPEN',
      difference: ['1', '-1'],
      existing: { id: id('9'), version: 1, approval: { ...first, shares: ['10001', '9999'] } },
      replacements: [
        {
          occurrenceId: id('e'),
          occurrenceVersion: 2,
          sequence: 2,
          obligationId: id('f'),
          obligationVersion: 2,
          before: next,
          after: { ...next, shares: ['9999', '10001'] },
        },
      ],
    },
  });
  selectCandidate();
  fillReason();
  const optIn = screen.getByRole('checkbox', { name: /recompor parcelas futuras livres/i });
  expect(optIn).not.toBeChecked();
  fireEvent.click(optIn);
  const dialog = await review();
  expect(previewAction).toHaveBeenCalledExactlyOnceWith({
    ...payload,
    decision: 'ADOPT_EXISTING_AND_REPLAN_OPEN',
  });
  expect(dialog).toHaveTextContent('Diferença de responsabilidade');
  expect(dialog).toHaveTextContent('-R$ 0,01');
  fireEvent.click(within(dialog).getByText('Conferir 1 parcela recomposta'));
  expect(await within(dialog).findByText('Parcela 2')).toBeVisible();
  expect(dialog).toHaveTextContent('Antes');
  expect(dialog).toHaveTextContent('Depois');
  expect(dialog).toHaveTextContent('R$ 99,99');
  expect(dialog).toHaveTextContent('R$ 100,01');
});

it('US-06-02: descarta seleção fora da página e mantém o motivo digitado', async () => {
  const { context, previewAction } = setup();
  fillReason();
  selectCandidate();
  context({ candidates: [second], query: 'periodo=2026-12&candidatosPagina=2' });
  context();
  expect(candidateButton(candidate.description)).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByLabelText('Motivo do registro')).toHaveValue('  Conferência sintética  ');
  fireEvent.click(screen.getByRole('button', { name: 'Revisar vínculo' }));
  await screen.findByRole('alert');
  expect(previewAction).not.toHaveBeenCalled();
});

it('US-06-02: oculta a conferência e repete o mesmo envio incerto depois de mudar de página', async () => {
  const { context, previewAction, saveAction } = setup();
  let fail = () => {};
  saveAction.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error('Resposta interrompida'));
      }),
  );
  selectCandidate();
  fillReason();
  await review();
  confirm();
  context({ hidden: true, candidates: [second] });
  expect(document.body).not.toHaveTextContent(candidate.description);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await act(async () => fail());
  context({ candidates: [second], query: 'periodo=2027-01' });
  expect(screen.getByLabelText('Motivo do registro')).toBeDisabled();
  expect(await review()).toHaveTextContent(candidate.description);
  confirm();
  const back = await screen.findByRole('link', { name: 'Voltar ao parcelamento' });
  expect(back).toHaveAttribute('href', `/app/contas/parcelamentos/${planId}?periodo=2027-01`);
  expect(previewAction).toHaveBeenCalledTimes(1);
  expect(saveAction).toHaveBeenCalledTimes(2);
  expect(saveAction.mock.calls[0]).toEqual(saveAction.mock.calls[1]);
  context({ hidden: true });
  expect(document.body).not.toHaveTextContent(correlationId);
  context();
  expect(screen.getByRole('link', { name: 'Voltar ao parcelamento' })).toBeVisible();
});

it('US-06-02: libera somente a referência após prévia e confirmação da versão', async () => {
  const { releasePreviewAction, releaseAction, saveAction } = setup({
    id: matchId,
    transactionId: candidate.id,
  });
  expect(screen.getByRole('link', { name: 'Ver lançamento vinculado' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${candidate.id}?periodo=2026-12`,
  );
  fillReason();
  const dialog = await review('Revisar liberação');
  expect(releasePreviewAction).toHaveBeenCalledExactlyOnceWith(matchId);
  expect(releaseAction).not.toHaveBeenCalled();
  expect(dialog).toHaveTextContent('Somente a referência será liberada');
  expect(dialog).toHaveTextContent(
    /compra, a classificação, a obrigação efetiva e a aposentadoria da previsão/i,
  );
  confirm();
  await screen.findByText('Referência liberada.');
  expect(releaseAction).toHaveBeenCalledExactlyOnceWith({
    payload: matchId,
    preview: releasePreview,
    version: 5,
    key: expect.any(String),
    reason: 'Conferência sintética',
  });
  expect(saveAction).not.toHaveBeenCalled();
});

it.each(['VERSION_CONFLICT', 'PERIOD_CLOSED', 'VALIDATION_ERROR'] as const)(
  'US-06-02: libera nova conferência se a repetição recebe %s',
  async (code) => {
    const { previewAction, saveAction } = setup();
    saveAction
      .mockResolvedValueOnce({
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Resposta desconhecida.',
        correlationId,
      })
      .mockResolvedValueOnce({
        ok: false,
        code,
        message: 'Revise a referência da parcela.',
        correlationId,
      });
    selectCandidate();
    fillReason();
    await review();
    confirm();
    await screen.findByText(/Resultado não confirmado/);
    confirm();
    await screen.findByText('Revise a referência da parcela.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByLabelText('Motivo do registro')).toBeEnabled();
    expect(screen.getByLabelText('Motivo do registro')).toHaveValue('  Conferência sintética  ');
    await review();
    confirm();
    await screen.findByText('Vínculo registrado.');
    expect(previewAction).toHaveBeenCalledTimes(2);
    expect(saveAction.mock.calls[0][0]).toEqual(saveAction.mock.calls[1][0]);
    expect(saveAction.mock.calls[2][0].key).not.toBe(saveAction.mock.calls[0][0].key);
  },
);
