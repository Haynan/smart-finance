'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CivilDateField, MoneyField, PeriodField } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { useHydrated } from '@/components/use-hydrated';
import { formatPeriod, parseCivil, parsePeriod } from '@/domain/dates/civil';
import { moneyInput } from '@/domain/purchase-fields';
import {
  recurrenceRevisionInput,
  type RecurrenceInput,
  type RecurrenceRevisionInput,
  type RecurrenceRevisionPreview,
} from '@/domain/recurrences';
import { previewRecurrenceRevision, saveRecurrenceRevision } from '../actions';
import { RevisionPreview } from './revision-preview';

type Kind = RecurrenceRevisionInput['kind'];
type Field = 'period' | 'cents' | 'customAmounts' | 'dueDate' | 'reason';
type Draft = {
  kind: Kind;
  period: string;
  cents: string;
  shareA: string;
  shareB: string;
  dueDate: string;
  reason: string;
};
type Review = {
  command: {
    payload: RecurrenceRevisionInput;
    preview: RecurrenceRevisionPreview;
    key: string;
    reason: string;
  };
  state: 'ready' | 'blocked' | 'unconfirmed' | 'stale';
};
const errorsByField: Record<Field, string> = {
  period: 'Informe a competência no formato MM/aaaa.',
  cents: 'Informe o novo valor regular em reais, maior que zero.',
  customAmounts: 'Informe os dois valores de rateio. Eles devem somar o novo valor regular.',
  dueDate: 'Informe o novo vencimento no formato dd/MM/aaaa.',
  reason: 'Informe uma justificativa de 3 a 500 caracteres.',
};
const unconfirmed = 'Resultado não confirmado. Tente novamente com esta prévia.';
function parseOrEmpty(value: string, parse: (value: string) => string) {
  try {
    return parse(value);
  } catch {
    return '';
  }
}
function parseMoney(value: string) {
  const parsed = moneyInput.safeParse(value);
  return parsed.success ? parsed.data : '';
}

