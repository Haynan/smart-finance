// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Home from '@/app/page';
import Login from '@/app/login/page';
import ErrorBoundary from '@/app/app/error';

vi.mock('@/lib/env/server', () => ({ env: { PLUGGY_MODE: 'mock' } }));
vi.mock('@/app/login/actions', () => ({ signInGoogle: vi.fn() }));
afterEach(cleanup);

test('US-05-05: entrada pública oferece uma ação clara e mantém o aviso de dados sintéticos', () => {
  render(<Home />);
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Entrar no espaço do casal' })).toHaveAttribute(
    'href',
    '/login',
  );
  expect(screen.getByText(/Nenhuma conta pessoal está conectada/)).toBeVisible();
  expect(screen.getByText('A integração bancária está simulada.')).toBeVisible();
});

test('US-05-05: login mantém acesso Google e instruções de instalação progressivas', async () => {
  render(await Login({ searchParams: Promise.resolve({ error: 'synthetic' }) }));
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível concluir a entrada');
  const toggle = screen.getByText('Abrir pela tela inicial', { selector: 'summary' });
  const instructions = toggle.closest('details')!;
  expect(within(instructions).getByText(/A instalação não permite consultar/)).not.toBeVisible();
  fireEvent.click(toggle);
  expect(within(instructions).getByText(/A instalação não permite consultar/)).toBeVisible();
});

test('US-05-05: erro preserva título de página e ação de recuperação', () => {
  const retry = vi.fn();
  render(<ErrorBoundary retry={retry} />);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
    'Não foi possível abrir esta página',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
  expect(retry).toHaveBeenCalledOnce();
});
