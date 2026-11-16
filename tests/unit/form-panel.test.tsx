// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { FormPanel } from '@/components/form-panel';
import { OfflineContext } from '@/components/connectivity';
import { HiddenValues } from '@/components/privacy';

afterEach(cleanup);

it.each(['hidden', 'inert', 'aria-hidden'] as const)(
  'novo erro sob %s revela após mostrar, sem antecipar conteúdo ou roubar foco',
  async (attribute) => {
    const content = (masked: boolean, error: string) => (
      <>
        <HiddenValues value={true}>
          <FormPanel title="Classificar selecionados" defaultOpen>
            <form
              {...(attribute === 'aria-hidden'
                ? { 'aria-hidden': masked || undefined }
                : { [attribute]: masked })}
            >
              <input aria-label="Motivo da classificação" defaultValue="Rascunho sintético" />
              {error && <p role="alert">{error}</p>}
            </form>
          </FormPanel>
        </HiddenValues>
        <input aria-label="Outro formulário" />
      </>
    );
    const { rerender } = render(content(false, ''));
    const field = screen.getByLabelText('Motivo da classificação');
    fireEvent.change(field, { target: { value: 'Rascunho conservado durante a prévia' } });
    const panel = screen.getByText('Classificar selecionados').closest('details')!;
    panel.open = false;
    rerender(content(true, ''));
    rerender(content(true, 'A prévia não pôde ser concluída.'));
    await act(async () => {});
    expect(panel).not.toHaveAttribute('open');
    expect(screen.getByText('A prévia não pôde ser concluída.')).not.toBeVisible();
    expect(field.closest('form')).toHaveAttribute(attribute);
    screen.getByLabelText('Outro formulário').focus();
    rerender(content(false, 'A prévia não pôde ser concluída.'));
    await waitFor(() => expect(panel).toHaveAttribute('open'));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.getByLabelText('Motivo da classificação')).toBe(field);
    expect(field).toHaveValue('Rascunho conservado durante a prévia');
    expect(screen.getByLabelText('Outro formulário')).toHaveFocus();
  },
);

it('ocultar e mostrar erro antigo não desfaz o recolhimento manual', async () => {
  const content = (masked: boolean) => (
    <FormPanel title="Classificar selecionados">
      <form hidden={masked} inert={masked}>
        <p role="alert">Erro já conferido</p>
      </form>
    </FormPanel>
  );
  const { rerender } = render(content(false));
  const panel = screen.getByText('Classificar selecionados').closest('details')!;
  await waitFor(() => expect(panel).toHaveAttribute('open'));
  panel.open = false;
  rerender(content(true));
  await act(async () => {});
  rerender(content(false));
  await act(async () => {});
  expect(panel).not.toHaveAttribute('open');
});

it('ocultação financeira global não bloqueia erro de cadastro cujo formulário continua disponível', async () => {
  const content = (error: string) => (
    <HiddenValues value={true}>
      <FormPanel title="Nova categoria">
        <form>{error && <p role="alert">{error}</p>}</form>
      </FormPanel>
    </HiddenValues>
  );
  const { rerender } = render(content(''));
  rerender(content('Categoria não pôde ser criada.'));
  await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
});

it('resolver pendência mantém aberto o painel e seu resultado confirmado', () => {
  const content = (pending: boolean, message: string) => (
    <FormPanel title="Saldo inicial" defaultOpen={pending}>
      <input aria-label="Motivo do saldo" defaultValue="Conferência sintética" />
      <p role="status">{message}</p>
    </FormPanel>
  );
  const { rerender } = render(content(true, 'Aguardando aceite'));
  const field = screen.getByLabelText('Motivo do saldo');
  const panel = screen.getByText('Saldo inicial').closest('details')!;
  expect(panel).toHaveAttribute('open');
  rerender(content(false, 'Saldo inicial confirmado'));
  expect(panel).toHaveAttribute('open');
  expect(screen.getByRole('status')).toBeVisible();
  expect(screen.getByLabelText('Motivo do saldo')).toBe(field);
  expect(field).toHaveValue('Conferência sintética');
});

