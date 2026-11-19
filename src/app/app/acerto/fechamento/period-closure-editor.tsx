'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { closePeriod, reopenPeriod } from './actions';
import { ClosureHistory, PeriodClosureSnapshot } from './closure-records';
import {
  closureCheckLabels,
  closureReason,
  type ClosePeriodInput,
  type ClosureAcceptance,
  type ClosureCheckKind,
  type PeriodClosure,
  type ReopenPeriodInput,
} from './closure-contract';

const statusLabels = {
  OPEN: 'Competência aberta',
  CLOSED: 'Competência fechada',
  REOPENED: 'Competência reaberta',
} as const;
const checkLinks: Record<ClosureCheckKind, string> = {
  UNCLASSIFIED: '/app/lancamentos',
  FUNDING: '/app/compromissos',
  DIFFERENCES: '/app/conciliacao',
  REPORTED: '/app/compromissos/calendario',
  INCOME: '/app/configuracoes/rendas',
  OPEN_OBLIGATIONS: '/app/compromissos',
  PROVISIONAL: '/app/acerto',
  REIMBURSEMENTS: '/app/acerto/reembolsos',
  REIMBURSEMENT_EXCESS: '/app/acerto/reembolsos',
  BANK_EXCESS: '/app/conciliacao',
  CARD_EXCESS: '/app/contas/faturas',
  INTEGRITY: '/app/acerto',
};
type Review = {
  input: ClosePeriodInput | ReopenPeriodInput;
  state: 'ready' | 'unconfirmed' | 'stale';
};
const unconfirmed = 'Resultado não confirmado. Tente novamente com a mesma revisão.';

