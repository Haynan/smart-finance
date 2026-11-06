'use client';
import { useActionState } from 'react';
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
  const [state, action, pending] = useActionState(renameHousehold, null);
  if (state?.ok)
    return (
      <section>
        <h2>Nome atualizado</h2>
        <p>{state.data.name}</p>
        <p>
          Alteração registrada no histórico.{' '}
          <a href="/settings/security">Recarregar configurações</a>
        </p>
      </section>
    );
  return (
    <section>
      <h2>Nome da família</h2>
      <form action={action}>
        {state && !state.ok && (
          <p role="alert">
            {state.message} Referência: {state.correlationId}
          </p>
        )}
        <input type="hidden" name="expectedVersion" value={version} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <label htmlFor="household-name">Nome</label>
        <input id="household-name" name="name" defaultValue={name} maxLength={100} required />
        <label htmlFor="rename-reason">Motivo da alteração</label>
        <input id="rename-reason" name="reason" minLength={3} maxLength={500} required />
        <button disabled={pending}>Salvar nome</button>
      </form>
    </section>
  );
}
