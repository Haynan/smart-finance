// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Settings from '@/app/app/configuracoes/page';
import { HiddenValues } from '@/components/privacy';

vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({
    membership: { household_id: 'household-synthetic' },
    client: {
      from: () => ({
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        range: async () => ({
          data: [
            {
              id: 'event-synthetic',
              action: 'household.rename',
              reason: 'Conferência sintética',
              created_at: '2026-11-16T12:00:00Z',
              reverses: null,
            },
          ],
          error: null,
          count: 1,
        }),
      }),
    },
  }),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
afterEach(cleanup);

test('atalhos do histórico têm textos curtos, nomes completos e contexto sem título redundante', async () => {
  render(
    <HiddenValues.Provider value>
      {await Settings({
        searchParams: Promise.resolve({ periodo: '2058-11', perspectiva: 'b', ocultar: '1' }),
      })}
    </HiddenValues.Provider>,
  );
  const nav = screen.getByRole('navigation', { name: 'Seções de configuração' });
  for (const [name, label, path] of [
    ['Regras locais de classificação', 'Regras', '/app/configuracoes/regras'],
    ['Conexões bancárias', 'Conexões', '/app/configuracoes/conexoes'],
    ['Rendas por competência', 'Rendas', '/app/configuracoes/rendas'],
    ['Segurança da conta', 'Segurança', '/settings/security'],
  ]) {
    const link = within(nav).getByRole('link', { name });
    expect(link).toHaveTextContent(new RegExp(`^${label}$`));
    expect(link).toHaveAttribute('title', name);
    expect(link).toHaveClass('text-sm');
    const href = new URL(link.getAttribute('href')!, 'https://local.invalid');
    expect(href.pathname).toBe(path);
    if (path !== '/settings/security') {
      expect(href.searchParams.get('periodo')).toBe('2058-11');
      expect(href.searchParams.get('perspectiva')).toBe('b');
      expect(href.searchParams.get('ocultar')).toBe('1');
    }
  }
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Histórico de alterações');
  expect(
    screen.queryByRole('heading', { level: 2, name: 'Alterações registradas' }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('Toda a família, em todos os períodos.')).toBeVisible();
  expect(screen.getByLabelText('Tipo de alteração')).toBeInTheDocument();
  expect(screen.getByLabelText('Ordenação')).toBeInTheDocument();
  expect(screen.getByRole('table', { name: 'Alterações registradas' })).toHaveTextContent(
    'Conferência sintética',
  );
});
