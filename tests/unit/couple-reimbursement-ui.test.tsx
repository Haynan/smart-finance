// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { HiddenValues } from '@/components/privacy';
import CoupleReimbursements from '@/app/app/acerto/reembolsos/page';
import CoupleReimbursementDetail from '@/app/app/acerto/reembolsos/[transferId]/page';
import { ReimbursementEditor } from '@/app/app/acerto/reembolsos/reimbursement-editor';
import {
  reimbursementPreviewSchema,
  reimbursementReversalSchema,
} from '@/app/app/acerto/reembolsos/reimbursement-contract';
import {
  previewCoupleReimbursement,
  previewCoupleReimbursementReversal,
  recordCoupleReimbursement,
  reverseCoupleReimbursement,
} from '@/app/app/acerto/reembolsos/actions';

const { refresh, rpc, transfer } = vi.hoisted(() => ({
  refresh: vi.fn(),
  rpc: vi.fn(),
  transfer: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (href: string) => {
    throw new Error(`REDIRECT:${href}`);
  },
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({ client: { rpc }, membership: { household_id: correlationId } }),
}));
vi.mock('@/server/transfers', () => ({ readTransferLink: transfer }));
vi.mock('@/server/manual-catalog', () => ({
  readManualCatalog: async () => ({
    members: [
      { id: payer, name: names[0] },
      { id: receiver, name: names[1] },
    ],
  }),
}));
vi.mock('@/app/app/acerto/reembolsos/actions', () => ({
  previewCoupleReimbursement: vi.fn(),
  previewCoupleReimbursementReversal: vi.fn(),
  recordCoupleReimbursement: vi.fn(),
  reverseCoupleReimbursement: vi.fn(),
}));

const transferId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const payer = '11111111-1111-4111-8111-111111111111';
const receiver = '22222222-2222-4222-8222-222222222222';
const correlationId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const names: [string, string] = ['Pessoa B', 'Pessoa A'];
const reason = 'Reembolso sintético do saldo apurado';
const source = {
  id: transferId,
  transferVersion: 4,
  version: 0,
  fromMemberId: payer,
  toMemberId: receiver,
  paidOn: '2044-03-11',
  postingDate: null,
  amountCents: '50000',
  appliedCents: '0',
  pendingCents: '0',
  status: 'PENDING' as const,
  proofStatus: 'PROVEN' as const,
  description: 'Reembolso sintético',
};

const preview = {
  id: transferId,
  transferVersion: source.transferVersion,
  version: 0 as const,
  members: [payer, receiver] as [string, string],
  fromMemberId: payer,
  toMemberId: receiver,
  paidOn: source.paidOn,
  postingDate: '2044-03-12',
  sourceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  proofStamp: 'a'.repeat(64),
  amountCents: source.amountCents,
  appliedCents: '43000',
  excessCents: '7000',
  creditsBefore: ['-43000', '43000'] as [string, string],
  creditsAfter: ['0', '0'] as [string, string],
  creditsDelta: ['43000', '-43000'] as [string, string],
};
const active = {
  ...source,
  postingDate: preview.postingDate,
  appliedCents: '43000',
  pendingCents: '7000',
  status: 'CONFIRMED' as const,
  version: 1 as const,
};
const reversal = {
  ...preview,
  version: active.version,
  reversalDate: '2044-04-02',
  creditsBefore: preview.creditsAfter,
  creditsAfter: preview.creditsBefore,
  creditsDelta: ['-43000', '43000'] as [string, string],
};

function ok<T>(data: T, version = 1) {
  return { ok: true as const, data, version, correlationId };
}

