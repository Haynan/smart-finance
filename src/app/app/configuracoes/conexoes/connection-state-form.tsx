'use client';
import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { connectionStateFields } from '@/domain/connections';
import { Button } from '@/components/ui/button';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { pauseConnection, refreshConnection } from './actions';

export function ConnectionStateForm({
  connectionId,
  version,
  status,
  configured,
}: {
  connectionId: string;
  version: number;
  status: 'ACTIVE' | 'PAUSED';
  configured: boolean;
}) {
  const router = useRouter();
  const prefix = useId();
  const field = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const keys = useRef(new Map<string, string>());
  const [reason, setReason] = useState('');
  const [review, setReview] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const pause = status === 'ACTIVE';
  function validate() {
    const parsed = connectionStateFields.safeParse({ connectionId, reason });
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      field.current?.focus();
      return null;
    }
    setError('');
    return parsed.data.reason;
  }
  async function send(kind: 'pause' | 'verify' | 'resume', explanation: string) {
    if (sending.current || refreshing)
      return { ok: false as const, message: 'Aguarde a solicitação em andamento.' };
    sending.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    const identity = `${kind}:${version}:${explanation}`;
    const key = keys.current.get(identity) ?? crypto.randomUUID();
    keys.current.set(identity, key);
    try {
      const input = { connectionId, version, key, reason: explanation };
      const result =
        kind === 'pause'
          ? await pauseConnection(input)
          : await refreshConnection({ ...input, resume: kind === 'resume' });
      if (!result.ok) {
        setError(result.message);
        return { ok: false as const, message: result.message };
      }
      keys.current.delete(identity);
      setMessage(
        kind === 'pause'
          ? 'Conexão pausada no aplicativo. O histórico permanece disponível.'
          : result.data.blockedCode
            ? `Verificação registrada. Ainda há um impedimento para buscar dados. Confira os avisos.${kind === 'resume' ? ' A conexão não foi reativada.' : ''}`
            : kind === 'resume'
              ? 'Conexão retomada no aplicativo. As buscas em segundo plano estão habilitadas.'
              : 'Autorização verificada. A situação no aplicativo foi mantida; nenhum dado financeiro foi importado.',
      );
      startTransition(() => router.refresh());
      return { ok: true as const };
    } catch {
      const message =
        'Resultado não confirmado. Confira a situação antes de tentar novamente; seu motivo foi preservado.';
      setError(message);
      return { ok: false as const, message };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="form-panel"
      aria-label="Administrar conexão"
      method="post"
      onSubmit={(event) => event.preventDefault()}
    >
      <h3>Autorização e pausa</h3>
      <p>
        Para renovar ou revogar a autorização externa, abra o Dashboard oficial que você já utiliza
        e confira a conexão. A pausa no aplicativo não revoga a autorização externa.
      </p>
      <p>
        Se a renovação gerar outro identificador, vincule a nova conexão e confirme a
        correspondência com a mesma conta do aplicativo para preservar o histórico.
      </p>
      <fieldset className="form-fields" disabled={busy || refreshing}>
        <div className="field">
          <label htmlFor={`${prefix}-reason`}>Motivo da alteração</label>
          <input
            ref={field}
            id={`${prefix}-reason`}
            maxLength={500}
            value={reason}
            aria-invalid={!!error}
            aria-describedby={`${prefix}-error`}
            onChange={(event) => {
              setReason(event.target.value);
              keys.current.clear();
              setError('');
            }}
          />
        </div>
        <div className="flex flex-wrap gap-4">
          <Button
            type="button"
            variant="outline"
            disabled={!configured}
            onClick={() => {
              const explanation = validate();
              if (explanation) void send('verify', explanation);
            }}
          >
            Verificar autorização
          </Button>
          <FinancialConfirmation
            triggerLabel={pause ? 'Pausar no aplicativo' : 'Retomar no aplicativo'}
            title={pause ? 'Confirmar pausa no aplicativo' : 'Confirmar retomada no aplicativo'}
            beforeOpen={async () => {
              if (sending.current || refreshing) return false;
              if (!pause && !configured) {
                setError('Configure o acesso deste espaço no servidor antes de retomar.');
                return false;
              }
              const explanation = validate();
              if (!explanation) return false;
              setReview(explanation);
              return true;
            }}
            onConfirm={() => send(pause ? 'pause' : 'resume', review)}
          >
            <p>
              {pause
                ? 'A pausa interrompe novas buscas no aplicativo e não revoga a autorização externa. O histórico permanece disponível.'
                : 'A retomada verifica a autorização no provedor e habilita buscas em segundo plano, inclusive solicitações já salvas. Os dados não são instantâneos.'}
            </p>
            <p>Motivo: {review}.</p>
          </FinancialConfirmation>
        </div>
      </fieldset>
      {!configured && (
        <p>
          O acesso deste espaço precisa ser configurado no servidor para verificar ou retomar a
          conexão.
        </p>
      )}
      <p id={`${prefix}-error`} role={error ? 'alert' : undefined}>
        {error}
      </p>
      {message && <p role="status">{message}</p>}
      {busy && <p role="status">Conferindo a solicitação…</p>}
      {refreshing && <p role="status">Atualizando a situação da conexão…</p>}
    </form>
  );
}
