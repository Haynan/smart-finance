'use client';
import { Button } from '@/components/ui/button';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { householdNameFields } from '@/domain/household';
import type { CommandResult } from '@/server/commands/result';
import { renameHousehold } from './actions';

export function HouseholdForm({
  name,
  version,
  idempotencyKey,
}: {
  name: string;
  version: number;
  idempotencyKey: string;
}) {
  const [state, setState] = useState<CommandResult | null>(null);
  const [pending, setPending] = useState(false);
  const [undone, setUndone] = useState(false);
  const [undoError, setUndoError] = useState('');
  const undoKey = useRef<string | null>(null);
  const sending = useRef(false);
  // Uma resposta RSC não aprova uma versão nova em nome de quem está editando.
  const command = useRef({ version, idempotencyKey });
  const {
    register,
    handleSubmit,
    formState: { errors, isReady },
  } = useForm({ resolver: zodResolver(householdNameFields), defaultValues: { name, reason: '' } });
  async function submit(values: { name: string; reason: string }) {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setState(null);
    const form = new FormData();
    form.set('name', values.name);
    form.set('reason', values.reason);
    form.set('expectedVersion', String(command.current.version));
    form.set('idempotencyKey', command.current.idempotencyKey);
    try {
      const result = await renameHousehold(null, form);
      if (result.ok) undoKey.current = crypto.randomUUID();
      setState(result);
    } catch {
      setState({
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Não foi possível confirmar o resultado. Tente novamente com estes dados.',
        correlationId: crypto.randomUUID(),
      });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  async function undo() {
    if (!state?.ok || sending.current || !undoKey.current) return;
    sending.current = true;
    setPending(true);
    setUndoError('');
    const form = new FormData();
    form.set('name', state.data.name);
    form.set('reason', 'Desfazer alteração de nome');
    form.set('expectedVersion', String(state.version));
    form.set('idempotencyKey', undoKey.current);
    form.set('reverseCorrelationId', state.correlationId);
    try {
      const result = await renameHousehold(null, form);
      if (result.ok) {
        setState(result);
        setUndone(true);
      } else setUndoError(`${result.message} Referência: ${result.correlationId}`);
    } catch {
      setUndoError('Não foi possível confirmar o resultado. Tente novamente.');
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  if (state?.ok)
    return (
      <section className="section-group stack">
        <h2>{undone ? 'Alteração desfeita' : 'Nome atualizado'}</h2>
        <p>{state.data.name}</p>
        {undoError && <p role="alert">{undoError}</p>}
        {!undone && (
          <Button variant="outline" type="button" disabled={pending} onClick={undo}>
            {pending ? 'Desfazendo…' : 'Desfazer alteração'}
          </Button>
        )}
        <p>
          Alteração registrada no histórico.{' '}
          <a href="/settings/security">Recarregar configurações</a>
        </p>
      </section>
    );
  return (
    <section className="section-group stack">
      <h2>Nome da família</h2>
      <form
        className="form-panel"
        onSubmit={(event) => {
          void handleSubmit(submit)(event);
        }}
        method="post"
        noValidate
      >
        {state && !state.ok && (
          <p role="alert">
            {state.message} Referência: {state.correlationId}
          </p>
        )}
        {!isReady && <p role="status">Preparando formulário…</p>}
        <fieldset disabled={!isReady || pending} className="form-fields">
          <label htmlFor="household-name">Nome</label>
          <input
            id="household-name"
            {...register('name')}
            defaultValue={name}
            maxLength={100}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? 'household-name-error' : undefined}
          />
          {errors.name && (
            <p id="household-name-error" role="alert">
              {errors.name.message}
            </p>
          )}
          <label htmlFor="rename-reason">Motivo da alteração</label>
          <input
            id="rename-reason"
            {...register('reason')}
            maxLength={500}
            aria-invalid={!!errors.reason}
            aria-describedby={errors.reason ? 'rename-reason-error' : undefined}
          />
          {errors.reason && (
            <p id="rename-reason-error" role="alert">
              {errors.reason.message}
            </p>
          )}
          <Button disabled={pending}>{pending ? 'Salvando…' : 'Salvar nome'}</Button>
        </fieldset>
      </form>
    </section>
  );
}
