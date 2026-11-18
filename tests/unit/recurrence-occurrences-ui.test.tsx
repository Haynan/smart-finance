// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { OccurrenceCollection } from '@/app/app/compromissos/recorrencias/[id]/occurrences';
import { RevisionForm } from '@/app/app/compromissos/recorrencias/[id]/revision-form';
import { RevisionPreview } from '@/app/app/compromissos/recorrencias/[id]/revision-preview';
import {
  previewRecurrenceRevision,
  saveRecurrenceRevision,
} from '@/app/app/compromissos/recorrencias/actions';
import { HiddenValues } from '@/components/privacy';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/app/compromissos/recorrencias/actions', () => ({
  previewRecurrenceRevision: vi.fn(),
  saveRecurrenceRevision: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const recurrenceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const occurrenceId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const blockedId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const obligationId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const names: [string, string] = ['Integrante A', 'Integrante B'];
const pagination = { page: 1, pageSize: 20, total: 1, previousHref: null, nextHref: null };

it('apresenta uma ocorrência vencida ainda em aberto com as datas e os valores originais', () => {
  const row = {
    id: occurrenceId,
    sequence: 1,
    period: '2026-11-01',
    due_date: '2026-11-28',
    original_due_date: '2026-11-30',
    original_amount_cents: '10000',
    regular_cents: '12345',
    estimated_cents: null,
    charge_cents: null,
    expected_cents: '12345',
    paid_cents: '0',
    obligation_id: obligationId,
    payment_status: 'OPEN',
    overdue: true,
    responsibility_status: 'APPROVED',
  } as const;
  const items = (hidden: boolean) => (
    <HiddenValues.Provider value={hidden}>
      <OccurrenceCollection rows={[row]} pagination={pagination} shell="periodo=2026-11" />
    </HiddenValues.Provider>
  );
  const { rerender } = render(items(false));
  const card = within(screen.getByRole('list', { name: 'Ocorrências da recorrência' }));
  expect(card.getByRole('heading', { name: '11/2026' })).toBeVisible();
  expect(card.getByText('Em aberto')).toBeVisible();
  expect(card.getByText('Vencida')).toBeVisible();
  expect(card.getByText('28/11/2026')).toBeVisible();
  expect(card.getByText('30/11/2026')).toBeVisible();
  expect(card.getByText(/100,00/)).toBeVisible();
  expect(card.getByText(/123,45/)).toBeVisible();
  const detail = card.getByRole('link', { name: 'Ver compromisso' });
  expect(detail).toHaveAttribute('href', `/app/compromissos/${obligationId}?periodo=2026-11`);
  rerender(items(true));
  expect(card.queryByText(/100,00|123,45/)).toBeNull();
  expect(detail).toHaveAttribute(
    'href',
    `/app/compromissos/${obligationId}?periodo=2026-11&ocultar=1`,
  );
});

const payload = {
  id: recurrenceId,
  kind: 'AMOUNT' as const,
  period: '2027-02-01',
  cents: '12000',
  customAmounts: null,
};
const current = {
  dueDate: '2027-02-28',
  cents: '10000',
  shares: ['5000', '5000'] as [string, string],
  responsibilityStatus: 'APPROVED' as const,
};
const changed = {
  id: occurrenceId,
  sequence: 4,
  period: '2027-02-01',
  originalCents: '10000',
  originalDueDate: '2027-02-28',
  current,
  next: { ...current, cents: '12000', shares: ['6000', '6000'] as [string, string] },
  obligationVersion: 1,
  occurrenceVersion: 1,
  blockedBy: null,
};
const blocked = {
  ...changed,
  id: blockedId,
  sequence: 5,
  period: '2027-03-01',
  next: null,
  blockedBy: 'PERIOD_CLOSED' as const,
};

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function review() {
  fireEvent.click(screen.getByRole('button', { name: 'Prévia da revisão' }));
}
function prepare() {
  render(
    <RevisionForm
      id={recurrenceId}
      period="2027-02"
      recurrenceKind="ADJUSTABLE"
      policyMode="HALF"
      names={names}
    />,
  );
  fill('Novo valor regular', '120,00');
  fill('Justificativa', 'Reajuste sintético de fevereiro');
}
const preview = {
  payload,
  version: 2,
  currentRegularCents: '10000',
  until: null,
  occurrences: [changed, blocked],
};

it('oculta a variação percentual e os valores na prévia exibida no histórico', () => {
  render(
    <HiddenValues.Provider value>
      <RevisionPreview preview={preview} names={names} />
    </HiddenValues.Provider>,
  );
  expect(screen.queryByText(/20,00%|100,00|120,00/)).toBeNull();
  expect(screen.getByText('Competência fechada')).toBeVisible();
});

it('exige prévia, mostra valores e bloqueios e repete a confirmação com o mesmo snapshot após falha', async () => {
  const previewCall = vi.mocked(previewRecurrenceRevision);
  previewCall.mockResolvedValue({
    ok: true,
    data: preview,
    version: 2,
    correlationId: crypto.randomUUID(),
  });
  const save = vi.mocked(saveRecurrenceRevision);
  save.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ok: true,
    data: { id: recurrenceId },
    version: 3,
    correlationId: crypto.randomUUID(),
  });
  prepare();
  const trigger = screen.getByRole('button', { name: 'Prévia da revisão' });
  trigger.focus();
  review();
  const dialog = await screen.findByRole('dialog', { name: 'Confirmar revisão da recorrência' });
  expect(
    within(dialog).getByRole('heading', { name: 'Confirmar revisão da recorrência' }),
  ).toHaveFocus();
  expect(within(dialog).getByText('Competência fechada')).toBeVisible();
  expect(within(dialog).getAllByText(/120,00/).length).toBeGreaterThan(0);
  expect(within(dialog).getByText(/20,00%/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  expect(previewCall).toHaveBeenCalledWith(payload);
  const confirm = within(dialog).getByRole('button', { name: 'Confirmar' });
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  fireEvent.click(confirm);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
  expect(save.mock.calls[0][0]).toMatchObject({
    payload,
    preview,
    reason: 'Reajuste sintético de fevereiro',
  });
  expect(await screen.findByRole('status')).toHaveTextContent('Alteração registrada.');
  await waitFor(() => expect(trigger).toHaveFocus());
});

it('expõe o bloqueio sem abrir confirmação ao revisar o vencimento em uma competência fechada', async () => {
  vi.mocked(previewRecurrenceRevision).mockResolvedValue({
    ok: false,
    code: 'PERIOD_CLOSED',
    message: 'Competência fechada',
    correlationId: crypto.randomUUID(),
  });
  prepare();
  fill('Tipo de revisão', 'DUE_DATE');
  fill('Novo vencimento', '27/02/2027');
  review();
  expect(await screen.findByText('Competência fechada')).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(saveRecurrenceRevision).not.toHaveBeenCalled();
});

it('permite agendar valor após o horizonte com uma prévia sem ocorrências geradas', async () => {
  vi.mocked(previewRecurrenceRevision).mockResolvedValue({
    ok: true,
    data: { ...preview, occurrences: [] },
    version: 2,
    correlationId: crypto.randomUUID(),
  });
  prepare();
  review();
  const dialog = await screen.findByRole('dialog', { name: 'Confirmar revisão da recorrência' });
  expect(
    within(dialog).getByText('O novo valor será usado em futuras ocorrências elegíveis.'),
  ).toBeVisible();
});
