'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import {
  connectionFormFields,
  aliasFields,
  mockConnectionItems,
  mockReconnectionItems,
  type AccountChoice,
  type CredentialSlot,
  type ConnectionMode,
} from '@/domain/connections';
import { Button } from '@/components/ui/button';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { accountTypeLabels } from '@/components/manual-summary';
import type { ManualCatalog } from '@/server/manual-catalog';
import { registerConnection, availableAccounts, linkAccount } from './actions';

type AccountOption = Pick<ManualCatalog['accounts'][number], 'id' | 'name' | 'type'>;
export function ConnectionForm({
  slot,
  mode,
  configured,
}: {
  slot: CredentialSlot;
  mode: ConnectionMode;
  configured: boolean;
}) {
  const router = useRouter();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState('');
  const [success, setSuccess] = useState(false);
  const sending = useRef(false);
  const form = useForm<z.infer<typeof connectionFormFields>>({
    resolver: zodResolver(connectionFormFields),
    defaultValues: { slot, itemId: mode === 'mock' ? mockConnectionItems[slot] : '', reason: '' },
  });
  const errors = form.formState.errors;
  return (
    <form
      className="form-panel"
      aria-label="Configurar conexão"
      method="post"
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit(async (values) => {
          if (sending.current) return;
          sending.current = true;
          setMessage('');
          setSuccess(false);
          try {
            const result = await registerConnection({ ...values, key, version: 0 });
            setSuccess(result.ok);
            setMessage(result.ok ? 'Conexão vinculada.' : result.message);
            if (result.ok) {
              setKey(crypto.randomUUID());
              router.refresh();
            }
          } catch {
            setMessage(
              'Resultado não confirmado. Seus campos foram preservados; confira a lista antes de tentar novamente.',
            );
          } finally {
            sending.current = false;
          }
        })(event);
      }}
    >
      <h3>Vincular sua conexão</h3>
      {mode === 'mock' && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            form.setValue('itemId', mockReconnectionItems[slot], { shouldValidate: true });
          }}
        >
          Usar demonstração de reconexão
        </Button>
      )}
      <p>Espaço {slot}. O identificador é obtido no Dashboard oficial após preparar a conexão.</p>
      {mode === 'mock' && (
        <p>
          Demonstração sintética disponível:{' '}
          <code className="[overflow-wrap:anywhere]">{mockConnectionItems[slot]}</code>.
        </p>
      )}
      {!configured && (
        <p role="status">
          O acesso deste espaço precisa ser configurado no servidor antes da conexão.
        </p>
      )}
      {message && <p role={success ? 'status' : 'alert'}>{message}</p>}
      <fieldset
        className="form-fields"
        disabled={!configured || !form.formState.isReady || form.formState.isSubmitting}
      >
        <input type="hidden" {...form.register('slot')} />
        <div className="field">
          <label htmlFor="connection-item">Identificador da conexão</label>
          <input
            id="connection-item"
            {...form.register('itemId')}
            aria-invalid={!!errors.itemId}
            aria-describedby="connection-item-error"
          />
          <p id="connection-item-error" role={errors.itemId ? 'alert' : undefined}>
            {errors.itemId?.message}
          </p>
        </div>
        <div className="field">
          <label htmlFor="connection-reason">Motivo da configuração</label>
          <input
            id="connection-reason"
            maxLength={500}
            {...form.register('reason')}
            aria-invalid={!!errors.reason}
            aria-describedby="connection-reason-error"
          />
          <p id="connection-reason-error" role={errors.reason ? 'alert' : undefined}>
            {errors.reason?.message}
          </p>
        </div>
        <Button type="submit">
          {form.formState.isSubmitting
            ? 'Validando conexão…'
            : mode === 'personal'
              ? 'Vincular conexão'
              : 'Vincular conexão sintética'}
        </Button>
      </fieldset>
    </form>
  );
}

export function AliasForm({
  connectionId,
  accounts,
}: {
  connectionId: string;
  accounts: AccountOption[];
}) {
  const router = useRouter();
  const [choices, setChoices] = useState<AccountChoice[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [review, setReview] = useState<z.infer<typeof aliasFields> | null>(null);
  const fetching = useRef(false);
  const form = useForm<z.infer<typeof aliasFields>>({
    resolver: zodResolver(aliasFields),
    defaultValues: { connectionId, accountId: '', externalAccountId: '', reason: '' },
  });
  const errors = form.formState.errors;
  const prefix = `alias-${connectionId}`;
  return (
    <div>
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
            setError('Não foi possível consultar a conexão. Suas seleções foram preservadas.');
          } finally {
            fetching.current = false;
            setPending(false);
          }
        }}
      >
        Consultar contas disponíveis
      </Button>
      {pending && <p role="status">Consultando as contas da integração.</p>}
      {error && <p role="alert">{error}</p>}
      {choices?.length === 0 && (
        <p>
          Nenhuma conta foi disponibilizada nesta consulta. As correspondências anteriores
          permanecem no histórico.
        </p>
      )}
      {choices && choices.length > 0 && (
        <form
          className="form-panel"
          aria-label="Correspondência de conta"
          method="post"
          noValidate
          onSubmit={(event) => event.preventDefault()}
        >
          <fieldset
            className="form-fields"
            disabled={pending || !!error || !form.formState.isReady}
          >
            <input type="hidden" {...form.register('connectionId')} />
            <div className="field">
              <label htmlFor={`${prefix}-external`}>Conta da conexão</label>
              <select
                id={`${prefix}-external`}
                {...form.register('externalAccountId')}
                aria-invalid={!!errors.externalAccountId}
                aria-describedby={`${prefix}-external-error`}
              >
                <option value="">Selecione a conta</option>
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
              <label htmlFor={`${prefix}-account`}>Conta do aplicativo</label>
              <select
                id={`${prefix}-account`}
                {...form.register('accountId')}
                aria-invalid={!!errors.accountId}
                aria-describedby={`${prefix}-account-error`}
              >
                <option value="">Selecione a conta correspondente</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {accountTypeLabels[account.type]}
                  </option>
                ))}
              </select>
              <p id={`${prefix}-account-error`} role={errors.accountId ? 'alert' : undefined}>
                {errors.accountId?.message}
              </p>
            </div>
            {accounts.length === 0 && (
              <p>
                Cadastre uma conta própria ou conjunta em Contas e cartões para confirmar a
                correspondência.
              </p>
            )}
            <div className="field">
              <label htmlFor={`${prefix}-reason`}>Motivo da correspondência</label>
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
              triggerLabel="Revisar correspondência"
              title="Confirmar correspondência de conta"
              beforeOpen={async () => {
                if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
                setReview(aliasFields.parse(form.getValues()));
                return true;
              }}
              onConfirm={async () => {
                if (!review)
                  return { ok: false, message: 'Revise a correspondência antes de confirmar.' };
                const result = await linkAccount({ ...review, key, version: 0 });
                if (result.ok) {
                  setKey(crypto.randomUUID());
                  router.refresh();
                  return { ok: true };
                }
                return { ok: false, message: result.message };
              }}
            >
              <p>
                Conta da conexão:{' '}
                {choices.find((account) => account.id === review?.externalAccountId)?.name ??
                  'Nome não informado'}
                .
              </p>
              <p>
                Conta do aplicativo:{' '}
                {accounts.find((account) => account.id === review?.accountId)?.name ??
                  'Conta não selecionada'}
                .
              </p>
              <p>
                As próximas leituras desta conexão usarão a conta selecionada. Confira titularidade,
                tipo e moeda.
              </p>
            </FinancialConfirmation>
          </fieldset>
        </form>
      )}
    </div>
  );
}
