// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SyncControls } from '@/app/app/configuracoes/conexoes/sync-controls';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const id = '11111111-1111-4111-8111-111111111111';
const job = {
  id,
  state: 'PENDING' as const,
  version: 2,
  next_attempt_at: null,
  last_error_code: null,
  consecutive_failures: 0,
};
test('US-04-04: agendamento explícito e retomada usam versões, sem disparar por renderização', async () => {
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      ok: true,
      data: { jobId: id, state: 'PENDING' },
      version: 3,
      correlationId: id,
    }),
  );
  vi.stubGlobal('fetch', fetch);
  render(<SyncControls connectionId={id} version={4} canRequest canResume jobs={[job]} />);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Buscar dados disponíveis' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(fetch.mock.calls[0][0]).toBe(`/api/sync/connections/${id}/request`);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
    version: 4,
    key: expect.any(String),
  });
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Busca agendada'));
  fireEvent.click(screen.getByRole('button', { name: 'Retomar sincronização' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(fetch.mock.calls[1][0]).toBe(`/api/sync/jobs/${id}/resume`);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ version: 2 });
});
test('US-04-04: falha preserva chave para repetição e Retry-After permanece visível', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('rede'))
    .mockResolvedValue(
      Response.json(
        {
          ok: false,
          code: 'RATE_LIMITED',
          message: 'Aguarde a próxima tentativa.',
          retryAfterSeconds: 120,
          correlationId: id,
        },
        { status: 429 },
      ),
    );
  vi.stubGlobal('fetch', fetch);
  render(
    <SyncControls
      connectionId={id}
      version={4}
      canRequest={false}
      canResume
      jobs={[
        {
          ...job,
          state: 'RETRY',
          next_attempt_at: '2026-11-10T15:00:00Z',
          last_error_code: 'RATE_LIMITED',
        },
      ]}
    />,
  );
  expect(
    screen.queryByRole('button', { name: 'Buscar dados disponíveis' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retomar sincronização' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('não confirmado');
  fireEvent.click(screen.getByRole('button', { name: 'Retomar sincronização' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[0][1].body);
  expect(await screen.findByRole('alert')).toHaveTextContent('120 segundos');
});

test('US-04-05: pausa mantém o acompanhamento sem permitir buscar ou retomar jobs', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(
    <SyncControls
      connectionId={id}
      version={4}
      canRequest={false}
      canResume={false}
      jobs={[job]}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Retomar sincronização' })).not.toBeInTheDocument();
  expect(screen.getByText(/não força atualização bancária/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Atualizar situação' })).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
});
