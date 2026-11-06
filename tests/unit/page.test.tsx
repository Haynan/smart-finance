// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import Home from '@/app/page';

vi.mock('@/lib/env/server', () => ({ env: { PLUGGY_MODE: 'mock' } }));
afterEach(cleanup);

it('apresenta a fase sintética sem sugerir que existem contas conectadas', () => {
  render(<Home />);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('organizar a vida a dois');
  expect(screen.getByText(/Nenhuma conta pessoal está conectada/)).toBeVisible();
  expect(screen.getByText('A integração bancária está simulada.')).toBeVisible();
});
