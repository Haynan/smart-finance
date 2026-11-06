// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PreparationForm } from '@/app/onboarding/preparation-form';

vi.mock('@/app/onboarding/actions', () => ({
  savePreparation: vi.fn(async () => ({
    ok: true,
    data: { name: 'Nome preservado' },
    version: 2,
    correlationId: '10000000-0000-4000-8000-000000000001',
  })),
}));
afterEach(cleanup);
for (const field of ['income', 'cutoff'] as const)
  it(`US-02-04: erro de ${field} volta à etapa visível após revisar perfil`, async () => {
    render(
      <PreparationForm
        initial={{ name: 'Nome preservado', income: '', period: '', cutoff: '' }}
        initialStep={field}
        version={1}
        idempotencyKey="10000000-0000-4000-8000-000000000001"
      />,
    );
    const label = field === 'income' ? 'Renda para preparar' : 'Corte inicial para preparar';
    await waitFor(() => expect(screen.getByLabelText(label)).toBeEnabled());
    fireEvent.change(screen.getByLabelText(label), {
      target: { value: field === 'income' ? '12,345' : '31/02/2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar desde o perfil' }));
    expect(screen.getByLabelText('Nome de exibição')).toHaveValue('Nome preservado');
    fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar' }));
    await waitFor(() =>
      expect(screen.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true'),
    );
    expect(screen.getByLabelText(label)).toHaveValue(field === 'income' ? '12,345' : '31/02/2026');
    expect(screen.getByRole('alert')).toHaveTextContent(
      field === 'income' ? 'valor válido' : 'data válida',
    );
  });
