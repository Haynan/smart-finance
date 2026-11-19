// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { previewPayment } from '@/app/app/acerto/actions';
import { PaymentEditor } from '@/app/app/acerto/payment-editor';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/app/acerto/actions', () => ({ previewPayment: vi.fn(), recordPayment: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('distingue campo vazio e zero explícito sem alterar os aportes físicos do acerto', async () => {
  const transactionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const review = vi.mocked(previewPayment);
  const parts = {
    transactionId,
    date: '2070-04-16',
    contributions: ['6000', '4000'],
    confirmed: true,
  };
  review.mockResolvedValue({
    ok: false,
    code: 'VALIDATION_ERROR',
    correlationId: transactionId,
    message: 'Informe a parte financiada usada por cada integrante.',
  });
  render(
    <PaymentEditor
      transactionId={transactionId}
      amount="10000"
      date="2070-04-16"
      initial={['6000', '4000']}
      names={['Integrante A', 'Integrante B']}
      accountType="CASH"
      shell=""
    />,
  );
  const financed = screen.getByLabelText('Parte financiada usada por Integrante A');
  expect(financed).toHaveValue('');
  fireEvent.change(screen.getByLabelText('Motivo do pagamento'), {
    target: { value: 'Compra sintética' },
  });
  const button = screen.getByRole('button', { name: 'Revisar pagamento' });
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Informe a parte financiada');
  expect(review).toHaveBeenNthCalledWith(1, parts);

  fireEvent.change(financed, { target: { value: '60,01' } });
  fireEvent.click(button);
  expect(await screen.findByText(/parte financiada supera/)).toBeVisible();
  expect(review).toHaveBeenCalledTimes(1);

  fireEvent.change(financed, { target: { value: '0,00' } });
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Informe a parte financiada');
  expect(review).toHaveBeenNthCalledWith(2, { ...parts, borrowedContributionA: '0' });
});
