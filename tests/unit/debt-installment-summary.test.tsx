// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { expect, test } from 'vitest';
import { PurchaseSummary } from '@/components/purchase-summary';
import { PaymentSummary } from '@/components/payment-summary';
import { buildPaymentBreakdown } from '@/domain/money/payments';
import { approvePurchase } from '@/domain/money/responsibility';

function syntheticApproval() {
  const period = '2055-01-01';
  return approvePurchase(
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
}

const names: [string, string] = ['Integrante A', 'Integrante B'];

test('prestação de empréstimo mostra a base do financiamento em seu próprio contexto', () => {
  const approval = syntheticApproval();
  render(<PurchaseSummary approval={approval} names={names} loan />);
  expect(screen.getByText(/Base do financiamento/)).toBeVisible();
  expect(screen.queryByText(/Consumo/)).toBeNull();
  expect(screen.queryByText('Compra não confirma pagamento.')).toBeNull();
});

test('parcela de compra em cartão de terceiro identifica o consumo financiado', () => {
  const { container } = render(
    <PurchaseSummary approval={syntheticApproval()} names={names} thirdPartyAcquisition />,
  );
  expect(container).toHaveTextContent('Compra financiada no cartão de terceiro.');
  expect(container).toHaveTextContent('Consumo');
  expect(container).not.toHaveTextContent('Base do financiamento');
});

test('acerto identifica pagamento em espécie e mantém encargos de dívida no acordo', () => {
  const obligationId = 'c0000000-0000-4000-8000-000000000001';
  const value = buildPaymentBreakdown({
    amount: '20000',
    paidOn: '2055-01-20',
    date: '2055-01-20',
    accountType: 'CASH',
    members: syntheticApproval().members,
    contributions: ['20000', '0'],
    pendingContributions: ['0', '0'],
    allocations: [
      {
        obligationId,
        description: 'Parcela de dívida sintética',
        cents: '20000',
        financed: ['10000', '10000'],
      },
    ],
  });
  const view = render(
    <PaymentSummary
      value={value}
      names={names}
      status="CONFIRMED"
      bankDifference={{ paymentId: obligationId, query: '', obligationIds: [] }}
    />,
  );
  expect(view.getByText('Confirmado · Conciliação em espécie')).toBeVisible();
  expect(view.queryByRole('link', { name: /Explicar diferença/ })).toBeNull();
});