it('recolhimento manual permanece ao re-renderizar sem uma nova pendência', () => {
  const content = (pending: boolean, message: string) => (
    <FormPanel title="Saldo inicial" defaultOpen={pending}>
      <p>{message}</p>
    </FormPanel>
  );
  const { rerender } = render(content(true, 'Aguardando aceite'));
  const panel = screen.getByText('Saldo inicial').closest('details')!;
  panel.open = false;
  rerender(content(true, 'Outro dado atualizado'));
  expect(panel).not.toHaveAttribute('open');
  rerender(content(false, 'Saldo inicial confirmado'));
  expect(panel).not.toHaveAttribute('open');
});

it('uma nova pendência revela o painel sem mover foco ou remontar campos', async () => {
  const content = (pending: boolean) => (
    <>
      <FormPanel title="Saldo inicial" defaultOpen={pending}>
        <input aria-label="Motivo do saldo" defaultValue="Conferência sintética" />
      </FormPanel>
      <input aria-label="Outro formulário" />
    </>
  );
  const { rerender } = render(content(false));
  const field = screen.getByLabelText('Motivo do saldo');
  screen.getByLabelText('Outro formulário').focus();
  rerender(content(true));
  await waitFor(() =>
    expect(screen.getByText('Saldo inicial').closest('details')).toHaveAttribute('open'),
  );
  expect(screen.getByLabelText('Motivo do saldo')).toBe(field);
  expect(screen.getByLabelText('Outro formulário')).toHaveFocus();
});

it('erro recebido offline permanece privado e se revela ao reconectar sem mover foco', async () => {
  const content = (offline: boolean, error: string) => (
    <>
      <OfflineContext value={offline}>
        <div hidden={offline} inert={offline}>
          <FormPanel title="Nova conta">
            <input aria-label="Rascunho da conta" defaultValue="Conta sintética preservada" />
            {error && <p role="alert">{error}</p>}
          </FormPanel>
        </div>
      </OfflineContext>
      <input aria-label="Outro formulário" />
    </>
  );
  const { rerender } = render(content(false, ''));
  const panel = screen.getByText('Nova conta').closest('details')!;
  rerender(content(true, ''));
  rerender(content(true, 'Resultado não confirmado durante a desconexão.'));
  await act(async () => {});
  expect(panel).not.toHaveAttribute('open');
  expect(screen.getByText('Resultado não confirmado durante a desconexão.')).not.toBeVisible();
  expect(panel.closest('[hidden]')).toHaveAttribute('hidden');
  expect(panel.closest('[inert]')).toHaveAttribute('inert');
  screen.getByLabelText('Outro formulário').focus();
  rerender(content(false, 'Resultado não confirmado durante a desconexão.'));
  await waitFor(() => expect(panel).toHaveAttribute('open'));
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.getByLabelText('Rascunho da conta')).toHaveValue('Conta sintética preservada');
  expect(screen.getByLabelText('Outro formulário')).toHaveFocus();
});

it('recolher o painel mantém os campos montados e preserva o rascunho', () => {
  render(
    <FormPanel title="Nova conta" defaultOpen>
      <input aria-label="Nome da conta" defaultValue="Conta sintética" />
    </FormPanel>,
  );
  const field = screen.getByLabelText('Nome da conta');
  const panel = screen.getByText('Nova conta').closest('details')!;
  fireEvent.change(field, { target: { value: 'Rascunho próprio' } });
  panel.open = false;
  expect(field).toBeInTheDocument();
  expect(field).not.toBeVisible();
  panel.open = true;
  expect(screen.getByLabelText('Nome da conta')).toBe(field);
  expect(field).toHaveValue('Rascunho próprio');
});

