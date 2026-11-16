// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FinancialConfirmation } from '../../src/components/financial-confirmation';
afterEach(cleanup);

it('US-03-02: valida os campos antes de abrir a confirmação', async () => {
  const review = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(
    <FinancialConfirmation
      triggerLabel="Revisar renda"
      title="Confirmar renda"
      beforeOpen={review}
      onConfirm={async () => ({ ok: true })}
    >
      <p>Resumo validado</p>
    </FinancialConfirmation>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar renda' }));
  await waitFor(() => expect(review).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar renda' }));
  await waitFor(() => expect(screen.getByRole('dialog')).toBeVisible());
});

it('US-03-03: prévia inicia no título antes dos controles de confirmação', async () => {
  render(
    <FinancialConfirmation
      triggerLabel="Revisar compra"
      title="Conferir compra"
      onConfirm={async () => ({ ok: true })}
    >
      <p>Resumo dos valores e responsabilidades.</p>
    </FinancialConfirmation>,
  );
  const trigger = screen.getByRole('button', { name: 'Revisar compra' });
  expect(trigger).toHaveAttribute('aria-label', 'Revisar compra');
  expect(trigger).toHaveAttribute('title', 'Revisar compra');
  expect(trigger.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  fireEvent.click(trigger);
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Conferir compra' })).toHaveFocus(),
  );
  expect(screen.getByRole('button', { name: 'Confirmar' })).toHaveTextContent('Confirmar');
  expect(screen.getByRole('button', { name: 'Cancelar' })).toHaveTextContent('Cancelar');
});

it('US-02-02: confirma uma vez, mantém erro e devolve foco ao cancelar', async () => {
  type Outcome = { ok: true } | { ok: false; message: string };
  let complete: (value: Outcome) => void = () => {};
  const save = vi.fn(
    () =>
      new Promise<Outcome>((resolve) => {
        complete = resolve;
      }),
  );
  render(
    <FinancialConfirmation triggerLabel="Revisar alteração" title="Conferir renda" onConfirm={save}>
      <p>Este valor ficará como rascunho.</p>
    </FinancialConfirmation>,
  );
  const trigger = screen.getByRole('button', { name: 'Revisar alteração' });
  fireEvent.click(trigger);
  const confirm = screen.getByRole('button', { name: 'Confirmar' });
  act(() => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Confirmando…' })).toBeDisabled();
  await act(async () => complete({ ok: false, message: 'A versão mudou. Recarregue.' }));
  expect(screen.getByRole('alert')).toHaveTextContent('A versão mudou');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.getByRole('alert')).toHaveTextContent('A versão mudou');
  save.mockResolvedValueOnce({ ok: true });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Alteração registrada'));
});

it('US-02-02: falha inesperada não expõe erro técnico', async () => {
  render(
    <FinancialConfirmation
      triggerLabel="Revisar"
      title="Conferir"
      onConfirm={async () => {
        throw new Error('SQL token-secreto');
      }}
    >
      <p>Efeito revisável.</p>
    </FinancialConfirmation>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revisar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível'));
  expect(document.body.textContent).not.toContain('token-secreto');
});
