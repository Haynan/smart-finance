'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { reconnectFields, type AccountChoice } from '@/domain/connections';
import { Button } from '@/components/ui/button';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { accountTypeLabels } from '@/components/manual-summary';
import { availableAccounts, reconnectAccount } from './actions';

export type ReconnectionOption = {
  id: string;
  version: number;
  accountName: string;
  externalAccountId: string;
  itemId: string;
};

export function ReconnectionForm({
  connectionId,
  version,
  aliases,
}: {
  connectionId: string;
  version: number;
  aliases: ReconnectionOption[];
}) {
  const router = useRouter();
  const [choices, setChoices] = useState<AccountChoice[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [review, setReview] = useState<z.infer<typeof reconnectFields> | null>(null);
  const fetching = useRef(false);
  const form = useForm<z.infer<typeof reconnectFields>>({
    resolver: zodResolver(reconnectFields),
    defaultValues: {
      connectionId,
      oldAliasId: '',
      oldAliasVersion: 1,
      externalAccountId: '',
      reason: '',
    },
  });
  const errors = form.formState.errors;
  const prefix = `reconnect-${connectionId}`;
  return (
    <div>
      <h4>Reconectar uma conta já cadastrada</h4>
      <p>
        Substitua a referência anterior pela nova referência da mesma conta. A conta do aplicativo e
        seu histórico serão preservados.
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        onClick={async () => {
          if (fetching.current) return;
          fetching.current = true;
          setPending(true);
          setError('');
          try {
            const result = await availableAccounts(connectionId);
            if (result.ok) setChoices(result.data);
            else setError(result.message);
          } catch {
            setError('Não foi possível consultar a nova conexão. Suas seleções foram preservadas.');
          } finally {
            fetching.current = false;
            setPending(false);
          }
        }}
      >
        Consultar contas para reconexão
      </Button>
      {pending && <p role="status">Consultando as contas da nova conexão.</p>}
      {error && <p role="alert">{error}</p>}
      {choices?.length === 0 && (
        <p>Nenhuma conta disponível nesta consulta. O histórico anterior permanece guardado.</p>
      )}
      {choices && choices.length > 0 && (
        <form
          className="form-panel"
          aria-label="Reconexão de conta"
          method="post"
          noValidate
          onSubmit={(event) => event.preventDefault()}
          onChange={() => {
            setKey(crypto.randomUUID());
            setReview(null);
          }}
        >
          <fieldset
            className="form-fields"
            disabled={pending || !!error || !form.formState.isReady}
          >
            <input type="hidden" {...form.register('connectionId')} />
            <input type="hidden" {...form.register('oldAliasVersion', { valueAsNumber: true })} />
            <div className="field">
              <label htmlFor={`${prefix}-old`}>Correspondência anterior</label>
              <select
                id={`${prefix}-old`}
                {...form.register('oldAliasId', {
                  onChange: (event) => {
                    const previous = aliases.find((alias) => alias.id === event.target.value);
                    if (previous) form.setValue('oldAliasVersion', previous.version);
                  },
                })}
                aria-invalid={!!errors.oldAliasId}
                aria-describedby={`${prefix}-old-error`}
              >
                <option value="">Selecione a correspondência anterior</option>
                {aliases.map((alias) => (
                  <option key={alias.id} value={alias.id}>
                    {alias.accountName} · {alias.externalAccountId} · conexão {alias.itemId}
                  </option>
                ))}
              </select>
              <p id={`${prefix}-old-error`} role={errors.oldAliasId ? 'alert' : undefined}>
                {errors.oldAliasId?.message}
              </p>
            </div>
            <div className="field">
              <label htmlFor={`${prefix}-external`}>Nova conta da conexão</label>
              <select
                id={`${prefix}-external`}
                {...form.register('externalAccountId')}
                aria-invalid={!!errors.externalAccountId}
                aria-describedby={`${prefix}-external-error`}
              >
                <option value="">Selecione a nova referência</option>
                {choices.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name ?? 'Nome não informado'} · {accountTypeLabels[account.type]} ·{' '}
                    {account.currency}
                  </option>
                ))}
              </select>
              <p
                id={`${prefix}-external-error`}
                role={errors.externalAccountId ? 'alert' : undefined}
              >
                {errors.externalAccountId?.message}
              </p>
            </div>
            <div className="field">
              <label htmlFor={`${prefix}-reason`}>Motivo da reconexão</label>
              <input
                id={`${prefix}-reason`}
                maxLength={500}
                {...form.register('reason')}
                aria-invalid={!!errors.reason}
                aria-describedby={`${prefix}-reason-error`}
              />
              <p id={`${prefix}-reason-error`} role={errors.reason ? 'alert' : undefined}>
                {errors.reason?.message}
              </p>
            </div>
            <FinancialConfirmation
              triggerLabel="Revisar reconexão"
              title="Confirmar reconexão de conta"
              beforeOpen={async () => {
                if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
                setReview(reconnectFields.parse(form.getValues()));
                return true;
              }}
              onConfirm={async () => {
                if (!review)
                  return { ok: false, message: 'Revise a reconexão antes de confirmar.' };
                const result = await reconnectAccount({ ...review, key, version });
                if (result.ok) {
                  setKey(crypto.randomUUID());
                  router.refresh();
                  return { ok: true };
                }
                return { ok: false, message: result.message };
              }}
            >
              <p>
                Conta do aplicativo preservada:{' '}
                {aliases.find((alias) => alias.id === review?.oldAliasId)?.accountName ??
                  'Conta não selecionada'}
                .
              </p>
              <p>
                Referência anterior:{' '}
                <code className="[overflow-wrap:anywhere]">
                  {aliases.find((alias) => alias.id === review?.oldAliasId)?.externalAccountId}
                </code>
                .
              </p>
              <p>
                Nova conta da conexão:{' '}
                {choices.find((account) => account.id === review?.externalAccountId)?.name ??
                  'Nome não informado'}{' '}
                · <code className="[overflow-wrap:anywhere]">{review?.externalAccountId}</code>.
              </p>
              <p>
                A referência anterior será encerrada. O histórico, as classificações e os vínculos
                financeiros serão conservados. Confira se é a mesma conta, com o mesmo tipo e moeda.
              </p>
            </FinancialConfirmation>
          </fieldset>
        </form>
      )}
    </div>
  );
}
