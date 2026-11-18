'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { MoneyField, PeriodField } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import type {
  BankDifference,
  BankDifferencePayload,
  BankDifferencePreview,
} from '@/domain/bank-difference';
import { formatPeriod } from '@/domain/dates/civil';
import type { AllocationMembers } from '../../allocation-summary';
import { previewAllocationDifference, saveAllocationDifference } from './actions';
import { AdjustmentFields, type Category, type FieldError } from './adjustment-fields';
import {
  adjustmentDraft,
  parseDifferenceDraft,
  type AdjustmentDraft,
  type DifferenceDraft,
} from './difference-draft';
import { DifferenceAmounts, DifferencePreview } from './difference-summary';

type Review = {
  command: {
    payload: BankDifferencePayload;
    preview: BankDifferencePreview;
    key: string;
    reason: string;
  };
  state: 'ready' | 'unconfirmed' | 'stale';
};
const unknown = 'Resultado não confirmado. Tente novamente com esta prévia.';

export function AllocationDifference({
  difference,
  members,
  categories,
  futureCustomAmounts,
  paymentHref,
}: {
  difference: BankDifference;
  members: AllocationMembers | null;
  categories: Category[];
  futureCustomAmounts: boolean | null;
  paymentHref: string;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DifferenceDraft>(() => ({
    decision: 'EXPLAIN',
    regular: '',
    future: false,
    futurePeriod: difference.recurrence?.nextPeriod
      ? formatPeriod(difference.recurrence.nextPeriod.slice(0, 7))
      : '',
    futureShares: ['', ''],
    adjustments: [],
    apply: '',
    settle: false,
    reason: '',
  }));
  const [issue, setIssue] = useState<FieldError | null>(null);
  const [message, setMessage] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [receipt, setReceipt] = useState<BankDifferencePreview | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const receiptHeading = useRef<HTMLParagraphElement>(null);
  const nextId = useRef(0);
  const newAdjustment = useRef<number | null>(null);
  const sending = useRef(false);
  const locked = review?.state === 'unconfirmed';
  const disabled = !hydrated || pending || locked;
  const futureAvailable = !!difference.recurrence?.nextPeriod && futureCustomAmounts !== null;

  useEffect(() => {
    if (issue) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (open) form.current?.querySelector<HTMLElement>('#difference-decision')?.focus();
  }, [open]);
  useEffect(() => {
    if (newAdjustment.current === null) return;
    form.current
      ?.querySelector<HTMLElement>(`#difference-adjustment-${newAdjustment.current}-kind`)
      ?.focus();
    newAdjustment.current = null;
  }, [draft.adjustments]);
  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => receiptHeading.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  function change(changes: Partial<DifferenceDraft>) {
    setDraft((value) => ({ ...value, ...changes }));
    setIssue(null);
    setMessage('');
    setReview(null);
  }

  function changeAdjustment(id: number, changes: Partial<AdjustmentDraft>) {
    change({
      adjustments: draft.adjustments.map((row) => (row.id === id ? { ...row, ...changes } : row)),
    });
  }

  async function beforeOpen() {
    if (!hydrated || !members || hidden || sending.current) return false;
    if (conflict) {
      refresh.current?.focus();
      return false;
    }
    if (locked) return true;
    setMessage('');
    setReview(null);
    const parsed = parseDifferenceDraft(difference, draft, futureCustomAmounts === true);
    setIssue(parsed.ok ? null : parsed);
    if (!parsed.ok) return false;
    sending.current = true;
    setPending(true);
    try {
      const result = await previewAllocationDifference(parsed.payload);
      if (!result.ok) {
        setMessage(result.message);
        setConflict(result.code === 'VERSION_CONFLICT');
        return false;
      }
      if (result.data.before.members.some((id, index) => id !== members[index].id)) {
        setMessage('Revise os integrantes antes de confirmar a diferença.');
        return false;
      }
      setReview({
        command: {
          payload: parsed.payload,
          preview: result.data,
          key: crypto.randomUUID(),
          reason: parsed.reason,
        },
        state: 'ready',
      });
      return true;
    } catch {
      setMessage('Não foi possível consultar a prévia. Seu rascunho foi preservado.');
      return false;
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  async function confirm() {
    if (hidden || sending.current || !review || review.state === 'stale')
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    const { payload, preview } = review.command;
    if (
      !locked &&
      (payload.paymentVersion !== difference.paymentVersion ||
        payload.obligationVersion !== difference.obligationVersion ||
        payload.explanationVersion !== difference.explanationVersion ||
        (payload.future && payload.future.version !== difference.recurrence?.version))
    )
      return {
        ok: false as const,
        message: 'Os dados mudaram. Feche a confirmação e consulte uma nova prévia.',
      };
    sending.current = true;
    setPending(true);
    try {
      const result = await saveAllocationDifference(review.command);
      if (result.ok) setReceipt(preview);
      else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setReview({ ...review, state: 'unconfirmed' });
        return { ok: false as const, message: unknown };
      } else {
        setReview({ ...review, state: 'stale' });
        setConflict(result.code === 'VERSION_CONFLICT');
      }
      return result;
    } catch {
      setReview({ ...review, state: 'unconfirmed' });
      return { ok: false as const, message: unknown };
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  const snapshot = receipt?.after ?? difference;
  const error = (field: string) => (issue?.field === field ? issue.message : undefined);
  const names: [string, string] = [members?.[0].name ?? '', members?.[1].name ?? ''];
  return (
    <ContentPanel title="Diferença da alocação">
      <div className="stack">
        <h3 className="wrap-anywhere">{snapshot.description}</h3>
        <p>{snapshot.status === 'COMPLETE' ? 'Explicação concluída' : 'A esclarecer'}</p>
        <DifferenceAmounts difference={snapshot} />
        {receipt ? (
          <div className="stack">
            <p role="status" ref={receiptHeading} tabIndex={-1}>
              {receipt.payload.decision === 'NEEDS_REVIEW'
                ? 'Diferença marcada para revisão.'
                : 'Explicação registrada.'}
            </p>
            <Button asChild variant="outline" className="justify-self-start">
              <PrivateLink href={paymentHref} prefetch={false}>
                Ver pagamento no acerto
              </PrivateLink>
            </Button>
          </div>
        ) : hidden ? (
          <p role="status">Mostre os valores para explicar a diferença.</p>
        ) : !members ? (
          <p role="alert">
            Não foi possível consultar os integrantes. Atualize a página para continuar.
          </p>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              className="justify-self-start"
              aria-expanded={open}
              disabled={!hydrated || pending}
              onClick={() => setOpen(!open)}
            >
              {open ? 'Fechar explicação' : 'Explicar diferença'}
            </Button>
            {open && (
              <form
                ref={form}
                className="form-fields max-w-2xl"
                method="post"
                noValidate
                onSubmit={(event) => event.preventDefault()}
              >
                <fieldset className="form-fields min-w-0" disabled={disabled}>
                  <div className="field">
                    <label htmlFor="difference-decision">Tratamento da diferença</label>
                    <select
                      id="difference-decision"
                      value={draft.decision}
                      aria-invalid={!!error('difference-decision')}
                      onChange={(event) =>
                        change({ decision: event.target.value as DifferenceDraft['decision'] })
                      }
                    >
                      <option value="EXPLAIN">Explicar com ajustes</option>
                      <option value="NEEDS_REVIEW">A esclarecer</option>
                    </select>
                  </div>
                  {draft.decision === 'EXPLAIN' ? (
                    <>
                      <MoneyField
                        id="difference-regular"
                        label="Novo valor regular"
                        value={draft.regular}
                        error={error('difference-regular')}
                        onChange={(event) => change({ regular: event.target.value })}
                      />
                      {(futureAvailable || draft.future) && (
                        <label className="flex min-h-11 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={draft.future}
                            onChange={(event) => change({ future: event.target.checked })}
                          />
                          Aplicar reajuste às próximas ocorrências
                        </label>
                      )}
                      {draft.future && (
                        <>
                          <PeriodField
                            id="difference-future-period"
                            label="Vigência do reajuste"
                            value={draft.futurePeriod}
                            error={error('difference-future-period')}
                            onChange={(event) => change({ futurePeriod: event.target.value })}
                          />
                          {futureCustomAmounts &&
                            draft.futureShares.map((share, index) => (
                              <MoneyField
                                key={index}
                                id={`difference-future-share-${index}`}
                                label={`Valor futuro de ${names[index]}`}
                                value={share}
                                error={error(`difference-future-share-${index}`)}
                                onChange={(event) =>
                                  change({
                                    futureShares:
                                      index === 0
                                        ? [event.target.value, draft.futureShares[1]]
                                        : [draft.futureShares[0], event.target.value],
                                  })
                                }
                              />
                            ))}
                        </>
                      )}
                      {draft.adjustments.map((row, index) => (
                        <AdjustmentFields
                          key={row.id}
                          row={row}
                          position={index + 1}
                          names={names}
                          categories={categories}
                          issue={issue}
                          onChange={(changes) => changeAdjustment(row.id, changes)}
                          onRemove={() => {
                            change({
                              adjustments: draft.adjustments.filter(({ id }) => id !== row.id),
                            });
                            requestAnimationFrame(() => add.current?.focus());
                          }}
                        />
                      ))}
                      <Button
                        ref={add}
                        type="button"
                        variant="outline"
                        className="justify-self-start"
                        disabled={draft.adjustments.length >= 20}
                        onClick={() => {
                          const id = ++nextId.current;
                          newAdjustment.current = id;
                          change({ adjustments: [...draft.adjustments, adjustmentDraft(id)] });
                        }}
                      >
                        Adicionar ajuste
                      </Button>
                      {draft.adjustments.length >= 20 && (
                        <p role="status">Limite de 20 ajustes por operação.</p>
                      )}
                      {(difference.pendingMovementCents !== '0' || draft.apply) && (
                        <MoneyField
                          id="difference-apply"
                          label="Valor do excedente a aplicar"
                          value={draft.apply}
                          error={error('difference-apply')}
                          onChange={(event) => change({ apply: event.target.value })}
                        />
                      )}
                      <label className="flex min-h-11 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={draft.settle}
                          onChange={(event) => change({ settle: event.target.checked })}
                        />
                        Solicitar baixa integral
                      </label>
                    </>
                  ) : (
                    <p>O saldo permanece pendente para revisão.</p>
                  )}
                  <div className="field">
                    <label htmlFor="difference-reason">Justificativa</label>
                    <input
                      id="difference-reason"
                      maxLength={500}
                      value={draft.reason}
                      aria-invalid={!!error('difference-reason')}
                      aria-describedby={
                        error('difference-reason') ? 'difference-reason-error' : undefined
                      }
                      onChange={(event) => change({ reason: event.target.value })}
                    />
                    {error('difference-reason') && (
                      <p role="alert" id="difference-reason-error">
                        {issue?.message}
                      </p>
                    )}
                  </div>
                </fieldset>
                {error('difference-decision') && <p role="alert">{issue?.message}</p>}
                {message && <p role="alert">{message}</p>}
                {pending && <p role="status">Conferindo a diferença…</p>}
                {conflict && (
                  <Button
                    ref={refresh}
                    type="button"
                    variant="outline"
                    className="justify-self-start"
                    disabled={pending}
                    onClick={() => {
                      setConflict(false);
                      setMessage('');
                      router.refresh();
                    }}
                  >
                    Atualizar dados da diferença
                  </Button>
                )}
                <fieldset className="form-actions min-w-0" disabled={!hydrated || pending}>
                  <FinancialConfirmation
                    triggerLabel="Prévia da diferença"
                    title="Confirmar explicação da diferença"
                    beforeOpen={beforeOpen}
                    onConfirm={confirm}
                  >
                    {review && <DifferencePreview preview={review.command.preview} names={names} />}
                  </FinancialConfirmation>
                </fieldset>
              </form>
            )}
          </>
        )}
      </div>
    </ContentPanel>
  );
}
