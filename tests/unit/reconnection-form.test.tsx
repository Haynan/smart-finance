// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReconnectionForm } from '@/app/app/configuracoes/conexoes/reconnection-form';
import { availableAccounts, reconnectAccount } from '@/app/app/configuracoes/conexoes/actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/app/configuracoes/conexoes/actions', () => ({
  availableAccounts: vi.fn(),
  reconnectAccount: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const connectionId = '11111111-1111-4111-8111-111111111111';
const oldAliasId = '33333333-3333-4333-8333-333333333333';

it('US-04-03: cancelamento e falha preservam conta, campos e chave de repetição', async () => {
  vi.mocked(availableAccounts).mockResolvedValue({
    ok: true,
    version: 4,
    correlationId: connectionId,
    data: [{ id: 'new-external-id', name: 'Conta renovada', type: 'BANK', currency: 'BRL' }],
  });
  const save = vi
    .mocked(reconnectAccount)
    .mockRejectedValueOnce(new Error('rede'))
    .mockResolvedValue({
      ok: true,
      version: 1,
      correlationId: connectionId,
      data: { id: connectionId },
    });
  render(
    <ReconnectionForm
      connectionId={connectionId}
      version={4}
      aliases={[
        {
          id: oldAliasId,
          version: 7,
          accountName: 'Conta interna preservada',
          externalAccountId: 'old-external-id',
          itemId: 'item-anterior',
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Consultar contas para reconexão' }));
  const old = await screen.findByLabelText('Correspondência anterior');
  fireEvent.change(old, { target: { value: oldAliasId } });
  fireEvent.change(screen.getByLabelText('Nova conta da conexão'), {
    target: { value: 'new-external-id' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da reconexão'), {
    target: { value: 'Renovar referência sintética' },
  });
  const review = screen.getByRole('button', { name: 'Revisar reconexão' });
  fireEvent.click(review);
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Confirmar reconexão de conta' })).toHaveFocus(),
  );
  expect(screen.getByRole('dialog')).toHaveTextContent('Conta interna preservada');
  expect(screen.queryByLabelText('Conta do aplicativo')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(review).toHaveFocus());
  expect(old).toHaveValue(oldAliasId);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(review);
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir');
  expect(screen.getByLabelText('Motivo da reconexão')).toHaveValue('Renovar referência sintética');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[0][0]).toMatchObject({
    connectionId,
    oldAliasId,
    oldAliasVersion: 7,
    version: 4,
    externalAccountId: 'new-external-id',
  });
  expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
