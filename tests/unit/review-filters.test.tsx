// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { ReviewFilterForm } from '@/app/app/lancamentos/review-filters';
import { HiddenValues } from '@/components/privacy';

afterEach(cleanup);
test('US-05-01: filtros GET mantêm escolhas, perspectiva e privacidade e reiniciam a página', () => {
  render(
    <HiddenValues.Provider value>
      <ReviewFilterForm
        filters={{
          period: '2026-11-01',
          page: 4,
          search: 'Mercado',
          accountId: null,
          source: 'OFX',
          bankStatus: 'POSTED',
          reviewState: 'NEEDS_REVIEW',
          responsibility: 'SHARED',
        }}
        catalog={{
          accounts: [],
          categories: [],
          members: [
            { id: 'a', name: 'Integrante A' },
            { id: 'b', name: 'Integrante B' },
          ],
        }}
        perspective="b"
      />
    </HiddenValues.Provider>,
  );
  const form = screen.getByRole('form', { name: 'Filtrar lançamentos' });
  expect(form).toHaveAttribute('method', 'get');
  expect(screen.getByLabelText('Buscar descrição')).toHaveValue('Mercado');
  expect(screen.getByLabelText('Origem')).toHaveValue('OFX');
  expect(screen.getByLabelText('Estado bancário')).toHaveValue('POSTED');
  expect(screen.getByLabelText('Revisão')).toHaveValue('NEEDS_REVIEW');
  expect(screen.getByLabelText('Responsabilidade financeira')).toHaveValue('SHARED');
  const data = new FormData(form as HTMLFormElement);
  expect(data.get('perspectiva')).toBe('b');
  expect(data.get('ocultar')).toBe('1');
  expect(data.get('pagina')).toBeNull();
});
