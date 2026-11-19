// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { HiddenValues } from '@/components/privacy';
import { PeriodClosureEditor } from '@/app/app/acerto/fechamento/period-closure-editor';
import { periodClosureSchema } from '@/app/app/acerto/fechamento/closure-contract';
import { closePeriod, reopenPeriod } from '@/app/app/acerto/fechamento/actions';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/acerto/fechamento/actions', () => ({
  closePeriod: vi.fn(),
  reopenPeriod: vi.fn(),
}));

const closureId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const eventId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const period = '2047-04-01';
const time = '2047-05-01T14:00:00Z';
const stamp = 'c'.repeat(64);
const reason = 'Pendências sintéticas revisadas pelo casal';
const names: [string, string] = ['Pessoa A', 'Pessoa B'];
const shell = 'periodo=2047-04';
const checks = [
  { kind: 'UNCLASSIFIED', count: 0, cents: null, required: false },
  { kind: 'FUNDING', count: 0, cents: null, required: false },
  { kind: 'DIFFERENCES', count: 0, cents: null, required: false },
  { kind: 'REPORTED', count: 0, cents: null, required: false },
  { kind: 'INCOME', count: 1, cents: null, required: true },
  { kind: 'OPEN_OBLIGATIONS', count: 2, cents: '18000', required: true },
  { kind: 'PROVISIONAL', count: 0, cents: null, required: false },
  { kind: 'REIMBURSEMENTS', count: 0, cents: null, required: false },
  { kind: 'REIMBURSEMENT_EXCESS', count: 0, cents: null, required: false },
  { kind: 'BANK_EXCESS', count: 0, cents: null, required: false },
  { kind: 'CARD_EXCESS', count: 0, cents: null, required: false },
  { kind: 'INTEGRITY', count: 0, cents: null, required: false },
] as const;
const opened = {
  id: null,
  period,
  version: 0,
  status: 'OPEN' as const,
  closedAt: null,
  reopenedAt: null,
  stamp,
  checks: [...checks],
  accepted: [],
  snapshot: null,
  history: [],
};
const zeros: [string, string] = ['0', '0'];
const closed = {
  ...opened,
  id: closureId,
  version: 1,
  status: 'CLOSED' as const,
  closedAt: time,
  stamp: null,
  accepted: ['INCOME', 'OPEN_OBLIGATIONS'] as ('INCOME' | 'OPEN_OBLIGATIONS')[],
  snapshot: {
    settlement: {
      period,
      members: [a, b] as [string, string],
      previousCredit: zeros,
      confirmed: {
        paid: ['86000', '0'] as [string, string],
        contributions: ['86000', '0'] as [string, string],
        responsibility: ['43000', '43000'] as [string, string],
        advance: ['43000', '-43000'] as [string, string],
        opening: zeros,
        reimbursed: zeros,
        periodCredit: ['43000', '-43000'] as [string, string],
        endingCredit: ['43000', '-43000'] as [string, string],
      },
      forecast: {
        approvedDue: ['9000', '9000'] as [string, string],
        projectedDue: zeros,
        externalOpenCents: '0',
        unknownCount: 0,
      },
      provisional: { count: 0, credits: zeros },
      pending: {
        unclassified: 0,
        funding: 0,
        differences: 0,
        reported: 0,
        cardCents: '0',
        bankCents: '0',
        reimbursements: 0,
        reimbursementCents: '0',
      },
    },
    incomeBasis: {
      status: 'projection' as const,
      period,
      sourcePeriod: '2047-03-01',
      members: [a, b] as [string, string],
      weights: ['800000', '200000'] as [string, string],
      versions: [1, 1] as [number, number],
    },
    checks: [...checks],
  },
  history: [{ version: 1, action: 'CLOSE' as const, at: time, eventId }],
};

function ok(version: number) {
  return { ok: true as const, data: { id: closureId }, version, correlationId: eventId };
}

function view(
  closure: React.ComponentProps<typeof PeriodClosureEditor>['closure'] = opened,
  hidden = false,
) {
  return (
    <HiddenValues value={hidden}>
      <PeriodClosureEditor closure={closure} names={names} shell={shell} />
    </HiddenValues>
  );
}

function fillReason() {
  fireEvent.change(screen.getByLabelText('Justificativa'), { target: { value: reason } });
}

