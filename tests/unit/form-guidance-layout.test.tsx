// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Onboarding from '@/app/onboarding/page';
import { ManualEditor } from '@/app/app/lancamentos/novo/manual-editor';
import { CivilDateField, MoneyField } from '@/components/financial-fields';

vi.mock('@/server/auth/access', () => ({
  accessPage: async () => ({
    client: {},
    claims: { aal: 'aal1' },
    membership: { display_name: 'Pessoa sintética', shared_policy_accepted_at: null },
  }),
}));
vi.mock('@/app/onboarding/actions', () => ({ acceptPolicy: vi.fn() }));
vi.mock('@/app/onboarding/preparation-form', () => ({ PreparationForm: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/app/contas/actions', () => ({ recordManualEntry: vi.fn() }));
afterEach(cleanup);

test('US-05-05: sair da preparação continua POST sem ocupar um painel próprio', async () => {
  render(await Onboarding({ searchParams: Promise.resolve({}) }));
  const form = screen.getByRole('button', { name: 'Sair' }).closest('form');
  expect(form).toHaveAttribute('action', '/auth/logout');
  expect(form).toHaveAttribute('method', 'post');
  expect(form).not.toHaveClass('form-panel');
  expect(screen.getByRole('checkbox')).toBeRequired();
});

test('US-05-05: orientação do lançamento manual fica disponível sob demanda', () => {
  render(
    <ManualEditor
      catalog={{
        accounts: [],
        categories: [],
        members: [
          { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Pessoa A sintética' },
          { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Pessoa B sintética' },
        ],
      }}
      shell=""
      obligation={null}
    />,
  );
  const help = screen.getByText(/Informe o tipo econômico/);
  expect(help).not.toBeVisible();
  fireEvent.click(screen.getByText('Como funciona', { selector: 'summary' }));
  expect(help).toBeVisible();
  expect(screen.getByLabelText('Tipo econômico')).toBeVisible();
});

test('US-05-05: campos mantêm formato brasileiro, ajuda associada e erro visível', () => {
  render(
    <>
      <MoneyField id="amount" label="Valor em reais" error="Confira o valor" />
      <CivilDateField id="date" label="Data" />
    </>,
  );
  const amount = screen.getByLabelText('Valor em reais');
  expect(amount).toHaveAttribute('placeholder', '0,00');
  expect(amount).toHaveAttribute('aria-describedby', 'amount-help amount-error');
  expect(document.getElementById('amount-help')).toHaveClass('sr-only');
  expect(screen.getByLabelText('Data')).toHaveAttribute('placeholder', 'dd/MM/aaaa');
  expect(document.getElementById('date-help')).toHaveClass('sr-only');
  expect(screen.getByRole('alert')).toBeVisible();
});
