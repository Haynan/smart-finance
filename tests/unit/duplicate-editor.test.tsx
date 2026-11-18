// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { renderToString } from 'react-dom/server';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DuplicateEditor } from '@/app/app/lancamentos/duplicate-editor';
import {
  duplicateCandidateSchema,
  duplicateMergeRecordSchema,
} from '@/domain/transaction-duplicates';
import {
  duplicateCandidate,
  duplicatePreview,
  duplicatePair,
  duplicateMergeRecord,
  duplicateReversal,
  canonicalC,
  physicalA,
  physicalB,
  mergeId,
} from '../fixtures/transaction-duplicates';
import { HiddenValues } from '@/components/privacy';
import type { ManualCatalog } from '@/server/manual-catalog';
const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  merge: vi.fn(),
  distinct: vi.fn(),
  reversal: vi.fn(),
  reverse: vi.fn(),
  reload: vi.fn(),
  push: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/app/app/lancamentos/duplicate-actions', () => ({
  previewDuplicateMerge: mocks.preview,
  mergeDuplicates: mocks.merge,
  markDuplicateDistinct: mocks.distinct,
  previewDuplicateMergeReversal: mocks.reversal,
  reverseDuplicateMerge: mocks.reverse,
  reloadDuplicate: mocks.reload,
}));
const candidate = duplicateCandidateSchema.parse(duplicateCandidate),
  merge = duplicateMergeRecordSchema.parse(duplicateMergeRecord);
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Pessoa A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Pessoa B' },
  ],
};
const props = {
  candidate,
  merge: null,
  catalog,
  query: 'periodo=2026-11&estado=OPEN&conta=' + candidate.accountId,
};
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.preview.mockResolvedValue({ ok: true, data: duplicatePreview, version: 1 });
  mocks.merge.mockResolvedValue({ ok: true, data: { id: mergeId }, version: 1 });
  mocks.distinct.mockResolvedValue({ ok: true, data: { id: candidate.id }, version: 2 });
});
function reason() {
  fireEvent.change(screen.getByLabelText('Motivo da decisão'), {
    target: { value: 'Decisão explícita sobre origens sintéticas' },
  });
}
function decision(value: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Decisão sobre os registros' }), {
    target: { value },
  });
}

test('US-05-04: o HTML inicial bloqueia a decisão até a hidratação do editor', () => {
  const page = document.createElement('div');
  page.innerHTML = renderToString(<DuplicateEditor {...props} />);
  expect(page.querySelector('select[name="decision"]')).toBeDisabled();
});

test('US-05-04: decisão e canônico iniciam vazios; nome, valor ou origem não escolhem automaticamente', async () => {
  render(<DuplicateEditor {...props} />);
  expect(screen.getByRole('combobox', { name: 'Decisão sobre os registros' })).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Escolha a decisão');
  decision('MERGE');
  expect(screen.queryAllByRole('radio', { checked: true })).toHaveLength(0);
  reason();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Escolha a identidade ativa');
  expect(mocks.preview).not.toHaveBeenCalled();
});

test('US-05-04: DISTINCT confirma as duas bases físicas e efetivas e não grava no cancelamento', async () => {
  render(<DuplicateEditor {...props} />);
  decision('DISTINCT');
  reason();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent(
    'Ambos os registros continuarão ativos',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(mocks.distinct).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(mocks.distinct).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: duplicatePair,
        version: 1,
        reason: 'Decisão explícita sobre origens sintéticas',
      }),
    ),
  );
  expect(mocks.merge).not.toHaveBeenCalled();
});

test('US-05-04: candidato A→C oferece C e B, nunca A, e envia CAS físico e efetivo', async () => {
  const root = {
    ...candidate.first.transaction,
    id: canonicalC,
    description: 'Raiz C sintética',
    version: 7,
  };
  const first = {
    ...candidate.first,
    identity: {
      transactionId: physicalA,
      canonicalId: canonicalC,
      shadowMergeId: mergeId,
      shadowMergeVersion: 1,
    },
    effectiveTransaction: root,
  };
  const aliasCandidate = { ...candidate, first };
  mocks.preview.mockResolvedValue({
    ok: true,
    data: { ...duplicatePreview, canonicalId: canonicalC, shadowId: physicalB, first },
    version: 1,
  });
  render(<DuplicateEditor {...props} candidate={aliasCandidate} />);
  decision('MERGE');
  reason();
  const radios = screen.getAllByRole('radio') as HTMLInputElement[];
  expect(radios.map((radio) => radio.value)).toEqual([canonicalC, physicalB]);
  expect(radios[0]).toHaveAccessibleName(/^Manter ativa a base 1:/);
  expect(radios[1]).toHaveAccessibleName(/^Manter ativa a base 2:/);
  fireEvent.click(radios[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  await screen.findByRole('dialog');
  expect(mocks.preview).toHaveBeenCalledWith({
    ...duplicatePair,
    effectiveFirst: { id: canonicalC, version: 7 },
    canonicalId: canonicalC,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(mocks.merge).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          canonicalId: canonicalC,
          effectiveFirst: { id: canonicalC, version: 7 },
        }),
        version: 1,
      }),
    ),
  );
});

