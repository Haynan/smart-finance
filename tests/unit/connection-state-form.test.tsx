// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConnectionStateForm } from '@/app/app/configuracoes/conexoes/connection-state-form';

const mocks = vi.hoisted(() => ({ pause: vi.fn(), refresh: vi.fn(), routerRefresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.routerRefresh }) }));
vi.mock('@/app/app/configuracoes/conexoes/actions', () => ({
  pauseConnection: mocks.pause,
  refreshConnection: mocks.refresh,
}));
const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.clearAllMocks();
  const result = {
    ok: true,
    data: { id, status: 'PAUSED', blockedCode: null },
    version: 4,
    correlationId: id,
  };
  mocks.pause.mockResolvedValue(result);
  mocks.refresh.mockResolvedValue(result);
});
afterEach(cleanup);

test('US-04-05: motivo inválido recebe foco e pausa exige confirmar; cancelar preserva campos', async () => {
  render(<ConnectionStateForm connectionId={id} version={3} status="ACTIVE" configured />);
  fireEvent.click(screen.getByRole('button', { name: /^Pausar no aplicativo$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('três caracteres');
  expect(screen.getByLabelText('Motivo da alteração')).toHaveFocus();
  fireEvent.change(screen.getByLabelText('Motivo da alteração'), {
    target: { value: 'Pausa sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Pausar no aplicativo$/ }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('não revoga a autorização externa');
  expect(screen.getByRole('heading', { name: 'Confirmar pausa no aplicativo' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: /^Cancelar$/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(mocks.pause).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Motivo da alteração')).toHaveValue('Pausa sintética');
  fireEvent.click(screen.getByRole('button', { name: /^Pausar no aplicativo$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() =>
    expect(mocks.pause).toHaveBeenCalledWith({
      connectionId: id,
      version: 3,
      reason: 'Pausa sintética',
      key: expect.any(String),
    }),
  );
});
test('US-04-05: verificar distingue observação bloqueada de retomada e preserva chave em resultado incerto', async () => {
  mocks.refresh.mockRejectedValueOnce(new Error('rede')).mockResolvedValue({
    ok: true,
    data: { id, status: 'PAUSED', blockedCode: 'CONSENT_EXPIRED' },
    version: 4,
    correlationId: id,
  });
  render(<ConnectionStateForm connectionId={id} version={3} status="PAUSED" configured />);
  fireEvent.change(screen.getByLabelText('Motivo da alteração'), {
    target: { value: 'Conferir renovação' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Verificar autorização$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('não confirmado');
  fireEvent.click(screen.getByRole('button', { name: /^Verificar autorização$/ }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(2));
  expect(mocks.refresh.mock.calls[1][0]).toEqual(mocks.refresh.mock.calls[0][0]);
  expect(mocks.refresh.mock.calls[0][0]).toMatchObject({ resume: false });
  expect(await screen.findByRole('status')).toHaveTextContent('Ainda há um impedimento');
  expect(mocks.pause).not.toHaveBeenCalled();
});
test('US-04-05: retomada explícita confirma habilitação de buscas, com versão e motivo', async () => {
  render(<ConnectionStateForm connectionId={id} version={3} status="PAUSED" configured />);
  fireEvent.change(screen.getByLabelText('Motivo da alteração'), {
    target: { value: 'Retomar conexão sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Retomar no aplicativo$/ }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('buscas em segundo plano');
  fireEvent.click(screen.getByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() =>
    expect(mocks.refresh).toHaveBeenCalledWith(
      expect.objectContaining({ resume: true, version: 3, reason: 'Retomar conexão sintética' }),
    ),
  );
});

test('US-04-05: nova ação aguarda a atualização RSC e usa a versão confirmada da conexão', async () => {
  const refresh = Promise.withResolvers<void>();
  mocks.routerRefresh.mockReturnValueOnce(refresh.promise);
  mocks.refresh.mockResolvedValueOnce({
    ok: true,
    data: { id, status: 'ACTIVE', blockedCode: null },
    version: 4,
    correlationId: id,
  });
  const { rerender } = render(
    <ConnectionStateForm connectionId={id} version={3} status="ACTIVE" configured />,
  );
  fireEvent.change(screen.getByLabelText('Motivo da alteração'), {
    target: { value: 'Conferir autorização sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Verificar autorização$/ }));
  await screen.findByText(/^Autorização verificada\./);
  expect(screen.getByRole('button', { name: /^Pausar no aplicativo$/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: /^Verificar autorização$/ })).toBeDisabled();
  expect(screen.getByLabelText('Motivo da alteração')).toBeDisabled();
  expect(mocks.pause).not.toHaveBeenCalled();
  await act(async () => {
    rerender(<ConnectionStateForm connectionId={id} version={4} status="ACTIVE" configured />);
    refresh.resolve();
    await refresh.promise;
  });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /^Pausar no aplicativo$/ })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: /^Pausar no aplicativo$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() =>
    expect(mocks.pause).toHaveBeenCalledWith(expect.objectContaining({ version: 4 })),
  );
});