export function PeriodClosureEditor({
  closure,
  names,
  shell,
}: {
  closure: PeriodClosure;
  names: [string, string];
  shell: string;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const hidden = useContext(HiddenValues);
  const [reason, setReason] = useState('');
  const [selection, setSelection] = useState<{ stamp: string | null; items: ClosureAcceptance[] }>({
    stamp: closure.stamp,
    items: [],
  });
  const [missing, setMissing] = useState<ClosureAcceptance | null>(null);
  const [reasonError, setReasonError] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{ version: number; reopening: boolean } | null>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const checkFields = useRef<Partial<Record<ClosureAcceptance, HTMLInputElement | null>>>({});
  const refreshButton = useRef<HTMLButtonElement>(null);
  const recorded = useRef<HTMLParagraphElement>(null);
  const sending = useRef(false);
  const reopening = closure.status === 'CLOSED';
  const activeChecks = closure.checks.filter(({ count }) => count > 0);
  const required = activeChecks.flatMap(({ kind, required }) =>
    kind !== 'INTEGRITY' && required ? [kind] : [],
  );
  const integrity = activeChecks.some(({ kind }) => kind === 'INTEGRITY');
  const chosen = selection.stamp === closure.stamp ? selection.items : [];
  const locked = review?.state === 'unconfirmed';
  const reviewingReopen = locked ? !('stamp' in review.input) : reopening;
  const awaitingSnapshot = receipt !== null && closure.version < receipt.version;
  const canReview = !hidden && !awaitingSnapshot && (locked || reopening || !integrity);

  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => recorded.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  function toggle(kind: ClosureAcceptance, checked: boolean) {
    setSelection({
      stamp: closure.stamp,
      items: checked ? [...chosen, kind] : chosen.filter((selected) => selected !== kind),
    });
    if (missing === kind) setMissing(null);
  }

  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (conflict) {
      refreshButton.current?.focus();
      return false;
    }
    if (locked) return true;
    if (!canReview) return false;
    const first = reopening ? undefined : required.find((item) => !chosen.includes(item));
    if (first) {
      setMissing(first);
      checkFields.current[first]?.focus();
      return false;
    }
    const explanation = closureReason.safeParse(reason);
    if (!explanation.success) {
      setReasonError(true);
      reasonField.current?.focus();
      return false;
    }
    setMissing(null);
    setReasonError(false);
    const input = {
      period: closure.period,
      version: closure.version,
      key: crypto.randomUUID(),
      reason: explanation.data,
    };
    if (reopening) setReview({ state: 'ready', input });
    else if (closure.stamp)
      setReview({
        state: 'ready',
        input: { ...input, stamp: closure.stamp, acceptances: required },
      });
    else return false;
    return true;
  }

  async function confirm() {
    const fail = (message: string) => ({ ok: false as const, message });
    if (hidden || !review || sending.current || review.state === 'stale')
      return fail('Feche a confirmação e revise novamente.');
    const { input } = review;
    const closing = 'stamp' in input;
    if (
      !locked &&
      (input.period !== closure.period ||
        input.version !== closure.version ||
        (closing ? reopening || integrity || input.stamp !== closure.stamp : !reopening))
    ) {
      setConflict(true);
      return fail('A competência mudou. Atualize o checklist.');
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = closing ? await closePeriod(input) : await reopenPeriod(input);
      if (result.ok) {
        setReceipt({ version: result.version, reopening: !closing });
        setReason('');
        setSelection({ stamp: null, items: [] });
        setReview(null);
        router.refresh();
      } else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setReview({ ...review, state: 'unconfirmed' });
        return fail(unconfirmed);
      } else {
        setReview({ ...review, state: 'stale' });
        setConflict(result.code === 'VERSION_CONFLICT' || result.code === 'PERIOD_CLOSED');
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

  function refreshChecklist() {
    setConflict(false);
    setReview(null);
    setMissing(null);
    setSelection({ stamp: null, items: [] });
    router.refresh();
    reasonField.current?.focus();
  }

  return (
    <>
      <div className="stack">
        <p className="status">{statusLabels[closure.status]}</p>
        {receipt && (
          <p ref={recorded} tabIndex={-1} role="status">
            {receipt.reopening ? 'Competência reaberta.' : 'Competência fechada.'}
          </p>
        )}
        {reopening && (
          <p>
            Para estorno tardio, abra o detalhe da origem e use uma data de compensação em
            competência aberta.
          </p>
        )}
      </div>
      <ContentPanel title="Checklist de fechamento">
        <div className="stack">
          {!reopening && integrity && (
            <p role="alert">A integridade monetária precisa ser corrigida antes de fechar.</p>
          )}
          {activeChecks.length === 0 ? (
            <p>
              {closure.checks.length
                ? 'Nenhuma pendência identificada.'
                : 'Checklist indisponível para este fechamento.'}
            </p>
          ) : (
            <ul className="purchase-list">
              {activeChecks.map(({ kind, count, cents, required }) => {
                const label = closureCheckLabels[kind];
                return (
                  <li key={kind} className="stack">
                    {canReview && !reopening && required && kind !== 'INTEGRITY' ? (
                      <label className="flex min-h-11 items-center gap-2 wrap-anywhere">
                        <input
                          ref={(element) => {
                            checkFields.current[kind] = element;
                          }}
                          type="checkbox"
                          checked={chosen.includes(kind)}
                          disabled={!hydrated || busy || locked}
                          aria-invalid={missing === kind}
                          aria-describedby={
                            missing === kind ? 'closure-acceptance-error' : undefined
                          }
                          onChange={(event) => toggle(kind, event.target.checked)}
                        />
                        Aceitar pendência: {label}
                      </label>
                    ) : (
                      <p className="font-semibold">{label}</p>
                    )}
                    <p>
                      {count} {count === 1 ? 'pendência' : 'pendências'}
                      {cents !== null && (
                        <>
                          {' '}
                          · <MoneyValue cents={cents} />
                        </>
                      )}
                    </p>
                    {kind !== 'INTEGRITY' && closure.accepted.includes(kind) && (
                      <p>Aceita neste fechamento.</p>
                    )}
                    <PrivateLink
                      className="action-link"
                      href={`${checkLinks[kind]}?${shell}${kind === 'PROVISIONAL' ? '&bases=provisorias#bases-do-acerto' : ''}`}
                    >
                      Consultar {label.charAt(0).toLowerCase() + label.slice(1)}
                    </PrivateLink>
                  </li>
                );
              })}
            </ul>
          )}
          {missing && (
            <p id="closure-acceptance-error" role="alert">
              Revise e aceite cada pendência antes de fechar.
            </p>
          )}
        </div>
      </ContentPanel>

      {hidden && <p>Mostre os valores para revisar a competência.</p>}
      {canReview && (
        <ContentPanel title={reviewingReopen ? 'Reabrir competência' : 'Fechar competência'}>
          <form
            className="form-fields max-w-2xl"
            method="post"
            noValidate
            onSubmit={(event) => event.preventDefault()}
          >
            <div className="field">
              <label htmlFor="period-closure-reason">Justificativa</label>
              <textarea
                ref={reasonField}
                id="period-closure-reason"
                value={reason}
                maxLength={500}
                disabled={!hydrated || busy || locked}
                aria-invalid={reasonError}
                aria-describedby={reasonError ? 'period-closure-reason-error' : undefined}
                onChange={(event) => {
                  setReason(event.target.value);
                  setReasonError(false);
                }}
              />
              {reasonError && (
                <p id="period-closure-reason-error" role="alert">
                  Informe uma justificativa de 3 a 500 caracteres.
                </p>
              )}
            </div>
            <fieldset disabled={!hydrated || busy}>
              <FinancialConfirmation
                triggerLabel={reviewingReopen ? 'Revisar reabertura' : 'Revisar fechamento'}
                title={
                  reviewingReopen
                    ? 'Confirmar reabertura da competência'
                    : 'Confirmar fechamento da competência'
                }
                beforeOpen={beforeOpen}
                onConfirm={confirm}
              >
                {reviewingReopen ? (
                  <p>
                    A competência volta a aceitar alterações. O snapshot anterior e seu histórico
                    ficam disponíveis.
                  </p>
                ) : (
                  <>
                    <p>
                      Os valores e as exceções desta competência serão registrados no snapshot. As
                      contas em aberto continuam no calendário.
                    </p>
                    {review &&
                      'acceptances' in review.input &&
                      review.input.acceptances.length > 0 && (
                        <ul className="list-disc pl-5">
                          {review.input.acceptances.map((kind) => (
                            <li key={kind}>{closureCheckLabels[kind]}</li>
                          ))}
                        </ul>
                      )}
                  </>
                )}
              </FinancialConfirmation>
            </fieldset>
            {conflict && (
              <Button
                ref={refreshButton}
                type="button"
                variant="outline"
                onClick={refreshChecklist}
              >
                Atualizar checklist
              </Button>
            )}
          </form>
        </ContentPanel>
      )}
      {closure.snapshot ? (
        <PeriodClosureSnapshot snapshot={closure.snapshot} names={names} reopened={!reopening} />
      ) : (
        closure.status !== 'OPEN' && (
          <ContentPanel title="Snapshot do fechamento">
            <p>Detalhe dos totais indisponível para este fechamento.</p>
          </ContentPanel>
        )
      )}
      <ClosureHistory
        history={closure.history}
        shell={shell}
        legacy={closure.version > 0 && closure.history.length === 0}
      />
    </>
  );
}
