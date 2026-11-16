'use client';
import { Icon } from '@/components/ui/icon';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { z } from 'zod';
import { syncJobReadSchema, syncJobResultSchema } from '@/domain/sync';
import { parseResult } from '@/server/commands/result';
import { Button } from '@/components/ui/button';

const states = {
  PENDING: 'Pendente',
  RUNNING: 'Buscando dados',
  RETRY: 'Aguardar nova tentativa',
  BLOCKED: 'Ação necessária',
  COMPLETE: 'Concluída',
};
const errors: Record<string, string> = {
  CONSENT_EXPIRED: 'Autorização vencida. Renove no provedor e confirme a conexão.',
  AUTHORIZATION_REQUIRED: 'O titular precisa autorizar a busca nesta conexão.',
  CREDENTIALS_REQUIRED: 'Configuração da integração necessária.',
  MAPPING_REQUIRED: 'Confira a correspondência das contas antes de retomar.',
  RATE_LIMITED: 'A integração limitou as chamadas. Aguarde a próxima tentativa.',
  QUOTA_BLOCKED:
    'O orçamento local de chamadas está bloqueado. Confira a configuração ou aguarde a próxima janela.',
  PROVIDER_REJECTED: 'A integração recusou a consulta. Confira a conexão no Dashboard oficial.',
  PROVIDER_UNAVAILABLE: 'Falha temporária na integração. O histórico permanece disponível.',
  RETRY_EXHAUSTED: 'Três tentativas sem progresso. Confira a conexão antes de retomar.',
};
export function SyncControls({
  connectionId,
  version,
  canRequest,
  canResume,
  jobs,
}: {
  connectionId: string;
  version: number;
  canRequest: boolean;
  canResume: boolean;
  jobs: z.infer<typeof syncJobReadSchema>[];
}) {
  const router = useRouter();
  const keys = useRef(new Map<string, string>());
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function send(kind: 'connections' | 'jobs', id: string, targetVersion: number) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    const identity = `${kind}:${id}:${targetVersion}`;
    const key = keys.current.get(identity) ?? crypto.randomUUID();
    keys.current.set(identity, key);
    try {
      const response = await fetch(
        `/api/sync/${kind}/${id}/${kind === 'jobs' ? 'resume' : 'request'}`,
        {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: targetVersion, key }),
        },
      );
      const result = parseResult(await response.json(), syncJobResultSchema);
      if (response.ok && result.ok) {
        keys.current.delete(identity);
        setMessage(
          kind === 'connections'
            ? 'Busca agendada. Atualize a situação para acompanhar.'
            : 'Retomada solicitada. O ponto salvo foi preservado.',
        );
        router.refresh();
      } else
        setError(
          !result.ok
            ? `${result.message}${result.retryAfterSeconds !== undefined ? ` Aguarde pelo menos ${result.retryAfterSeconds} segundos.` : ''}`
            : 'Não foi possível confirmar a solicitação.',
        );
    } catch {
      setError('Resultado não confirmado. Confira a situação antes de tentar novamente.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <div>
      <h3>Sincronização em segundo plano</h3>
      <p>
        A busca lê dados já disponíveis na integração e não força atualização bancária. Os dados não
        são instantâneos. O ponto salvo permite continuar depois; fechar a página não apaga a
        solicitação. A execução pode aguardar uma retomada ou a rotina diária.
      </p>
      <div className="flex flex-wrap gap-4">
        {canRequest && (
          <Button
            type="button"
            disabled={busy}
            onClick={() => void send('connections', connectionId, version)}
          >
            Buscar dados disponíveis
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => router.refresh()}
          size="icon"
          aria-label="Atualizar situação"
          title="Atualizar situação"
        >
          <Icon name="refresh" />
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Enviando solicitação…</p>}
      {jobs.length === 0 ? (
        <p>Nenhuma sincronização agendada nesta conexão.</p>
      ) : (
        jobs.map((job) => (
          <div key={job.id} data-testid={`sync-job-${job.id}`}>
            <p>Situação mais recente: {states[job.state]}.</p>
            {job.last_error_code && (
              <p>
                {errors[job.last_error_code] ??
                  'Não foi possível concluir a última tentativa. O histórico foi preservado.'}
              </p>
            )}
            {job.next_attempt_at && (
              <p>
                Próxima tentativa permitida:{' '}
                {new Intl.DateTimeFormat('pt-BR', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                  timeZone: 'America/Fortaleza',
                }).format(new Date(job.next_attempt_at))}{' '}
                (Fortaleza).
              </p>
            )}
            {canResume && job.state !== 'COMPLETE' && (
              <Button
                type="button"
                disabled={busy}
                variant="outline"
                onClick={() => void send('jobs', job.id, job.version)}
              >
                Retomar sincronização
              </Button>
            )}
          </div>
        ))
      )}
    </div>
  );
}
