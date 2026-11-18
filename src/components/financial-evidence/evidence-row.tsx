import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { useHydrated } from '@/components/use-hydrated';
import type { FinancialEvidenceAttachment } from './financial-evidence-panel';
import {
  attachmentsEndpoint,
  downloadResult,
  evidenceRequest,
  removalResult,
  startEvidenceDownload,
} from './evidence-request';

type Removal = { confirmed: true; version: number; reason: string; key: string };
const downloadError = 'Não foi possível iniciar o download. Tente novamente.';
const removalUnknown = 'Resultado da remoção não confirmado. Tente novamente com este motivo.';
const when = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeZone: 'America/Fortaleza',
});
const formatBytes = new Intl.NumberFormat('pt-BR');
const formats: Record<string, string> = {
  'application/pdf': 'PDF',
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
};

export function EvidenceRow({
  attachment,
  hidden,
  onRemoved,
}: {
  attachment: FinancialEvidenceAttachment;
  hidden: boolean;
  onRemoved: (state: 'DELETE_PENDING' | 'DELETED') => void;
}) {
  const router = useRouter();
  const fieldId = useId();
  const hydrated = useHydrated();
  const input = useRef<HTMLInputElement>(null);
  const errorText = useRef<HTMLParagraphElement>(null);
  const download = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [showReason, setShowReason] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<Removal | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [removal, setRemoval] = useState<'DELETE_PENDING' | 'DELETED' | null>(null);
  const state = removal ?? attachment.state;
  const endpoint = attachmentsEndpoint + '/' + attachment.id;

  useEffect(() => {
    if (hidden || state !== 'ACTIVE') download.current?.abort();
    return () => download.current?.abort();
  }, [hidden, state]);
  useEffect(() => {
    if (showReason && !hidden) input.current?.focus();
  }, [showReason, hidden]);
  useEffect(() => {
    if (error && !hidden) errorText.current?.focus();
  }, [error, hidden]);

  async function requestDownload() {
    if (sending.current || hidden || uncertain || state !== 'ACTIVE') return;
    const abort = new AbortController();
    const path = endpoint + '/download';
    download.current = abort;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await evidenceRequest(path, 'POST', downloadResult, undefined, abort.signal);
      if (abort.signal.aborted) return;
      if (!result.ok || !startEvidenceDownload(path, result.data.url)) setError(downloadError);
    } catch {
      if (!abort.signal.aborted) setError(downloadError);
    } finally {
      download.current = null;
      sending.current = false;
      setBusy(false);
    }
  }

  async function beforeRemove() {
    if (sending.current || hidden || state !== 'ACTIVE') return false;
    if (uncertain && review) return true;
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 500) {
      setReasonError(true);
      input.current?.focus();
      return false;
    }
    setReview({
      version: attachment.version,
      reason: trimmed,
      key: crypto.randomUUID(),
      confirmed: true,
    });
    return true;
  }

  async function remove() {
    if (
      hidden ||
      sending.current ||
      !review ||
      (!uncertain && review.version !== attachment.version)
    )
      return { ok: false as const, message: 'Feche a confirmação e confira os dados atualizados.' };
    sending.current = true;
    setBusy(true);
    try {
      const result = await evidenceRequest(endpoint, 'DELETE', removalResult, review);
      if (!result.ok && result.code !== 'PROVIDER_UNAVAILABLE') {
        setReview(null);
        setUncertain(false);
        if (result.code === 'VERSION_CONFLICT') router.refresh();
        return result;
      }
      if (!result.ok || result.data.id !== attachment.id || result.version <= review.version) {
        setUncertain(true);
        return { ok: false as const, message: removalUnknown };
      }
      setRemoval(result.data.state);
      onRemoved(result.data.state);
      return result;
    } catch {
      setUncertain(true);
      return { ok: false as const, message: removalUnknown };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (hidden || state === 'DELETED') return null;
  const createdAt = new Date(attachment.createdAt);
  return (
    <li className="stack min-w-0 border-b py-3 last:border-0">
      <div className="min-w-0">
        <p className="wrap-anywhere font-semibold">{attachment.fileName}</p>
        <p className="text-sm text-muted-foreground">
          {formats[attachment.mimeType] ?? 'Arquivo'} · {formatBytes.format(attachment.sizeBytes)}{' '}
          bytes
          {Number.isNaN(createdAt.valueOf()) ? '' : ` · ${when.format(createdAt)}`}
        </p>
      </div>
      {state === 'DELETE_PENDING' ? (
        <p>Remoção pendente. Acesso suspenso.</p>
      ) : (
        <>
          <div className="page-actions">
            {!uncertain && (
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label={`Baixar ${attachment.fileName}`}
                title="Baixar comprovante"
                disabled={!hydrated || busy}
                onClick={requestDownload}
              >
                <Icon name="arrow-right" className="rotate-90" />
              </Button>
            )}
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label={`Remover ${attachment.fileName}`}
              aria-expanded={showReason}
              title="Remover comprovante"
              disabled={!hydrated || busy}
              onClick={() => setShowReason(!showReason)}
            >
              <Icon name="x" />
            </Button>
          </div>
          {error && (
            <p role="alert" ref={errorText} tabIndex={-1}>
              {error}
            </p>
          )}
          {showReason && (
            <div className="form-fields">
              {uncertain && <p>Confira novamente o resultado da remoção.</p>}
              <div className="field">
                <label htmlFor={fieldId}>Motivo da remoção</label>
                <input
                  ref={input}
                  id={fieldId}
                  value={reason}
                  maxLength={500}
                  readOnly={uncertain}
                  disabled={busy}
                  aria-invalid={reasonError}
                  aria-describedby={reasonError ? `${fieldId}-error` : undefined}
                  onChange={(event) => {
                    setReason(event.target.value);
                    setReasonError(false);
                  }}
                />
                {reasonError && (
                  <p id={`${fieldId}-error`} role="alert">
                    Informe um motivo de 3 a 500 caracteres.
                  </p>
                )}
              </div>
              <fieldset className="form-actions min-w-0" disabled={busy}>
                <FinancialConfirmation
                  triggerLabel="Confirmar remoção"
                  title="Remover comprovante"
                  beforeOpen={beforeRemove}
                  onConfirm={remove}
                >
                  <p className="wrap-anywhere font-semibold">{attachment.fileName}</p>
                  <p>O acesso ao arquivo será suspenso. A remoção fica registrada no histórico.</p>
                </FinancialConfirmation>
              </fieldset>
            </div>
          )}
        </>
      )}
    </li>
  );
}
