'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { FormPanel } from '@/components/form-panel';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { TIME_ZONE } from '@/domain/dates/calendar';
import {
  operationalPlanReason,
  type OperationalPlan,
  type OperationalPlanInput,
} from '@/domain/operations';
import { confirmOperationalPlan } from './actions';

const platforms = {
  VERCEL: ['Vercel', 'Hobby pessoal'],
  SUPABASE: ['Supabase', 'Free'],
  PLUGGY: ['Pluggy', 'Acesso gratuito elegível'],
  GITHUB: ['GitHub', 'Actions dentro da franquia gratuita'],
} as const;
const localTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: TIME_ZONE,
});
type Review = { input: OperationalPlanInput; state: 'ready' | 'unconfirmed' | 'stale' };
const unconfirmed = 'Resultado não confirmado. Tente novamente com a mesma conferência.';

export function PlanReview({ plan }: { plan: OperationalPlan }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const [issue, setIssue] = useState<'choice' | 'reason' | null>(null);
  const [receipt, setReceipt] = useState<OperationalPlan | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const choiceRef = useRef<HTMLSelectElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const refreshRef = useRef<HTMLButtonElement>(null);
  const receiptRef = useRef<HTMLParagraphElement>(null);
  const sending = useRef(false);
  const shown = receipt && receipt.version >= plan.version ? receipt : plan;
  const [name, intended] = platforms[plan.platform];
  const locked = review?.state === 'unconfirmed';
  const fieldPrefix = `operation-plan-${plan.platform.toLowerCase()}`;

  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => receiptRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  async function beforeOpen() {
    if (!hydrated || sending.current) return false;
    if (conflict) {
      refreshRef.current?.focus();
      return false;
    }
    if (locked) return true;
    if (choice !== 'confirmed' && choice !== 'unconfirmed') {
      setIssue('choice');
      choiceRef.current?.focus();
      return false;
    }
    const justification = operationalPlanReason.safeParse(reason);
    if (!justification.success) {
      setIssue('reason');
      reasonRef.current?.focus();
      return false;
    }
    setReview({
      state: 'ready',
      input: {
        platform: plan.platform,
        confirmed: choice === 'confirmed',
        version: plan.version,
        reason: justification.data,
        key: crypto.randomUUID(),
      },
    });
    return true;
  }

  async function confirm() {
    const fail = (message: string) => ({ ok: false as const, message });
    if (!review || sending.current || review.state === 'stale')
      return fail('Feche o diálogo e revise a conferência.');
    if (!locked && review.input.version !== plan.version) {
      setConflict(true);
      return fail('A conferência mudou. Atualize os dados.');
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = await confirmOperationalPlan(review.input);
      if (result.ok) {
        setReceipt({ ...result.data, version: result.version });
        setReview(null);
        setChoice('');
        setReason('');
        router.refresh();
      } else if (result.code === 'PROVIDER_UNAVAILABLE') {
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

  return (
    <article className="surface stack min-w-0">
      <h3>{name}</h3>
      <p>
        {intended} ·{' '}
        {shown.confirmed
          ? 'Plano gratuito conferido'
          : shown.version > 0
            ? 'Plano gratuito não confirmado'
            : 'Ainda não conferido'}
      </p>
      {shown.confirmedAt && (
        <p>
          Conferido em{' '}
          <time dateTime={shown.confirmedAt}>{localTime.format(new Date(shown.confirmedAt))}</time>
        </p>
      )}
      <FormPanel title={`Conferir plano de ${name}`}>
        {receipt ? (
          <div className="stack">
            <p ref={receiptRef} tabIndex={-1} role="status">
              Conferência manual registrada.
            </p>
            {plan.version >= receipt.version && (
              <Button type="button" variant="outline" onClick={() => setReceipt(null)}>
                Editar conferência
              </Button>
            )}
          </div>
        ) : (
          <form
            className="form-fields"
            method="post"
            noValidate
            onSubmit={(event) => event.preventDefault()}
          >
            <fieldset className="form-fields min-w-0" disabled={!hydrated || busy || locked}>
              <div className="field">
                <label htmlFor={`${fieldPrefix}-choice`}>Situação do plano de {name}</label>
                <select
                  ref={choiceRef}
                  id={`${fieldPrefix}-choice`}
                  value={choice}
                  aria-invalid={issue === 'choice'}
                  aria-describedby={issue === 'choice' ? `${fieldPrefix}-choice-error` : undefined}
                  onChange={(event) => {
                    setChoice(event.target.value);
                    setIssue(null);
                  }}
                >
                  <option value="">Selecione a situação</option>
                  <option value="confirmed">Plano gratuito conferido</option>
                  <option value="unconfirmed">Plano gratuito não confirmado</option>
                </select>
                {issue === 'choice' && (
                  <p id={`${fieldPrefix}-choice-error`} role="alert">
                    Escolha o resultado da conferência manual.
                  </p>
                )}
              </div>
              <div className="field">
                <label htmlFor={`${fieldPrefix}-reason`}>
                  Justificativa da conferência de {name}
                </label>
                <textarea
                  ref={reasonRef}
                  id={`${fieldPrefix}-reason`}
                  value={reason}
                  maxLength={500}
                  aria-invalid={issue === 'reason'}
                  aria-describedby={issue === 'reason' ? `${fieldPrefix}-reason-error` : undefined}
                  onChange={(event) => {
                    setReason(event.target.value);
                    setIssue(null);
                  }}
                />
                {issue === 'reason' && (
                  <p id={`${fieldPrefix}-reason-error`} role="alert">
                    Informe uma justificativa de 3 a 500 caracteres.
                  </p>
                )}
              </div>
            </fieldset>
            <fieldset disabled={!hydrated || busy}>
              <FinancialConfirmation
                triggerLabel={`Revisar conferência de ${name}`}
                title={`Registrar conferência de ${name}`}
                beforeOpen={beforeOpen}
                onConfirm={confirm}
              >
                {review && (
                  <p>
                    {review.input.confirmed
                      ? 'Plano gratuito conferido.'
                      : 'Plano gratuito não confirmado.'}
                  </p>
                )}
              </FinancialConfirmation>
            </fieldset>
            {conflict && (
              <Button
                ref={refreshRef}
                variant="outline"
                type="button"
                onClick={() => {
                  setConflict(false);
                  setReview(null);
                  router.refresh();
                  reasonRef.current?.focus();
                }}
              >
                Atualizar conferência
              </Button>
            )}
          </form>
        )}
      </FormPanel>
    </article>
  );
}