it('erro assíncrono revela o painel recolhido sem roubar foco de outro formulário', async () => {
  let finish: () => void = () => {};
  function Forms() {
    const [error, setError] = useState('');
    return (
      <>
        <FormPanel title="Nova conta" defaultOpen>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              await new Promise<void>((resolve) => {
                finish = resolve;
              });
              setError('Resultado não confirmado. Revise esta conta.');
            }}
          >
            <input aria-label="Nome da conta" defaultValue="Rascunho próprio" />
            <button>Enviar conta</button>
            {error && <p role="alert">{error}</p>}
          </form>
        </FormPanel>
        <FormPanel title="Nova categoria" defaultOpen>
          <input aria-label="Nome da categoria" />
        </FormPanel>
      </>
    );
  }
  render(<Forms />);
  fireEvent.click(screen.getByRole('button', { name: 'Enviar conta' }));
  const panel = screen.getByText('Nova conta').closest('details')!;
  panel.open = false;
  screen.getByLabelText('Nome da categoria').focus();
  await act(async () => finish());
  await waitFor(() => expect(panel).toHaveAttribute('open'));
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.getByLabelText('Nome da categoria')).toHaveFocus();
  expect(screen.getByLabelText('Nome da conta')).toHaveValue('Rascunho próprio');
});

it('invalidação abre os details ancestrais antes do handler de foco do campo', () => {
  let openAtInvalid = false;
  render(
    <details>
      <summary>Cadastros</summary>
      <FormPanel title="Nova conta">
        <input
          aria-label="Nome obrigatório"
          required
          onInvalid={(event) => {
            openAtInvalid = [...document.querySelectorAll('details')].every((node) => node.open);
            event.currentTarget.focus();
          }}
        />
      </FormPanel>
    </details>,
  );
  fireEvent.invalid(screen.getByLabelText('Nome obrigatório'));
  expect(openAtInvalid).toBe(true);
  expect(screen.getByLabelText('Nome obrigatório')).toHaveFocus();
});

it('submit abre antes do fluxo RHF focar o primeiro erro, sem trocar o form', () => {
  let openAtSubmit = false;
  render(
    <FormPanel title="Nova conta">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          openAtSubmit = event.currentTarget.closest('details')!.open;
          screen.getByLabelText('Nome obrigatório').focus();
        }}
      >
        <input aria-label="Nome obrigatório" />
      </form>
    </FormPanel>,
  );
  fireEvent.submit(screen.getByLabelText('Nome obrigatório').closest('form')!);
  expect(openAtSubmit).toBe(true);
  expect(screen.getByLabelText('Nome obrigatório')).toHaveFocus();
});

it('erro antigo não impede recolher; somente nova mensagem ou invalidação reabre', async () => {
  const content = (message: string, help: string) => (
    <FormPanel title="Nova conta">
      <p role="alert">{message}</p>
      <p>{help}</p>
    </FormPanel>
  );
  const { rerender } = render(content('Revise o nome', 'Ajuda inicial'));
  const panel = screen.getByText('Nova conta').closest('details')!;
  await waitFor(() => expect(panel).toHaveAttribute('open'));
  panel.open = false;
  rerender(content('Revise o nome', 'Ajuda atualizada'));
  await act(async () => {});
  expect(panel).not.toHaveAttribute('open');
  rerender(content('A versão mudou. Confira novamente.', 'Ajuda atualizada'));
  await waitFor(() => expect(panel).toHaveAttribute('open'));
});

it('não revela ancestors hidden/inert nem abre painel de conteúdo privado indisponível', async () => {
  const { rerender } = render(
    <div hidden inert>
      <FormPanel title="Conta privada">
        <p />
      </FormPanel>
    </div>,
  );
  rerender(
    <div hidden inert>
      <FormPanel title="Conta privada">
        <p role="alert">Erro privado</p>
      </FormPanel>
    </div>,
  );
  await act(async () => {});
  expect(screen.getByText('Conta privada').closest('details')).not.toHaveAttribute('open');
  expect(screen.getByText('Erro privado').closest('[hidden]')).toHaveAttribute('hidden');
  expect(screen.getByText('Erro privado').closest('[inert]')).toHaveAttribute('inert');
});
