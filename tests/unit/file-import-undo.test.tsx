// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UndoImportForm } from '@/app/app/importacoes/undo-import-form';
const mocks = vi.hoisted(() => ({ preview: vi.fn(), undo: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/app/importacoes/actions', () => ({
  previewUndoFileImport: mocks.preview,
  undoFileImport: mocks.undo,
}));
const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.preview.mockResolvedValue({
    ok: true,
    data: {
      approval: { batchId: id, version: 2, transactionIds: [id], transactionVersions: [1] },
      rows: 1,
      blocked: null,
    },
    version: 2,
    correlationId: id,
  });
  mocks.undo.mockResolvedValue({
    ok: true,
    data: { batchId: id, state: 'UNDONE', rows: 1 },
    version: 3,
    correlationId: id,
  });
});
afterEach(cleanup);
test('US-04-06: desfazer exige prévia atual, motivo e confirmação; cancelar mantém dados', async () => {
  render(<UndoImportForm batchId={id} state="COMPLETE" />);
  fireEvent.change(screen.getByLabelText('Motivo do desfazimento'), {
    target: { value: 'Desfazer importação sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Revisar desfazimento$/ }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('1 registro criado');
  expect(
    screen.getByRole('heading', { name: /^Confirmar desfazimento da importação$/ }),
  ).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: /^Cancelar$/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(mocks.undo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /^Revisar desfazimento$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() =>
    expect(mocks.undo).toHaveBeenCalledWith(
      expect.objectContaining({
        batchId: id,
        version: 2,
        key: expect.any(String),
        reason: 'Desfazer importação sintética',
        approved: expect.objectContaining({ transactionIds: [id] }),
      }),
    ),
  );
});
test('US-04-06: lote usado explica impedimento e não oferece confirmação', async () => {
  mocks.preview.mockResolvedValueOnce({
    ok: true,
    data: {
      approval: { batchId: id, version: 2, transactionIds: [id], transactionVersions: [1] },
      rows: 1,
      blocked: {
        code: 'VALIDATION_ERROR',
        reason: 'Desfaça o vínculo financeiro antes de desfazer este lote.',
      },
    },
    version: 2,
    correlationId: id,
  });
  render(<UndoImportForm batchId={id} state="COMPLETE" />);
  fireEvent.change(screen.getByLabelText('Motivo do desfazimento'), {
    target: { value: 'Desfazer importação sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Revisar desfazimento$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Desfaça o vínculo financeiro');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(mocks.undo).not.toHaveBeenCalled();
});
