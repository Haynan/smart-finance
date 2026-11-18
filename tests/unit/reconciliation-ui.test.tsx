// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ReconciliationQueue } from '@/app/app/conciliacao/reconciliation-queue';
import { ReconciliationCandidates } from '@/app/app/conciliacao/[obligationId]/reconciliation-candidates';
import {
  previewPaymentMatchEvidence,
  approvePaymentMatchEvidence,
} from '@/app/app/conciliacao/actions';
import { HiddenValues } from '@/components/privacy';
import type { Candidates } from '@/domain/payment-match';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/conciliacao/actions', () => ({
  previewPaymentMatchEvidence: vi.fn(),
  approvePaymentMatchEvidence: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const commitmentId = '11111111-1111-4111-8111-111111111111';
const movementA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const movementB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const movementC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const accountId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const shell = 'periodo=2070-04&perspectiva=b';
const route = '/app/conciliacao';
const pagination = {
  page: 2,
  pageSize: 20,
  total: 21,
  previousHref: `${route}?${shell}`,
  nextHref: null,
};

const obligation = {
  id,
  commitmentId,
  version: 1,
  description: 'Energia sintética',
  dueDate: '2070-04-14',
  openCents: '40000',
  expectedAccountId: accountId,
  status: 'REPORTED' as const,
  reported: { paidOn: '2070-04-16', cents: '41000', version: 1 },
};

const candidate: Candidates['rows'][number] = {
  id: movementA,
  version: 2,
  description: 'Saída sintética de energia A',
  date: '2070-04-16',
  cents: '41000',
  availableCents: '41000',
  accountId,
  accountName: 'Conta sintética A',
  blockedReason: null,
  score: 90,
  dateDistance: 2,
  amountDistance: '1000',
  tied: false,
  evidenceKinds: ['ALIAS'],
  factors: [
    { kind: 'REFERENCE', points: 40 },
    { kind: 'BENEFICIARY', points: 30 },
    { kind: 'ACCOUNT', points: 10 },
    { kind: 'DATE_NEAR', points: 10 },
  ],
};

function candidates(props: Partial<React.ComponentProps<typeof ReconciliationCandidates>> = {}) {
  return (
    <ReconciliationCandidates
      obligation={obligation}
      suggestions={[candidate]}
      searchResults={null}
      shell={shell}
      {...props}
    />
  );
}

it('mostra saldo e informe na fila e preserva o contexto do detalhe', () => {
  const queue = (hidden: boolean) => (
    <HiddenValues.Provider value={hidden}>
      <ReconciliationQueue rows={[obligation]} shell={shell} pagination={pagination} />
    </HiddenValues.Provider>
  );
  const { rerender } = render(queue(false));
  const card = within(screen.getByRole('list', { name: 'Obrigações para conciliar' }));
  expect(card.getByText('Energia sintética')).toBeVisible();
  expect(card.getByText('Aguardando conciliação')).toBeVisible();
  expect(card.getByText(/R\$\s*400,00/)).toBeVisible();
  const link = card.getByRole('link', {
    name: 'Conferir pagamentos: Energia sintética',
  });
  expect(link).toHaveAttribute('href', `${route}/${id}?${shell}&pagina=2`);
  rerender(queue(true));
  expect(card.queryByText(/400,00|410,00/)).toBeNull();
  expect(link).toHaveAttribute('href', `${route}/${id}?${shell}&pagina=2&ocultar=1`);
});

