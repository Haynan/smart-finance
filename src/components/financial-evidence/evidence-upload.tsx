import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { useHydrated } from '@/components/use-hydrated';
import { validateEvidenceFileMetadata } from '@/domain/evidence-files';
import { createAuthBrowser } from '@/lib/auth/browser';
import type { FinancialEvidenceTarget } from './financial-evidence-panel';
import { attachmentsEndpoint, evidenceRequest, idResult, preparedFile } from './evidence-request';

type Draft = {
  file: File;
  reservationKey: string;
  confirmKey: string;
  reservation?: { id: string; version: number };
  uploaded?: boolean;
};
const retry = 'Não foi possível confirmar o envio. Retome com o arquivo selecionado.';

export function EvidenceUpload({
  target,
  hidden,
  onAttached,
}: {
  target: FinancialEvidenceTarget;
  hidden: boolean;
  onAttached: () => void;
}) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const errorHeading = useRef<HTMLParagraphElement>(null);
  const sending = useRef(false);
  const hydrated = useHydrated();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [invalidFile, setInvalidFile] = useState(false);

  useEffect(() => {
    if (error && !hidden) errorHeading.current?.focus();
  }, [error, hidden]);

  function select(file: File | undefined) {
    setDraft(null);
    setError('');
    setInvalidFile(false);
    if (!file) return;
    const result = validateEvidenceFileMetadata(file);
    if (result.ok) {
      setDraft({ file, reservationKey: crypto.randomUUID(), confirmKey: crypto.randomUUID() });
      return;
    }
    setInvalidFile(true);
    setError(
      result.reason === 'invalid_size'
        ? 'Selecione um arquivo de até 5 MiB.'
        : result.reason === 'invalid_name'
          ? 'Use um nome de arquivo válido para o comprovante.'
          : 'Selecione um PDF, JPEG ou PNG.',
    );
    if (input.current) input.current.value = '';
  }

  async function send() {
    if (!hydrated || hidden || sending.current || !draft) return;
    const { file, reservationKey, confirmKey } = draft;
    const metadata = validateEvidenceFileMetadata(file);
    if (!metadata.ok) return;
    sending.current = true;
    setPending(true);
    setError('');
    try {
      let { reservation, uploaded } = draft;
      if (!reservation || !uploaded) {
        const prepared = await evidenceRequest(
          attachmentsEndpoint + '/prepare',
          'POST',
          preparedFile,
          {
            target,
            name: metadata.fileName,
            type: metadata.mimeType,
            size: metadata.sizeBytes,
            key: reservationKey,
          },
        );
        if (!prepared.ok) {
          setError(prepared.code === 'PROVIDER_UNAVAILABLE' ? retry : prepared.message);
          return;
        }
        const { id, version, path, uploadToken, mimeType } = prepared.data;
        if (
          mimeType !== metadata.mimeType ||
          (reservation && (reservation.id !== id || reservation.version !== version))
        ) {
          setError(retry);
          return;
        }
        reservation = { id, version };
        setDraft({ ...draft, reservation });
        if (uploadToken) {
          try {
            const sent = await createAuthBrowser()
              .storage.from('financial-evidence')
              .uploadToSignedUrl(path, uploadToken, file, {
                contentType: mimeType,
                cacheControl: '0',
              });
            uploaded = !sent.error;
          } catch {
            uploaded = false;
          }
        } else uploaded = true;
        setDraft({ ...draft, reservation, uploaded });
      }

      const confirmed = await evidenceRequest(
        attachmentsEndpoint + '/' + reservation.id + '/confirm',
        'POST',
        idResult,
        { version: reservation.version, key: confirmKey },
      );
      if (!confirmed.ok) {
        if (confirmed.code === 'VERSION_CONFLICT')
          setDraft({ ...draft, reservation, uploaded: false });
        setError(
          confirmed.code === 'PROVIDER_UNAVAILABLE' || !uploaded ? retry : confirmed.message,
        );
        return;
      }
      if (confirmed.data.id !== reservation.id || confirmed.version !== reservation.version + 1) {
        setError(retry);
        return;
      }
      setDraft(null);
      if (input.current) input.current.value = '';
      onAttached();
    } catch {
      setError(retry);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  if (hidden) return null;
  return (
    <form
      className="form-fields max-w-xl"
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <fieldset className="form-fields min-w-0" disabled={!hydrated || pending}>
        <div className="field">
          <label htmlFor={inputId}>Arquivo do comprovante</label>
          <input
            ref={input}
            id={inputId}
            type="file"
            accept="application/pdf,image/jpeg,image/png"
            className="min-w-0 max-w-full text-sm"
            aria-invalid={invalidFile}
            aria-describedby={`${inputId}-help${error ? ` ${inputId}-error` : ''}`}
            onChange={(event) => select(event.target.files?.[0])}
          />
          <p id={`${inputId}-help`} className="field-help">
            PDF, JPEG ou PNG de até 5 MiB.
          </p>
          {draft && <p className="wrap-anywhere text-sm">{draft.file.name}</p>}
        </div>
        {error && (
          <p id={`${inputId}-error`} ref={errorHeading} tabIndex={-1} role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={!draft} className="justify-self-start">
          <Icon name="upload" />
          {error && draft ? 'Retomar envio' : 'Anexar comprovante'}
        </Button>
      </fieldset>
      {pending && <p role="status">Enviando comprovante…</p>}
    </form>
  );
}
