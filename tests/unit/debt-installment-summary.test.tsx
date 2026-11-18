// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { expect, test } from 'vitest';
import { PurchaseSummary } from '@/components/purchase-summary';
import { approvePurchase } from '@/domain/money/responsibility';

test('prestação de empréstimo mostra a base do financiamento em seu próprio contexto', () => {
  const period = '2055-01-01';
  const approval = approvePurchase(
    {
      description: 'Parcela sintética',
      period,
      dueDate: '2055-01-20',
      total: '20000',
      components: [
        { description: 'Principal', kind: 'BASE', cents: '20000', policy: { mode: 'HALF' } },
      ],
    },
    { status: 'unavailable', sourcePeriod: null, period, reason: 'MISSING' },
    ['a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002'],
  );
  render(<PurchaseSummary approval={approval} names={['Integrante A', 'Integrante B']} loan />);
  expect(screen.getByText(/Base do financiamento/)).toBeVisible();
  expect(screen.queryByText(/Consumo/)).toBeNull();
  expect(screen.queryByText('Compra não confirma pagamento.')).toBeNull();
});
