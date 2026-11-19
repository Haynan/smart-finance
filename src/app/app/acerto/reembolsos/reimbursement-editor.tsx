'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { CivilDateField, MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { formatCivil, parseCivil } from '@/domain/dates/civil';
import {
  previewCoupleReimbursement,
  previewCoupleReimbursementReversal,
  recordCoupleReimbursement,
  reverseCoupleReimbursement,
} from './actions';
import {
  proofLabels,
  reimbursementReason,
  type ReimbursementPreview,
  type ReimbursementReversal,
  type ReimbursementSource,
} from './reimbursement-contract';

type Impact = ReimbursementPreview | ReimbursementReversal;
type Review = {
  preview: Impact;
  key: string;
  reason: string;
  state: 'ready' | 'unconfirmed' | 'stale';
};
const unconfirmed = 'Resultado não confirmado. Tente novamente com esta prévia.';

export function ReimbursementImpact({
  preview,
  names,
}: {
  preview: Impact;
  names: [string, string];
}) {
  const reversing = 'reversalDate' in preview;
  const receiver = preview.members.indexOf(preview.toMemberId);
  const payer = preview.members.indexOf(preview.fromMemberId);
  const amounts: [string, string][] = [
    ['Valor da transferência', preview.amountCents],
    [reversing ? 'Valor revertido' : 'Valor que baixa o saldo', preview.appliedCents],
    [reversing ? 'Excedente antes da reversão' : 'Excedente pendente', preview.excessCents],
    [
      reversing ? 'Saldo antes da reversão' : 'Saldo antes do reembolso',
      preview.creditsBefore[receiver],
    ],
    [reversing ? 'Saldo após reversão' : 'Saldo após reembolso', preview.creditsAfter[receiver]],
    [`Variação de ${names[0]}`, preview.creditsDelta[payer]],
    [`Variação de ${names[1]}`, preview.creditsDelta[receiver]],
  ];
  return (
    <dl className="purchase-totals">
      <div>
        <dt>Data do movimento</dt>
        <dd>{formatCivil(preview.paidOn)}</dd>
      </div>
      <div>
        <dt>Data contábil</dt>
        <dd>{formatCivil(preview.postingDate)}</dd>
      </div>
      {reversing && (
        <div>
          <dt>Data contábil da reversão</dt>
          <dd>{formatCivil(preview.reversalDate)}</dd>
        </div>
      )}
      {amounts.map(([label, cents], index) => (
        <div key={index}>
          <dt className="wrap-anywhere">{label}</dt>
          <dd>
            <MoneyValue cents={cents} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ReimbursementEditor({
  source,
  names,
}: {
  source: ReimbursementSource;
  names: [string, string];
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const reversing = source.status === 'CONFIRMED';
  const blocked = source.status === 'REVERSED' || (!reversing && source.proofStatus !== 'PROVEN');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [issue, setIssue] = useState<{ field: 'reason' | 'date'; message: string } | null>(null);
  const [message, setMessage] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [keepExcess, setKeepExcess] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<Impact | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const keep = useRef<HTMLInputElement>(null);
  const recorded = useRef<HTMLParagraphElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const locked = review?.state === 'unconfirmed';

  useEffect(() => {
    if (issue) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => recorded.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  function reject(field: 'reason' | 'date', message: string) {
    setIssue({ field, message });
    return false;
  }

  function matchesBasis(preview: Impact) {
    return (
      preview.id === source.id &&
      preview.version === source.version &&
      preview.amountCents === source.amountCents &&
      preview.fromMemberId === source.fromMemberId &&
      preview.toMemberId === source.toMemberId &&
      ('reversalDate' in preview
        ? reversing &&
          preview.appliedCents === source.appliedCents &&
          preview.postingDate === source.postingDate &&
          preview.excessCents === source.pendingCents
        : !reversing && preview.transferVersion === source.transferVersion)
    );
  }

  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (conflict) {
      refreshButton.current?.focus();
      return false;
    }
    if (locked) return true;
    if (blocked) return false;
    setIssue(null);
    setMessage('');
    setReview(null);
    setKeepExcess(false);
    const justification = reimbursementReason.safeParse(reason);
    if (!justification.success)
      return reject('reason', 'Informe uma justificativa de 3 a 500 caracteres.');
    let adjustmentDate = '';
    if (reversing) {
      try {
        adjustmentDate = parseCivil(date);
      } catch {
        return reject('date', 'Informe uma data contábil válida.');
      }
      if (source.postingDate && adjustmentDate < source.postingDate)
        return reject('date', 'Use a data contábil original ou uma data posterior.');
    }

    sending.current = true;
    setBusy(true);
    try {
      const result = reversing
        ? await previewCoupleReimbursementReversal(source.id, adjustmentDate)
        : await previewCoupleReimbursement(source.id);
      if (!result.ok) {
        if (reversing && result.code === 'PERIOD_CLOSED') return reject('date', result.message);
        setMessage(result.message);
        setConflict(result.code === 'VERSION_CONFLICT');
        return false;
      }
      if (!matchesBasis(result.data)) {
        setMessage('A base do reembolso mudou. Atualize os dados e revise novamente.');
        setConflict(true);
        return false;
      }
      setReview({
        preview: result.data,
        reason: justification.data,
        key: crypto.randomUUID(),
        state: 'ready',
      });
      return true;
    } catch {
      setMessage('Não foi possível consultar a prévia. Seu rascunho foi preservado.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    const fail = (message: string) => ({ ok: false as const, message });
    if (
      hidden ||
      !review ||
      sending.current ||
      review.state === 'stale' ||
      (!locked && !matchesBasis(review.preview))
    )
      return fail('Feche a confirmação e consulte uma nova prévia.');
    const { preview, key, reason } = review;
    const reversingPreview = 'reversalDate' in preview;
    if (!reversingPreview && preview.excessCents !== '0' && !keepExcess) {
      keep.current?.focus();
      return fail('Confirme que o excedente deverá permanecer pendente.');
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = reversingPreview
        ? await reverseCoupleReimbursement({ preview, key, reason })
        : await recordCoupleReimbursement({
            preview,
            key,
            reason,
            excess: preview.excessCents === '0' ? null : 'KEEP_PENDING',
          });
      if (result.ok) setReceipt(preview);
      else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setReview({ ...review, state: 'unconfirmed' });
        return fail(unconfirmed);
      } else {
        setReview({ ...review, state: 'stale' });
        setConflict(result.code === 'VERSION_CONFLICT');
      }
      return result;
    } catch {
      setReview({ ...review, state: 'unconfirmed' });
      return fail(unconfirmed);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const requiresExcess =
    review && !('reversalDate' in review.preview) && review.preview.excessCents !== '0';
  return (
    <ContentPanel title={reversing ? 'Reverter reembolso' : 'Registrar reembolso'}>
      <div className="stack">
        {receipt ? (
          <>
            <p ref={recorded} role="status" tabIndex={-1}>
              {'reversalDate' in receipt ? 'Reversão registrada.' : 'Reembolso registrado.'}
            </p>
            <ReimbursementImpact preview={receipt} names={names} />
          </>
        ) : (
          <>
            {source.proofStatus !== 'PROVEN' && <p>{proofLabels[source.proofStatus]}.</p>}
            {source.status === 'REVERSED' ? (
              <p>O reembolso está revertido. Consulte os movimentos originais no vínculo.</p>
            ) : hidden ? (
              <p>Mostre os valores para revisar o reembolso.</p>
            ) : blocked && !locked ? null : (
              <form
                ref={form}
                className="form-fields max-w-2xl"
                noValidate
                onSubmit={(event) => event.preventDefault()}
              >
                <fieldset className="form-fields min-w-0" disabled={!hydrated || busy || locked}>
                  {reversing && (
                    <CivilDateField
                      id="reimbursement-reversal-date"
                      label="Data contábil da reversão"
                      value={date}
                      error={issue?.field === 'date' ? issue.message : undefined}
                      onChange={(event) => {
                        setDate(event.target.value);
                        setIssue(null);
                      }}
                    />
                  )}
                  <div className="field">
                    <label htmlFor="reimbursement-reason">Justificativa</label>
                    <textarea
                      id="reimbursement-reason"
                      value={reason}
                      maxLength={500}
                      aria-invalid={issue?.field === 'reason'}
                      aria-describedby={
                        issue?.field === 'reason' ? 'reimbursement-reason-error' : undefined
                      }
                      onChange={(event) => {
                        setReason(event.target.value);
                        setIssue(null);
                      }}
                    />
                    {issue?.field === 'reason' && (
                      <p id="reimbursement-reason-error" role="alert">
                        {issue.message}
                      </p>
                    )}
                  </div>
                </fieldset>
                {message && <p role="alert">{message}</p>}
                <fieldset disabled={!hydrated || busy}>
                  <FinancialConfirmation
                    triggerLabel={reversing ? 'Revisar reversão' : 'Revisar reembolso'}
                    title={reversing ? 'Confirmar reversão do reembolso' : 'Confirmar reembolso'}
                    beforeOpen={beforeOpen}
                    onConfirm={confirm}
                  >
                    {review && !hidden && (
                      <ReimbursementImpact preview={review.preview} names={names} />
                    )}
                    {reversing ? (
                      <p>
                        O ajuste retira a baixa do acerto. Os movimentos de caixa continuam no
                        vínculo.
                      </p>
                    ) : (
                      requiresExcess &&
                      !hidden && (
                        <label className="flex min-h-11 items-center gap-2 wrap-anywhere">
                          <input
                            ref={keep}
                            type="checkbox"
                            checked={keepExcess}
                            disabled={busy || locked}
                            onChange={(event) => setKeepExcess(event.target.checked)}
                          />
                          Manter excedente pendente
                        </label>
                      )
                    )}
                  </FinancialConfirmation>
                </fieldset>
                {conflict && (
                  <Button
                    ref={refreshButton}
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setConflict(false);
                      setMessage('');
                      setReview(null);
                      router.refresh();
                    }}
                  >
                    Atualizar dados do reembolso
                  </Button>
                )}
              </form>
            )}
          </>
        )}
      </div>
    </ContentPanel>
  );
}