it('explica os 90 pontos, compara R$ 10,00 a explicar e mantém o informe separado', () => {
  const { rerender } = render(
    <HiddenValues.Provider value={false}>{candidates()}</HiddenValues.Provider>,
  );
  const radio = screen.getByRole('radio', {
    name: /Saída sintética de energia A/,
  });
  expect(radio).not.toBeChecked();
  expect(screen.getByText('Correspondência forte')).toBeVisible();
  expect(screen.getByText('90 pontos')).toBeVisible();
  for (const summary of screen.getAllByText('Fatores da correspondência'))
    summary.closest('details')!.open = true;
  expect(screen.getByText('Referência confirmada').closest('li')).toHaveTextContent('40 pontos');
  expect(screen.getByText('Beneficiário confirmado').closest('li')).toHaveTextContent('30 pontos');
  expect(screen.getByText('Aguardando conciliação')).toBeVisible();
  fireEvent.click(radio);
  const comparison = within(screen.getByRole('region', { name: 'Diferença a explicar' }));
  expect(comparison.getByText(/R\$\s*10,00/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /confirmar vínculo|quitar/i })).toBeNull();
  rerender(<HiddenValues.Provider value>{candidates()}</HiddenValues.Provider>);
  expect(screen.queryByText(/90 pontos|400,00|410,00|10,00|Correspondência forte/)).toBeNull();
  expect(screen.queryByLabelText('Tipo de evidência')).toBeNull();
  expect(screen.queryByRole('region', { name: /diferença/i })).toBeNull();
  const query = new FormData(
    screen.getByRole('form', {
      name: 'Buscar no histórico',
    }) as HTMLFormElement,
  );
  expect(query.get('ocultar')).toBe('1');
});

it('mantém candidatos empatados distintos e exige seleção do integrante', () => {
  const peers = [
    { ...candidate, tied: true },
    {
      ...candidate,
      id: movementB,
      description: 'Saída sintética de energia B',
      tied: true,
    },
  ];
  render(candidates({ suggestions: peers }));
  expect(screen.getAllByText('Empate na pontuação').length).toBeGreaterThan(0);
  const first = screen.getByRole('radio', {
    name: /Saída sintética de energia A/,
  });
  const second = screen.getByRole('radio', {
    name: /Saída sintética de energia B/,
  });
  expect(first).not.toBeChecked();
  expect(second).not.toBeChecked();
  fireEvent.click(second);
  expect(first).not.toBeChecked();
  expect(second).toBeChecked();
  expect(
    within(screen.getByRole('region', { name: 'Movimento' })).getByText(peers[1].description),
  ).toBeVisible();
});

it('mostra resultados do histórico sem classificação de sugestão ou empate', () => {
  render(
    candidates({
      searchResults: {
        rows: [
          candidate,
          { ...candidate, id: movementB, description: 'Saída sintética equivalente' },
        ],
        pagination,
      },
    }),
  );
  expect(screen.getAllByRole('radio')).toHaveLength(2);
  expect(screen.queryAllByText('Correspondência forte')).toHaveLength(0);
  expect(screen.queryByText('Empate na pontuação')).toBeNull();
  expect(screen.queryByText(/90 pontos/)).toBeNull();
});

it('explica por que o agendamento na busca ampliada não pode ser selecionado', () => {
  const blocked = {
    ...candidate,
    id: movementC,
    description: 'Agendamento sintético',
    blockedReason: 'NOT_POSTED' as const,
    score: 0,
    factors: [],
    evidenceKinds: [],
  };
  render(
    candidates({
      suggestions: [],
      searchResults: { rows: [blocked], pagination },
    }),
  );
  expect(screen.getByText('Movimento bancário pendente')).toBeVisible();
  const option = screen.queryByRole('radio', { name: /Agendamento sintético/ });
  expect(!option || option.hasAttribute('disabled')).toBe(true);
});

it('encontra no histórico um movimento elegível antes da janela inicial', () => {
  const outside = {
    ...candidate,
    date: '2070-04-06',
    dateDistance: 8,
    score: 10,
    factors: [{ kind: 'ACCOUNT' as const, points: 10 }],
  };
  render(
    candidates({
      suggestions: [],
      searchResults: { rows: [outside], pagination },
    }),
  );
  expect(screen.getByRole('region', { name: 'Resultados da busca' })).toBeVisible();
  const form = within(screen.getByRole('form', { name: 'Buscar no histórico' }));
  expect(form.getByLabelText('Data inicial')).toBeEnabled();
  expect(form.getByLabelText('Data final')).toBeEnabled();
  expect(form.getByRole('button', { name: 'Buscar no histórico' })).toBeEnabled();
  expect(screen.getByText(/^06\/04\/2070/)).toBeVisible();
  const result = screen.getByRole('radio', {
    name: /Saída sintética de energia A/,
  });
  expect(result).toBeEnabled();
  expect(screen.queryByText('0 pontos')).toBeNull();
});

