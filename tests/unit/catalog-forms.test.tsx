// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { AccountForm, CategoryForm } from '@/app/app/contas/catalog-forms';
import { createManualAccount, createCategory } from '@/app/app/contas/actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/app/contas/actions', () => ({
  createManualAccount: vi.fn(),
  createCategory: vi.fn(),
  setCategoryArchived: vi.fn(),
}));
afterEach(cleanup);
it.each(['conta', 'categoria'])(
  'US-03-04: falha de rede preserva campos e chave do cadastro de %s',
  async (kind) => {
    const call = vi.mocked(kind === 'conta' ? createManualAccount : createCategory);
    call.mockClear();
    call.mockRejectedValueOnce(new Error('rede indisponível')).mockResolvedValue({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Resultado ainda não confirmado.',
      correlationId: crypto.randomUUID(),
    });
    const members = [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Integrante sintético A' },
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Integrante sintético B' },
    ] as [{ id: string; name: string }, { id: string; name: string }];
    render(kind === 'conta' ? <AccountForm members={members} /> : <CategoryForm />);
    const name = screen.getByLabelText(kind === 'conta' ? 'Nome da conta' : 'Nome da categoria');
    fireEvent.change(name, { target: { value: 'Cadastro sintético' } });
    fireEvent.change(screen.getByLabelText('Motivo do cadastro'), {
      target: { value: 'Teste sintético de rede' },
    });
    if (kind === 'conta')
      fireEvent.change(screen.getByLabelText('Titularidade'), { target: { value: 'JOINT' } });
    const button = screen.getByRole('button', {
      name: kind === 'conta' ? 'Criar conta' : 'Criar categoria',
    });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
    expect(name).toHaveValue('Cadastro sintético');
    fireEvent.click(button);
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    expect(call.mock.calls[0][0]).toEqual(call.mock.calls[1][0]);
  },
);
