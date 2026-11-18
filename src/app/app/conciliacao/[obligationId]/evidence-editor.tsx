'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { useHydrated } from '@/components/use-hydrated';
import { formatCivil } from '@/domain/dates/civil';
import type {
  Candidates,
  EvidenceKind,
  EvidencePayload,
  EvidencePreview,
} from '@/domain/payment-match';
import { approvePaymentMatchEvidence, previewPaymentMatchEvidence } from '../actions';

export const evidenceLabels: Record<EvidenceKind, string> = {
  REFERENCE: 'Referência confirmada',
  BENEFICIARY: 'Beneficiário confirmado',
  ALIAS: 'Alias de descrição',
};
type Command = { payload: EvidencePayload; preview: EvidencePreview; key: string; reason: string };
type Review = { command: Command; state: 'ready' | 'unconfirmed' | 'stale' };
const unknownMessage = 'Resultado não confirmado. Tente novamente com esta prévia.';

export function EvidenceEditor({
  obligation,
  candidate,
  available,
}: {
  obligation: Candidates['obligation'];
  candidate: Candidates['rows'][number];
  available: boolean;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [kind, setKind] = useState<EvidenceKind | ''>('');
  const [reason, setReason] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [message, setMessage] = useState('');
  const [invalid, setInvalid] = useState<'kind' | 'reason' | null>(null);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const editor = useRef<HTMLFormElement>(null);
  const locked = review?.state === 'unconfirmed';
  useEffect(() => {
    if (invalid) editor.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [invalid]);

  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (locked) return true;
    if (!available) return false;
    setMessage('');
    setReview(null);
    setInvalid(null);
    const reasonText = reason.trim();
    if (!kind || !candidate.evidenceKinds.includes(kind)) {
      setInvalid('kind');
      return false;
    }
    if (reasonText.length < 3 || reasonText.length > 500) {
      setInvalid('reason');
      return false;
    }
    const payload = {
      obligationId: obligation.id,
      obligationVersion: obligation.version,
      transactionId: candidate.id,
      transactionVersion: candidate.version,
      kind,
    };
    sending.current = true;
    setPending(true);
    try {
      const result = await previewPaymentMatchEvidence(payload);
      if (!result.ok) {
        setMessage(result.message);
        if (result.code === 'VERSION_CONFLICT') router.refresh();
        return false;
      }
      if (result.data.commitmentId !== obligation.commitmentId) {
        setMessage('Não foi possível conferir a evidência. Atualize a página.');
        return false;
      }
      setReview({
        command: { payload, preview: result.data, key: crypto.randomUUID(), reason: reasonText },
        state: 'ready',
      });
      return true;
    } catch {
      setMessage('Não foi possível consultar a prévia. Seu rascunho foi preservado.');
      return false;
    } finally {
      setPending(false);
      sending.current = false;
    }
  }

  async function confirm() {
    if (
      hidden ||
      sending.current ||
      !review ||
      review.state === 'stale' ||
      (!locked &&
        (!available ||
          obligation.version !== review.command.payload.obligationVersion ||
          candidate.version !== review.command.payload.transactionVersion))
    ) {
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    }
    sending.current = true;
    setPending(true);
    try {
      const result = await approvePaymentMatchEvidence(review.command);
      if (result.ok) {
        setReview(null);
        setKind('');
        setReason('');
        router.refresh();
      } else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setReview({ ...review, state: 'unconfirmed' });
        return { ok: false as const, message: unknownMessage };
      } else {
        setReview({ ...review, state: 'stale' });
        if (result.code === 'VERSION_CONFLICT') router.refresh();
      }
      return result;
    } catch {
      setReview({ ...review, state: 'unconfirmed' });
      return { ok: false as const, message: unknownMessage };
    } finally {
      setPending(false);
      sending.current = false;
    }
  }

  if (hidden)
    return (
      <p role="status">
        Mostre os valores para aprovar uma evidência. Seu rascunho foi preservado.
      </p>
    );
  return (
    <form
      ref={editor}
      className="form-fields"
      method="post"
      noValidate
      onSubmit={(event) => event.preventDefault()}
    >
      <fieldset className="form-fields" disabled={!hydrated || pending || locked || !available}>
        <div className="field">
          <label htmlFor="evidence-kind">Tipo de evidência</label>
          <select
            id="evidence-kind"
            value={kind}
            onChange={(event) => setKind(event.target.value as EvidenceKind | '')}
            aria-invalid={invalid === 'kind'}
            aria-describedby={invalid === 'kind' ? 'evidence-kind-error' : undefined}
          >
            <option value="">Escolha a evidência</option>
            {candidate.evidenceKinds.map((value) => (
              <option key={value} value={value}>
                {evidenceLabels[value]}
              </option>
            ))}
          </select>
          {invalid === 'kind' && (
            <p role="alert" id="evidence-kind-error">
              Escolha o tipo de evidência.
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="evidence-reason">Justificativa</label>
          <input
            id="evidence-reason"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            aria-invalid={invalid === 'reason'}
            aria-describedby={invalid === 'reason' ? 'evidence-reason-error' : undefined}
          />
          {invalid === 'reason' && (
            <p role="alert" id="evidence-reason-error">
              Informe uma justificativa de 3 a 500 caracteres.
            </p>
          )}
        </div>
      </fieldset>
      {message && <p role="alert">{message}</p>}
      {!available && !locked && (
        <p role="status">Selecione novamente o movimento atualizado para aprovar a evidência.</p>
      )}
      {pending && <p role="status">Conferindo evidência…</p>}
      <fieldset
        className="form-actions min-w-0"
        disabled={!hydrated || pending || (!available && !locked)}
      >
        <FinancialConfirmation
          triggerLabel="Prévia da evidência"
          title="Confirmar evidência da correspondência"
          beforeOpen={beforeOpen}
          onConfirm={confirm}
        >
          {review && (
            <div className="stack break-words">
              <dl className="summary-grid">
                <div>
                  <dt>Obrigação</dt>
                  <dd>{obligation.description}</dd>
                </div>
                <div>
                  <dt>Movimento</dt>
                  <dd>
                    {candidate.description} · {formatCivil(candidate.date)}
                  </dd>
                </div>
                <div>
                  <dt>Evidência</dt>
                  <dd>{evidenceLabels[review.command.payload.kind]}</dd>
                </div>
                <div>
                  <dt>Prova conferida</dt>
                  <dd>{review.command.preview.proofLabel}</dd>
                </div>
                <div>
                  <dt>Justificativa</dt>
                  <dd>{review.command.reason}</dd>
                </div>
              </dl>
              <p>
                {review.command.preview.evidenceVersion > 0
                  ? 'Esta aprovação substitui a evidência anterior deste tipo.'
                  : 'Esta aprovação cadastra uma evidência.'}{' '}
                Ela orienta as sugestões de todo o compromisso, inclusive em outras competências. A
                quitação exige confirmação própria.
              </p>
            </div>
          )}
        </FinancialConfirmation>
      </fieldset>
    </form>
  );
}