function view(
  value: React.ComponentProps<typeof ReimbursementEditor>['source'] = source,
  hidden = false,
) {
  return (
    <HiddenValues value={hidden}>
      <ReimbursementEditor source={value} names={names} />
    </HiddenValues>
  );
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test('consulta a prévia e pede escolha humana antes de deixar excedente pendente', async () => {
  vi.mocked(previewCoupleReimbursement).mockResolvedValue(ok(preview));
  vi.mocked(recordCoupleReimbursement).mockResolvedValue(ok({ id: transferId }));
  render(view());
  fill('Justificativa', reason);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reembolso' }));
  const modal = within(await screen.findByRole('dialog', { name: 'Confirmar reembolso' }));
  expect(modal.getByRole('heading', { name: 'Confirmar reembolso' })).toHaveFocus();
  expect(modal.getByText('Valor que baixa o saldo').parentElement).toHaveTextContent(/430,00/);
  expect(modal.getByText('Excedente pendente').parentElement).toHaveTextContent(/70,00/);
  const keep = modal.getByRole('checkbox', { name: 'Manter excedente pendente' });
  expect(keep).not.toBeChecked();
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  expect(recordCoupleReimbursement).not.toHaveBeenCalled();
  expect(keep).toHaveFocus();
  expect(
    await modal.findByText('Confirme que o excedente deverá permanecer pendente.'),
  ).toBeInTheDocument();
  fireEvent.click(keep);
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Reembolso registrado.')).toHaveFocus());
  expect(recordCoupleReimbursement).toHaveBeenCalledWith(
    expect.objectContaining({ excess: 'KEEP_PENDING', reason }),
  );
});

test('revisa baixa parcial sem pedir destino de excedente e preserva rascunho em conflito', async () => {
  vi.mocked(previewCoupleReimbursement).mockResolvedValue(
    ok({
      ...preview,
      amountCents: '20000',
      appliedCents: '20000',
      excessCents: '0',
      creditsAfter: ['-23000', '23000'],
      creditsDelta: ['20000', '-20000'],
    }),
  );
  vi.mocked(recordCoupleReimbursement).mockResolvedValue({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'O saldo mudou. Revise a prévia.',
    correlationId,
  });
  render(view({ ...source, amountCents: '20000' }));
  fill('Justificativa', reason);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Revisar reembolso' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reembolso' }));
  const modal = within(await screen.findByRole('dialog'));
  expect(
    modal.queryByRole('checkbox', { name: 'Manter excedente pendente' }),
  ).not.toBeInTheDocument();
  expect(modal.getByText('Saldo após reembolso').parentElement).toHaveTextContent(/230,00/);
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  expect(await modal.findByText('O saldo mudou. Revise a prévia.')).toBeInTheDocument();
  fireEvent.click(modal.getByRole('button', { name: 'Cancelar' }));
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
  const trigger = screen.getByRole('button', { name: 'Revisar reembolso' });
  await waitFor(() => expect(trigger).toHaveFocus());
  fireEvent.click(trigger);
  expect(screen.getByRole('button', { name: 'Atualizar dados do reembolso' })).toHaveFocus();
});

test('pede data explícita para a reversão e resguarda os valores no modo oculto', async () => {
  vi.mocked(previewCoupleReimbursementReversal).mockResolvedValue(ok(reversal));
  vi.mocked(reverseCoupleReimbursement).mockResolvedValue(ok({ id: transferId }, 2));
  const { rerender } = render(view(active, true));
  expect(screen.queryByRole('button', { name: 'Revisar reversão' })).not.toBeInTheDocument();
  expect(screen.queryByText(/430,00|70,00/)).not.toBeInTheDocument();
  rerender(view(active));
  fill('Justificativa', reason);
  fill('Data contábil da reversão', '02/04/2044');
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reversão' }));
  const modal = within(
    await screen.findByRole('dialog', { name: 'Confirmar reversão do reembolso' }),
  );
  expect(modal.getByText('Data contábil da reversão').parentElement).toHaveTextContent(
    '02/04/2044',
  );
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Reversão registrada.')).toHaveFocus());
  expect(previewCoupleReimbursementReversal).toHaveBeenCalledWith(transferId, '2044-04-02');
});

