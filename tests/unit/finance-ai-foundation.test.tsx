// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { readFileSync, existsSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AppShell } from '@/components/app-shell';

const replace = vi.fn();
const query = vi.fn(() => new URLSearchParams('periodo=2050-11&perspectiva=b'));
vi.mock('next/navigation', () => ({
  usePathname: () => '/app/lancamentos',
  useSearchParams: () => query(),
  useRouter: () => ({ replace }),
}));
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
});

it('aplica o contrato escuro finance-ai com ação azul e foco claro', () => {
  const css = readFileSync('src/app/globals.css', 'utf8');
  const root = css.match(/:root\s*\{([^}]+)\}/)![1];
  const tokens = Object.fromEntries(
    [...root.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((match) => [
      match[1],
      match[2].trim().toLowerCase(),
    ]),
  );
  expect(root).toMatch(/color-scheme:\s*dark/);
  expect(tokens).toMatchObject({
    '--background': '#0c0a09',
    '--foreground': '#f2f2f2',
    '--card': 'transparent',
    '--border': '#27272a',
    '--primary': '#2563eb',
    '--primary-foreground': '#ffffff',
    '--link': '#60a5fa',
    '--ring': '#60a5fa',
  });
});

it('carrega Mulish local com licença, sem requisição de fonte externa no layout', () => {
  const layout = readFileSync('src/app/layout.tsx', 'utf8');
  expect(layout).toContain("from 'next/font/local'");
  expect(layout).not.toContain('next/font/google');
  expect(layout).toContain("src: './fonts/Mulish-Variable.ttf'");
  expect(existsSync('src/app/fonts/Mulish-Variable.ttf')).toBe(true);
  expect(readFileSync('src/app/fonts/OFL.txt', 'utf8')).toContain('SIL OPEN FONT LICENSE');
});

it('deixa o h1 para a tarefa e preserva nove destinos, contexto e privacidade', () => {
  window.history.replaceState(null, '', '/app/lancamentos?periodo=2050-11&perspectiva=b');
  const privacy = vi.spyOn(window.history, 'replaceState');
  render(
    <AppShell displayName="Pessoa sintética B" period="2050-11" synthetic>
      <h1>Revisar lançamentos</h1>
    </AppShell>,
  );
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Revisar lançamentos');
  expect(within(screen.getByRole('complementary')).getAllByRole('link')).toHaveLength(9);
  expect(
    within(screen.getByRole('navigation', { name: 'Navegação mobile' })).getAllByRole('link'),
  ).toHaveLength(4);
  expect(screen.getByRole('button', { name: 'Mais' })).toBeInTheDocument();
  expect(screen.getByLabelText('Período')).toHaveValue('11/2050');
  expect(screen.getByLabelText('Perspectiva')).toHaveValue('b');
  fireEvent.click(screen.getByRole('button', { name: 'Ocultar valores' }));
  expect(privacy).toHaveBeenCalledWith(
    null,
    '',
    '/app/lancamentos?periodo=2050-11&perspectiva=b&ocultar=1',
  );
  privacy.mockRestore();
});

it('carrega só período, perspectiva e privacidade para outra seção do app', () => {
  const current = 'periodo=2050-11&perspectiva=b&ocultar=1&pagina=2&conta=selecionada';
  query.mockReturnValueOnce(new URLSearchParams(current));
  window.history.replaceState(null, '', '/app/lancamentos?' + current);
  render(
    <AppShell displayName="Pessoa sintética B" period="2050-11" synthetic>
      <h1>Revisar lançamentos</h1>
    </AppShell>,
  );
  const mobile = within(screen.getByRole('navigation', { name: 'Navegação mobile' }));
  expect(mobile.getByRole('link', { name: 'Compromissos' })).toHaveAttribute(
    'href',
    '/app/compromissos?periodo=2050-11&perspectiva=b&ocultar=1',
  );
  fireEvent.click(mobile.getByRole('button', { name: 'Mais' }));
  const more = within(screen.getByRole('dialog', { name: 'Mais opções' }));
  expect(more.getByRole('link', { name: 'Relatórios' })).toHaveAttribute(
    'href',
    '/app/relatorios?periodo=2050-11&perspectiva=b&ocultar=1',
  );
  expect(window.location.search).toBe('?' + current);
});
it('mantém erro de período visível e não navega com um mês inválido', () => {
  render(
    <AppShell displayName="Pessoa sintética B" period="2050-11" synthetic>
      <h1>Revisar lançamentos</h1>
    </AppShell>,
  );
  fireEvent.blur(screen.getByLabelText('Período'), { target: { value: '13/2050' } });
  expect(screen.getByRole('alert')).toHaveTextContent('Use MM/aaaa com um mês válido.');
  expect(replace).not.toHaveBeenCalled();
});

it('distingue todos os destinos no desktop, na barra mobile e na gaveta Mais com ícones decorativos sem alterar seus nomes acessíveis', () => {
  render(
    <AppShell displayName="Pessoa sintética B" period="2050-11" synthetic>
      <h1>Revisar lançamentos</h1>
    </AppShell>,
  );
  const nav = within(screen.getByRole('navigation', { name: 'Navegação mobile' }));
  for (const name of ['Início', 'Lançamentos', 'Compromissos', 'Conciliação', 'Mais']) {
    const destination = nav.getByRole(name === 'Mais' ? 'button' : 'link', { name });
    expect(destination).toHaveAccessibleName(name);
    const icon = destination.querySelector('svg');
    expect(icon, `Ícone de ${name}`).not.toBeNull();
    expect(icon).toHaveAttribute('width', '24');
    expect(icon).toHaveAttribute('height', '24');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveAttribute('focusable', 'false');
    expect(icon!.querySelectorAll('path')).toHaveLength(1);
    expect(icon!.querySelector('path')).toHaveAttribute('d');
  }
  expect(nav.queryAllByRole('img')).toHaveLength(0);

  const sidebar = within(screen.getByRole('complementary'));
  for (const link of sidebar.getAllByRole('link')) {
    const icon = link.querySelector('svg');
    expect(icon, `Ícone desktop de ${link.textContent}`).not.toBeNull();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon!.querySelectorAll('path')).toHaveLength(1);
  }

  fireEvent.click(nav.getByRole('button', { name: 'Mais' }));
  const moreNav = within(
    within(screen.getByRole('dialog', { name: 'Mais opções' })).getByRole('navigation', {
      name: 'Outras funções',
    }),
  );
  for (const link of moreNav.getAllByRole('link')) {
    const icon = link.querySelector('svg');
    expect(icon, `Ícone mobile Mais de ${link.textContent}`).not.toBeNull();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon!.querySelectorAll('path')).toHaveLength(1);
  }
});

it('mantém privacidade e saída identificáveis em botões de ícone sem texto visível', () => {
  render(
    <AppShell displayName="Pessoa sintética B" period="2050-11" synthetic>
      <h1>Revisar lançamentos</h1>
    </AppShell>,
  );
  const privacy = screen.getByRole('button', { name: 'Ocultar valores' });
  expect(privacy).toHaveAttribute('title', 'Ocultar valores');
  expect(privacy.textContent).toBe('');
  expect(privacy.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  const logout = screen.getByRole('button', { name: 'Sair' });
  expect(logout).toHaveAttribute('title', 'Sair');
  expect(logout.textContent).toBe('');
  expect(logout.closest('form')).toHaveAttribute('method', 'post');
  expect(logout.closest('form')).toHaveAttribute('action', '/auth/logout');
});
