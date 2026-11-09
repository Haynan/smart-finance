// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ImportForm } from '@/app/app/configuracoes/conexoes/import-form';
import { importBatch } from '@/app/app/configuracoes/conexoes/actions';
import { importBatchSchema } from '@/domain/imports';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/app/configuracoes/conexoes/actions', () => ({ importBatch: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const connectionId = '11111111-1111-4111-8111-111111111111';
const aliasId = '22222222-2222-4222-8222-222222222222';
const success = (page: number, nextPage: number | null) => ({
  ok: true as const,
  version: 1,
  correlationId: crypto.randomUUID(),
  data: { page, nextPage, total: 501, inserted: 1, unchanged: 0, review: 0, bills: 0 },
});
function setup() {
  render(
    <ImportForm
      connectionId={connectionId}
      version={1}
      accounts={[{ id: aliasId, name: 'Conta sintética', type: 'BANK' }]}
      from="2025-11-09"
      to="2026-11-09"
    />,
  );
  fireEvent.change(screen.getByLabelText('Conta para importar'), { target: { value: aliasId } });
  fireEvent.change(screen.getByLabelText('Motivo da importação'), {
    target: { value: 'Demonstração sintética' },
  });
}
it('US-04-02: contrato recusa intervalo invertido, páginas inválidas e campos secretos', () => {
  const value = {
    connectionId,
    aliasId,
    version: 1,
    key: crypto.randomUUID(),
    page: 1,
    product: 'TRANSACTIONS',
    from: '2025-11-09',
    to: '2026-11-09',
    reason: 'Demonstração sintética',
  };
  expect(importBatchSchema.safeParse(value).success).toBe(true);
  for (const patch of [
    { page: 0 },
    { from: '2026-11-10' },
    { from: '2026-02-30' },
    { clientSecret: 'não aceito' },
    { product: 'REFRESH' },
  ])
    expect(importBatchSchema.safeParse({ ...value, ...patch }).success).toBe(false);
});
it('US-04-02: próxima página conserva intervalo; mudar seleção reinicia a busca', async () => {
  const call = vi
    .mocked(importBatch)
    .mockResolvedValueOnce(success(1, 2))
    .mockResolvedValue(success(2, null));
  setup();
  fireEvent.click(screen.getByRole('button', { name: /^Importar lote$/ }));
  expect(await screen.findByRole('status')).toHaveTextContent('Há mais dados');
  fireEvent.click(screen.getByRole('button', { name: /^Importar próximo lote$/ }));
  expect(await screen.findByRole('status')).toHaveTextContent('Última página');
  const first = call.mock.calls[0][0] as Record<string, unknown>,
    second = call.mock.calls[1][0] as Record<string, unknown>;
  expect(first).toMatchObject({ from: '2025-11-09', to: '2026-11-09', page: 1 });
  expect(second).toMatchObject({ ...first, page: 2, key: expect.any(String) });
  expect(second.key).not.toBe(first.key);
  fireEvent.change(screen.getByLabelText('Fim do intervalo'), { target: { value: '10/11/2026' } });
  fireEvent.click(screen.getByRole('button', { name: /^Importar lote$/ }));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(3));
  expect(call.mock.calls[2][0]).toMatchObject({ page: 1, to: '2026-11-10' });
});
it('US-04-02: erro de rede preserva os campos, a página e a chave para repetição', async () => {
  const call = vi
    .mocked(importBatch)
    .mockRejectedValueOnce(new Error('rede'))
    .mockResolvedValue(success(1, null));
  setup();
  fireEvent.click(screen.getByRole('button', { name: /^Importar lote$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('campos foram preservados');
  expect(screen.getByLabelText('Motivo da importação')).toHaveValue('Demonstração sintética');
  fireEvent.click(screen.getByRole('button', { name: /^Importar lote$/ }));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  expect(call.mock.calls[1][0]).toEqual(call.mock.calls[0][0]);
});