test('deixa contrapartida em revisão consultável e impede confirmação sem prova processada', () => {
  render(view({ ...source, proofStatus: 'AWAITING_POSTED', paidOn: null }));
  expect(screen.getByText(/aguardando movimento processado/i)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revisar reembolso' })).not.toBeInTheDocument();
  expect(previewCoupleReimbursement).not.toHaveBeenCalled();
});

test('uma entrada isolada indica a saída a vincular e não pode baixar o saldo', () => {
  render(view({ ...source, proofStatus: 'AWAITING_OUTGOING', paidOn: null }));
  expect(screen.getByText(/vincule a saída processada/i)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revisar reembolso' })).not.toBeInTheDocument();
  expect(recordCoupleReimbursement).not.toHaveBeenCalled();
});

test('aceita registro e reversão integralmente pendentes sem criar baixa fictícia', async () => {
  const noBalance = {
    ...preview,
    appliedCents: '0',
    excessCents: preview.amountCents,
    creditsBefore: ['0', '0'] as [string, string],
    creditsAfter: ['0', '0'] as [string, string],
    creditsDelta: ['0', '0'] as [string, string],
  };
  expect(reimbursementPreviewSchema.safeParse(noBalance).success).toBe(true);
  expect(
    reimbursementReversalSchema.safeParse({ ...noBalance, version: 1, reversalDate: '2044-04-02' })
      .success,
  ).toBe(true);
  vi.mocked(previewCoupleReimbursement).mockResolvedValue(ok(noBalance));
  render(view());
  fill('Justificativa', reason);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reembolso' }));
  const modal = within(await screen.findByRole('dialog'));
  expect(modal.getByText('Valor que baixa o saldo').parentElement).toHaveTextContent(/R\$\s0,00/);
  expect(modal.getByText('Excedente pendente').parentElement).toHaveTextContent(/R\$\s500,00/);
  expect(modal.getByRole('checkbox', { name: 'Manter excedente pendente' })).not.toBeChecked();
});

test('repete a mesma chave e decisão quando o resultado do envio é incerto', async () => {
  vi.mocked(previewCoupleReimbursement).mockResolvedValue(ok(preview));
  const writer = vi.mocked(recordCoupleReimbursement);
  writer.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ok({ id: transferId }));
  render(view());
  fill('Justificativa', reason);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reembolso' }));
  const modal = within(await screen.findByRole('dialog'));
  fireEvent.click(modal.getByRole('checkbox', { name: 'Manter excedente pendente' }));
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await modal.findByText(/Resultado não confirmado/);
  expect(modal.getByRole('checkbox', { name: 'Manter excedente pendente' })).toBeDisabled();
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Reembolso registrado.')).toHaveFocus());
  expect(writer.mock.calls[1]).toEqual(writer.mock.calls[0]);
  expect(previewCoupleReimbursement).toHaveBeenCalledTimes(1);
});

test('abre a única identidade da fila e liga a prova à saída real mesmo sem contraparte', async () => {
  rpc.mockResolvedValueOnce({
    error: null,
    data: ok({ page: 2, pageSize: 20, total: 21, rows: [source] }),
  });
  const searchParams = Promise.resolve({ pagina: '2', periodo: '2044-03', ocultar: '1' });
  render(<HiddenValues value>{await CoupleReimbursements({ searchParams })}</HiddenValues>);
  expect(screen.getByRole('heading', { name: 'Reembolsos do casal' })).toBeInTheDocument();
  const href = `/app/acerto/reembolsos/${transferId}?periodo=2044-03&ocultar=1&pagina=2`;
  expect(screen.getByRole('link', { name: 'Ver reembolso' })).toHaveAttribute('href', href);
  expect(screen.getByRole('link', { name: 'Página anterior' })).toHaveAttribute(
    'href',
    '/app/acerto/reembolsos?periodo=2044-03&ocultar=1',
  );
  expect(rpc).toHaveBeenCalledWith('list_couple_reimbursement_links', { p_page: 2 });
  cleanup();
  rpc.mockResolvedValueOnce({ error: null, data: ok(active) });
  transfer.mockResolvedValueOnce({ outgoing: { id: preview.sourceId }, incoming: null });
  render(
    <HiddenValues value>
      {await CoupleReimbursementDetail({ params: Promise.resolve({ transferId }), searchParams })}
    </HiddenValues>,
  );
  expect(screen.getByRole('link', { name: 'Ver original da saída' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${preview.sourceId}?periodo=2044-03&ocultar=1`,
  );
  expect(screen.getByText('Contraparte pendente.')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Ver original da entrada' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revisar reversão' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Voltar aos reembolsos' })).toHaveAttribute(
    'href',
    '/app/acerto/reembolsos?periodo=2044-03&ocultar=1&pagina=2',
  );
});