export function RevisionForm({
  id,
  period,
  recurrenceKind,
  policyMode,
  names,
}: {
  id: string;
  period: string;
  recurrenceKind: RecurrenceInput['kind'];
  policyMode: RecurrenceInput['responsibility']['mode'];
  names: [string, string];
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const hidden = useContext(HiddenValues);
  const [draft, setDraft] = useState<Draft>(() => ({
    kind: recurrenceKind === 'VARIABLE' ? 'DUE_DATE' : 'AMOUNT',
    period: formatPeriod(period),
    cents: '',
    shareA: '',
    shareB: '',
    dueDate: '',
    reason: '',
  }));
  const [review, setReview] = useState<Review | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const sending = useRef(false);
  useEffect(() => {
    if (Object.keys(errors).length)
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  function change<K extends keyof Draft>(field: K, value: Draft[K]) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setReview(null);
    setMessage('');
  }
  const input = (field: Exclude<keyof Draft, 'kind'>) => ({
    value: draft[field],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(field, event.target.value),
  });
  const custom = policyMode === 'CUSTOM_AMOUNT';

  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (review?.state === 'unconfirmed') return true;
    setMessage('');
    setReview(null);
    const period = `${parseOrEmpty(draft.period, parsePeriod)}-01`;
    const base = { id, period };
    const parsed = recurrenceRevisionInput.safeParse(
      draft.kind === 'AMOUNT'
        ? {
            ...base,
            kind: draft.kind,
            cents: parseMoney(draft.cents),
            customAmounts: custom ? [parseMoney(draft.shareA), parseMoney(draft.shareB)] : null,
          }
        : draft.kind === 'DUE_DATE'
          ? { ...base, kind: draft.kind, dueDate: parseOrEmpty(draft.dueDate, parseCivil) }
          : { ...base, kind: draft.kind },
    );
    const reason = draft.reason.trim();
    const issues: typeof errors = {};
    if (reason.length < 3 || reason.length > 500) issues.reason = errorsByField.reason;
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as Field;
        if (errorsByField[field]) issues[field] = errorsByField[field];
      }
      if (!Object.keys(issues).length) setMessage('Revise os dados da alteração.');
    }
    setErrors(issues);
    if (!parsed.success || Object.keys(issues).length) return false;

    sending.current = true;
    setPending(true);
    try {
      const result = await previewRecurrenceRevision(parsed.data);
      if (!result.ok) {
        setMessage(result.message);
        return false;
      }
      const eligible =
        parsed.data.kind === 'AMOUNT' || result.data.occurrences.some(({ next }) => next !== null);
      setReview({
        command: { payload: parsed.data, preview: result.data, key: crypto.randomUUID(), reason },
        state: eligible ? 'ready' : 'blocked',
      });
      return eligible;
    } catch {
      setMessage('Não foi possível consultar a prévia. Seu rascunho foi preservado.');
      return false;
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  async function confirm() {
    if (
      hidden ||
      sending.current ||
      !review ||
      review.state === 'blocked' ||
      review.state === 'stale'
    )
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    sending.current = true;
    setPending(true);
    try {
      const result = await saveRecurrenceRevision(review.command);
      if (result.ok) {
        setReview(null);
        setDraft((previous) => ({
          ...previous,
          reason: '',
          cents: '',
          shareA: '',
          shareB: '',
          dueDate: '',
        }));
        router.refresh();
      } else {
        const unknown = result.code === 'PROVIDER_UNAVAILABLE';
        setReview({ ...review, state: unknown ? 'unconfirmed' : 'stale' });
        if (unknown) return { ok: false as const, message: unconfirmed };
      }
      return result;
    } catch {
      setReview({ ...review, state: 'unconfirmed' });
      return { ok: false as const, message: unconfirmed };
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  if (hidden)
    return (
      <p role="status">
        Mostre os valores para revisar a recorrência. Seu rascunho foi preservado.
      </p>
    );
  const locked = review?.state === 'unconfirmed';
  return (
    <form
      ref={form}
      className="form-fields max-w-xl"
      method="post"
      noValidate
      onSubmit={(event) => event.preventDefault()}
    >
      <fieldset className="form-fields" disabled={!hydrated || pending || locked}>
        <div className="field">
          <label htmlFor="revision-kind">Tipo de revisão</label>
          <select
            id="revision-kind"
            value={draft.kind}
            onChange={(event) => change('kind', event.target.value as Kind)}
          >
            {recurrenceKind !== 'VARIABLE' && <option value="AMOUNT">Valor regular</option>}
            <option value="DUE_DATE">Vencimento de uma ocorrência</option>
            <option value="REFRESH_SHARES">Recalcular rateio de uma ocorrência</option>
          </select>
        </div>
        <PeriodField
          id="revision-period"
          label="Competência da revisão"
          {...input('period')}
          error={errors.period}
        />
        {draft.kind === 'AMOUNT' && (
          <>
            <MoneyField
              id="revision-amount"
              label="Novo valor regular"
              {...input('cents')}
              error={errors.cents}
            />
            {custom && (
              <>
                <MoneyField
                  id="revision-share-a"
                  label={`Novo valor de ${names[0]}`}
                  {...input('shareA')}
                  error={errors.customAmounts}
                />
                <MoneyField
                  id="revision-share-b"
                  label={`Novo valor de ${names[1]}`}
                  {...input('shareB')}
                />
              </>
            )}
          </>
        )}
        {draft.kind === 'DUE_DATE' && (
          <CivilDateField
            id="revision-due"
            label="Novo vencimento"
            {...input('dueDate')}
            error={errors.dueDate}
          />
        )}
        <div className="field">
          <label htmlFor="revision-reason">Justificativa</label>
          <input
            id="revision-reason"
            {...input('reason')}
            maxLength={500}
            aria-invalid={!!errors.reason}
            aria-describedby={errors.reason ? 'revision-reason-error' : undefined}
          />
          {errors.reason && (
            <p id="revision-reason-error" role="alert">
              {errors.reason}
            </p>
          )}
        </div>
      </fieldset>
      {message && <p role="alert">{message}</p>}
      {pending && <p role="status">Conferindo a revisão…</p>}
      {review?.state === 'blocked' && (
        <>
          <p role="status">Nenhuma ocorrência pode ser alterada.</p>
          <RevisionPreview preview={review.command.preview} names={names} />
        </>
      )}
      <fieldset className="form-actions min-w-0" disabled={!hydrated || pending}>
        <FinancialConfirmation
          triggerLabel="Prévia da revisão"
          title="Confirmar revisão da recorrência"
          beforeOpen={beforeOpen}
          onConfirm={confirm}
        >
          {review && <RevisionPreview preview={review.command.preview} names={names} />}
        </FinancialConfirmation>
      </fieldset>
    </form>
  );
}