it('mostra que o pagamento provisório aguarda conciliação sem inventar um informe', () => {
  render(candidates({ obligation: { ...obligation, reported: null } }));
  const expected = within(screen.getByRole('region', { name: 'Obrigação' }));
  expect(expected.getByText('Aguardando conciliação')).toBeVisible();
  expect(expected.queryByText('Pagamento informado')).toBeNull();
});

it.each([
  { evidenceVersion: 0, effect: /cadastra uma evidência/ },
  { evidenceVersion: 2, effect: /substitui a evidência anterior deste tipo/ },
])(
  'explica a versão $evidenceVersion e repete a confirmação com a mesma chave',
  async ({ evidenceVersion, effect }) => {
    const payload = {
      obligationId: id,
      obligationVersion: 1,
      transactionId: movementA,
      transactionVersion: 2,
      kind: 'ALIAS' as const,
    };
    const review = {
      payload,
      commitmentId,
      evidenceVersion,
      proofStamp: 'f'.repeat(64),
      proofLabel: 'Descrição sintética exibida na prévia',
    };
    const preview = vi.mocked(previewPaymentMatchEvidence);
    preview.mockResolvedValueOnce({
      ok: true,
      data: review,
      version: 1,
      correlationId: crypto.randomUUID(),
    });
    const save = vi.mocked(approvePaymentMatchEvidence);
    save.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      ok: true,
      data: { id: commitmentId },
      version: evidenceVersion + 1,
      correlationId: crypto.randomUUID(),
    });
    render(candidates());
    fireEvent.click(screen.getByRole('radio', { name: /Saída sintética de energia A/ }));
    fireEvent.change(screen.getByLabelText('Tipo de evidência'), {
      target: { value: 'ALIAS' },
    });
    fireEvent.change(screen.getByLabelText('Justificativa'), {
      target: { value: 'Descrição sintética do fornecedor' },
    });
    const trigger = screen.getByRole('button', { name: 'Prévia da evidência' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', {
      name: 'Confirmar evidência da correspondência',
    });
    expect(within(dialog).getByText(review.proofLabel)).toBeVisible();
    const scope = within(dialog).getByText(effect);
    expect(scope).toHaveTextContent('todo o compromisso, inclusive em outras competências');
    expect(preview).toHaveBeenCalledWith(payload);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Resultado não confirmado');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByText('Alteração registrada.')).toBeVisible();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
    expect(save.mock.calls[0][0]).toMatchObject({
      payload,
      preview: review,
      reason: 'Descrição sintética do fornecedor',
    });
  },
);

it('preserva a justificativa e não oferece confirmação quando a prévia perde acesso', async () => {
  vi.mocked(previewPaymentMatchEvidence).mockResolvedValueOnce({
    ok: false,
    code: 'FORBIDDEN',
    message: 'A sessão precisa de acesso vigente às finanças.',
    correlationId: crypto.randomUUID(),
  });
  render(candidates());
  fireEvent.click(screen.getByRole('radio', { name: /Saída sintética de energia A/ }));
  fireEvent.change(screen.getByLabelText('Tipo de evidência'), {
    target: { value: 'ALIAS' },
  });
  const reason = screen.getByLabelText('Justificativa');
  fireEvent.change(reason, {
    target: { value: 'Descrição sintética do fornecedor' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da evidência' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('A sessão precisa de acesso vigente');
  expect(reason).toHaveValue('Descrição sintética do fornecedor');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(approvePaymentMatchEvidence).not.toHaveBeenCalled();
});
