// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Accounts from '@/app/app/contas/page';
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({ client: {}, membership: { household_id: 'family' } }),
}));
vi.mock('@/server/manual-catalog', () => ({
  readManualCatalog: async () => ({ accounts: [], categories: [], members: [] }),
}));
vi.mock('@/app/app/contas/catalog-forms', () => ({
  AccountForm: () => null,
  CategoryForm: () => null,
}));
vi.mock('@/app/app/contas/account-collection', () => ({
  AccountCollection: () => null,
  CategoryCollection: () => null,
}));
afterEach(cleanup);
test('contas oferece entrada acessível para faturas preservando contexto', async () => {
  render(
    await Accounts({ searchParams: Promise.resolve({ periodo: '2058-03', perspectiva: 'b' }) }),
  );
  expect(screen.getByRole('link', { name: 'Faturas dos cartões' })).toHaveAttribute(
    'href',
    '/app/contas/faturas?periodo=2058-03&perspectiva=b',
  );
});
