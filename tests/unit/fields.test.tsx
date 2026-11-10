// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
afterEach(cleanup);

it('US-02-02: campos têm rótulo persistente e erro não apaga preenchimento', async () => {
  expect(existsSync('src/components/financial-fields.tsx')).toBe(true);
  const { MoneyField, CivilDateField, PeriodField, ResponsibilityField } =
    await import('../../src/components/financial-fields');
  render(
    <>
      <MoneyField id="value" label="Valor em reais" defaultValue="12,34" error="Revise o valor." />
      <CivilDateField id="date" label="Data civil" />
      <PeriodField id="period" label="Competência" />
      <ResponsibilityField id="responsibility" names={['A', 'B']} />
    </>,
  );
  const money = screen.getByLabelText('Valor em reais');
  expect(money).toHaveValue('12,34');
  expect(money).toHaveAttribute('aria-invalid', 'true');
  expect(money).toHaveAccessibleDescription(/Revise o valor/);
  fireEvent.change(money, { target: { value: '43,21' } });
  expect(money).toHaveValue('43,21');
  expect(screen.getByLabelText('Data civil')).toHaveAttribute('inputmode', 'numeric');
  fireEvent.change(screen.getByLabelText('Data civil'), { target: { value: '06112026' } });
  expect(screen.getByLabelText('Data civil')).toHaveValue('06/11/2026');
  expect(screen.getByLabelText('Competência')).toHaveAttribute('maxlength', '7');
  fireEvent.change(screen.getByLabelText('Competência'), { target: { value: '112026' } });
  expect(screen.getByLabelText('Competência')).toHaveValue('11/2026');
  expect(screen.getByLabelText('Responsabilidade')).toHaveTextContent('Pessoal de A');
  cleanup();
});

it('US-02-02: resumo conserva centavos, oculta valores e não inventa ausências', async () => {
  expect(existsSync('src/components/financial-fields.tsx')).toBe(true);
  const { AllocationSummary, MoneyValue } = await import('../../src/components/financial-fields');
  const { HiddenValues } = await import('../../src/components/privacy');
  const { rerender } = render(
    <AllocationSummary total="1" shares={['1', '0']} names={['A', 'B']} />,
  );
  expect(screen.getAllByText(/R\$\s0,01/)).toHaveLength(2);
  rerender(
    <HiddenValues value={true}>
      <MoneyValue cents="123456" />
      <MoneyValue cents={null} />
    </HiddenValues>,
  );
  expect(screen.getByText('Valor oculto')).toBeVisible();
  expect(screen.getByText('Não disponível')).toBeVisible();
  expect(document.body.textContent).not.toContain('1.234');
  rerender(<MoneyValue cents="-1490" currency="USD" />);
  expect(screen.getByText(/-USD\s14,90/)).toBeVisible();
  rerender(
    <HiddenValues value={true}>
      <MoneyValue cents="-1490" currency="USD" />
    </HiddenValues>,
  );
  expect(screen.getByText('Valor oculto')).toBeVisible();
  expect(document.body.textContent).not.toContain('14,90');
  rerender(<AllocationSummary total="1" shares={['1', '1']} names={['A', 'B']} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Rateio não confirmado');
  cleanup();
});