test('US-05-04: impedimento financeiro da prévia fica legível sem oferecer confirmação impossível', async () => {
  mocks.preview.mockResolvedValue({
    ok: true,
    data: {
      ...duplicatePreview,
      blocked: {
        code: 'VALIDATION_ERROR',
        reason: 'O pagamento ativo exige preservar esta identidade como canônica.',
      },
    },
    version: 1,
  });
  render(<DuplicateEditor {...props} />);
  decision('MERGE');
  reason();
  fireEvent.click(screen.getAllByRole('radio')[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('O pagamento ativo exige');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(mocks.merge).not.toHaveBeenCalled();
});

test('US-05-04: reavaliar DISTINCT exige nova escolha e avisa que a mesclagem substitui a distinção anterior', async () => {
  mocks.preview.mockResolvedValue({
    ok: true,
    data: {
      ...duplicatePreview,
      affectedCandidates: [{ id: candidate.id, version: 2, state: 'DISTINCT' }],
      warnings: ['PREVIOUS_DISTINCT'],
    },
    version: 2,
  });
  render(
    <DuplicateEditor
      {...props}
      candidate={{ ...candidate, version: 2, state: 'DISTINCT', effectiveState: 'DISTINCT' }}
    />,
  );
  expect(screen.getByRole('combobox', { name: 'Decisão sobre os registros' })).toHaveValue('');
  decision('MERGE');
  reason();
  fireEvent.click(screen.getAllByRole('radio')[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('substitui uma distinção anterior');
});

test('US-05-04: conflito recarrega bases sem trocar canônico anterior nem apagar motivo', async () => {
  const root = {
    ...candidate.first.transaction,
    id: canonicalC,
    description: 'Raiz C sintética',
    version: 7,
  };
  const aliasCandidate = {
    ...candidate,
    first: {
      ...candidate.first,
      identity: {
        transactionId: physicalA,
        canonicalId: canonicalC,
        shadowMergeId: mergeId,
        shadowMergeVersion: 1,
      },
      effectiveTransaction: root,
    },
  };
  mocks.preview.mockResolvedValue({
    ok: true,
    data: {
      ...duplicatePreview,
      canonicalId: canonicalC,
      shadowId: physicalB,
      first: aliasCandidate.first,
    },
    version: 1,
  });
  mocks.merge.mockResolvedValueOnce({
    ok: false,
    code: 'VERSION_CONFLICT',
    message: 'A identidade mudou. Recarregue.',
  });
  render(<DuplicateEditor {...props} candidate={aliasCandidate} />);
  decision('MERGE');
  reason();
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('A identidade mudou');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  mocks.reload.mockResolvedValue({
    ok: true,
    data: {
      candidate: {
        ...candidate,
        version: 2,
        first: { ...candidate.first, transaction: { ...candidate.first.transaction, version: 4 } },
      },
      merge: null,
    },
    version: 2,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar dados mantendo decisão' }));
  await waitFor(() =>
    expect(mocks.reload).toHaveBeenCalledWith({ candidateId: candidate.id, mergeId: null }),
  );
  expect(screen.getByLabelText('Motivo da decisão')).toHaveValue(
    'Decisão explícita sobre origens sintéticas',
  );
  expect(screen.getByText(/Escolha anterior preservada/)).toBeVisible();
  expect(screen.queryAllByRole('radio', { checked: true })).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Escolha a identidade ativa');
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar decisão' }));
  await waitFor(() =>
    expect(mocks.preview).toHaveBeenLastCalledWith({
      ...duplicatePair,
      first: { id: physicalA, version: 4 },
      effectiveFirst: { id: physicalA, version: 4 },
      canonicalId: physicalA,
    }),
  );
});

test('US-05-04: reversão tem motivo e prévia das dependências atuais; privacidade conserva edição', async () => {
  mocks.reversal.mockResolvedValue({ ok: true, data: duplicateReversal, version: 1 });
  mocks.reverse.mockResolvedValue({ ok: true, data: { id: mergeId }, version: 2 });
  const { rerender } = render(
    <HiddenValues.Provider value={false}>
      <DuplicateEditor {...props} merge={merge} />
    </HiddenValues.Provider>,
  );
  fireEvent.change(screen.getByLabelText('Motivo para desfazer a mesclagem'), {
    target: { value: 'Desfazer correspondência sintética' },
  });
  rerender(
    <HiddenValues.Provider value>
      <DuplicateEditor {...props} merge={merge} />
    </HiddenValues.Provider>,
  );
  expect(
    screen.queryByRole('button', { name: 'Revisar desfazimento da mesclagem' }),
  ).not.toBeInTheDocument();
  rerender(
    <HiddenValues.Provider value={false}>
      <DuplicateEditor {...props} merge={merge} />
    </HiddenValues.Provider>,
  );
  expect(screen.getByLabelText('Motivo para desfazer a mesclagem')).toHaveValue(
    'Desfazer correspondência sintética',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar desfazimento da mesclagem' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Identidades ativas: 1 → 2');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(mocks.reverse).toHaveBeenCalledWith(
      expect.objectContaining({
        id: mergeId,
        version: 1,
        preview: duplicateReversal,
        reason: 'Desfazer correspondência sintética',
      }),
    ),
  );
});