function acceptAll() {
  for (const name of ['Renda sem confirmação', 'Obrigações em aberto'])
    fireEvent.click(screen.getByRole('checkbox', { name: `Aceitar pendência: ${name}` }));
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test('exige aceite de cada pendência e confirma a versão lida do checklist', async () => {
  vi.mocked(closePeriod).mockResolvedValue(ok(1));
  render(view());
  const review = screen.getByRole('button', { name: 'Revisar fechamento' });
  const checklist = within(screen.getByRole('region', { name: 'Checklist de fechamento' }));
  const income = checklist.getByRole('checkbox', {
    name: 'Aceitar pendência: Renda sem confirmação',
  });
  expect(income).not.toBeChecked();
  fillReason();
  fireEvent.click(review);
  expect(income).toHaveFocus();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(closePeriod).not.toHaveBeenCalled();
  acceptAll();
  fireEvent.click(review);
  const modal = within(
    await screen.findByRole('dialog', { name: 'Confirmar fechamento da competência' }),
  );
  expect(modal.getByRole('heading')).toHaveFocus();
  expect(modal.getByText('Obrigações em aberto')).toBeInTheDocument();
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Competência fechada.')).toHaveFocus());
  expect(closePeriod).toHaveBeenCalledWith(
    expect.objectContaining({
      period,
      acceptances: ['INCOME', 'OPEN_OBLIGATIONS'],
      stamp,
      version: 0,
      reason,
    }),
  );
  expect(refresh).toHaveBeenCalledOnce();
});

test('bloqueia integridade monetária mesmo que pendências aceitas sejam revisáveis', () => {
  render(
    view({
      ...opened,
      checks: checks.map((check) => (check.kind === 'INTEGRITY' ? { ...check, count: 2 } : check)),
    }),
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    'A integridade monetária precisa ser corrigida antes de fechar.',
  );
  expect(screen.queryByRole('checkbox', { name: /integridade/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revisar fechamento' })).not.toBeInTheDocument();
  expect(closePeriod).not.toHaveBeenCalled();
});

test('exibe os valores e exceções congelados, oculta valores e exige justificar a reabertura', async () => {
  expect(periodClosureSchema.safeParse(closed).success).toBe(true);
  vi.mocked(reopenPeriod).mockResolvedValue(ok(2));
  const { rerender } = render(view(closed, true));
  const snapshot = () => within(screen.getByRole('region', { name: 'Snapshot do fechamento' }));
  expect(snapshot().getByText('Renda projetada')).toBeInTheDocument();
  expect(snapshot().queryByText(/430,00|180,00/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revisar reabertura' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ver fechamento' })).toHaveAttribute(
    'href',
    expect.stringContaining(`/app/configuracoes/historico/${eventId}?periodo=2047-04`),
  );
  rerender(view(closed));
  expect(snapshot().getAllByText('Crédito confirmado')[0].nextElementSibling).toHaveTextContent(
    /R\$\s430,00/,
  );
  expect(snapshot().getByText('Obrigações em aberto')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reabertura' }));
  expect(reopenPeriod).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Justificativa')).toHaveFocus();
  fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reabertura' }));
  const modal = within(
    await screen.findByRole('dialog', { name: 'Confirmar reabertura da competência' }),
  );
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Competência reaberta.')).toHaveFocus());
  expect(reopenPeriod).toHaveBeenCalledWith(
    expect.objectContaining({ period, version: 1, reason }),
  );
});

test('em conflito mantém a justificativa e solicita novos aceites ao atualizar', async () => {
  vi.mocked(closePeriod).mockResolvedValue({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'A competência mudou. Revise o checklist.',
    correlationId: eventId,
  });
  render(view());
  fillReason();
  acceptAll();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar fechamento' }));
  const modal = within(await screen.findByRole('dialog'));
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  expect(await modal.findByRole('alert')).toHaveTextContent(
    'A competência mudou. Revise o checklist.',
  );
  fireEvent.click(modal.getByRole('button', { name: 'Cancelar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar checklist' }));
  expect(screen.getByLabelText('Justificativa')).toHaveValue(reason);
  expect(
    screen.getByRole('checkbox', { name: 'Aceitar pendência: Renda sem confirmação' }),
  ).not.toBeChecked();
  expect(refresh).toHaveBeenCalledOnce();
});

test('mantém fechamentos antigos reabríveis quando os totais históricos estão indisponíveis', () => {
  const legacy = { ...closed, snapshot: null, checks: [], history: [], accepted: [] };
  expect(periodClosureSchema.safeParse(legacy).success).toBe(true);
  render(view(legacy));
  expect(screen.getByText('Competência fechada')).toBeInTheDocument();
  expect(
    screen.getByText('Detalhe dos totais indisponível para este fechamento.'),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Revisar reabertura' })).toBeInTheDocument();
  expect(screen.queryByText('Nenhuma pendência identificada.')).not.toBeInTheDocument();
});

test('repete a mesma decisão com resultado incerto sem trocar o fechamento por reabertura', async () => {
  const writer = vi.mocked(closePeriod);
  writer.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ok(1));
  const { rerender } = render(view());
  fillReason();
  acceptAll();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar fechamento' }));
  const dialog = await screen.findByRole('dialog', { name: 'Confirmar fechamento da competência' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  rerender(view(closed));
  expect(dialog).toHaveAccessibleName('Confirmar fechamento da competência');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Competência fechada.')).toHaveFocus());
  expect(writer.mock.calls[1]).toEqual(writer.mock.calls[0]);
  expect(reopenPeriod).not.toHaveBeenCalled();
});
