'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { CivilDateField, MoneyField, MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import {
  bankReconciliationReversalPayloadSchema,
  type BankReconciliationReversal as ReversalSource,
  type BankReconciliationReversalPayload,
  type BankReconciliationReversalPreview,
} from '@/domain/bank-reconciliation-reversal';
import { formatCivil, parseCivil } from '@/domain/dates/civil';
import { moneyInput } from '@/domain/purchase-fields';
import { previewBankReconciliationReversal, recordBankReconciliationReversal } from './actions';
import { BankReconciliationReversalImpact, SourceNotices } from './reversal-summary';

type Issue = { field: string; text: string };
type Review = {
  command: {
    payload: BankReconciliationReversalPayload;
    preview: BankReconciliationReversalPreview;
    reason: string;
    key: string;
  };
  state: 'ready' | 'unconfirmed' | 'stale';
};
const unconfirmed = 'Resultado não confirmado. Tente novamente com esta prévia.';

export function BankReconciliationReversal({
  source,
  names,
  paymentHref,
  movementHref,
}: {
  source: ReversalSource;
  names: [string, string];
  paymentHref: string;
  movementHref: string | null;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [date, setDate] = useState(() =>
    source.sourcePeriodClosed ? '' : formatCivil(source.postingDate),
  );
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [issue, setIssue] = useState<Issue | null>(null);
  const [message, setMessage] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<BankReconciliationReversalPreview | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const receiptHeading = useRef<HTMLParagraphElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const locked = review?.state === 'unconfirmed';
  const missing = Object.keys(selected).some(
    (id) => !source.allocations.some(({ obligationId }) => obligationId === id),
  );

  useEffect(() => {
    if (issue) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => receiptHeading.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  function clearPreview() {
    setIssue(null);
    setMessage('');
    setReview(null);
  }

  function toggle(id: string, checked: boolean) {
    setSelected((previous) => {
      if (checked) return { ...previous, [id]: '' };
      const updated = { ...previous };
      delete updated[id];
      return updated;
    });
    clearPreview();
  }

  function reject(field: string, text: string) {
    setIssue({ field, text });
    return false;
  }

  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (locked) return true;
    if (conflict) {
      refresh.current?.focus();
      return false;
    }
    if (missing) return false;
    clearPreview();
    const allocations: BankReconciliationReversalPayload['allocations'] = [];
    for (const row of source.allocations) {
      const value = selected[row.obligationId];
      if (value === undefined) continue;
      const parsed = moneyInput.safeParse(value);
      if (!parsed.success || parsed.data === '0')
        return reject(row.obligationId, 'Informe um valor a desfazer maior que zero.');
      if (BigInt(parsed.data) > BigInt(row.cents))
        return reject(row.obligationId, 'O valor a desfazer excede o valor alocado.');
      allocations.push({ obligationId: row.obligationId, cents: parsed.data });
    }
    if (!allocations.length)
      return reject('selection', 'Selecione pelo menos uma alocação para desfazer.');
    let postingDate: string;
    try {
      postingDate = parseCivil(date);
    } catch {
      return reject('date', 'Informe uma data contábil válida no formato dd/MM/aaaa.');
    }
    if (postingDate < source.postingDate)
      return reject('date', 'Escolha uma data no dia do lançamento contábil anterior ou depois.');
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 500)
      return reject('reason', 'Informe uma justificativa de 3 a 500 caracteres.');
    const payload = bankReconciliationReversalPayloadSchema.safeParse({
      paymentId: source.paymentId,
      paymentVersion: source.paymentVersion,
      postingDate,
      allocations,
    });
    if (!payload.success) {
      setMessage('Revise os dados da reversão.');
      return false;
    }
    sending.current = true;
    setPending(true);
    try {
      const result = await previewBankReconciliationReversal(payload.data);
      if (!result.ok) {
        if (result.code === 'PERIOD_CLOSED') return reject('date', result.message);
        setMessage(result.message);
        setConflict(result.code === 'VERSION_CONFLICT');
        return false;
      }
      if (result.data.members.some((id, index) => id !== source.members[index])) {
        setMessage('Revise os integrantes antes de confirmar a reversão.');
        return false;
      }
      setReview({
        command: {
          payload: payload.data,
          preview: result.data,
          reason: trimmed,
          key: crypto.randomUUID(),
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
    if (
      hidden ||
      !review ||
      sending.current ||
      review.state === 'stale' ||
      (!locked && review.command.payload.paymentVersion !== source.paymentVersion)
    )
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    sending.current = true;
    setPending(true);
    try {
      const result = await recordBankReconciliationReversal(review.command);
      if (result.ok) setReceipt(review.command.preview);
      else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setReview({ ...review, state: 'unconfirmed' });
        return { ok: false as const, message: unconfirmed };
      } else {
        setReview({ ...review, state: 'stale' });
        setConflict(result.code === 'VERSION_CONFLICT');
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

  return (
    <ContentPanel
      title={
        source.accountType === 'CASH'
          ? 'Desfazer conciliação em espécie'
          : 'Desfazer conciliação bancária'
      }
    >
      <div className="stack">
        {receipt ? (
          <>
            <p ref={receiptHeading} role="status" tabIndex={-1}>
              Reversão registrada.
            </p>
            <BankReconciliationReversalImpact preview={receipt} names={names} />
            <div className="page-actions">
              <Button asChild variant="outline">
                <PrivateLink href={paymentHref} prefetch={false}>
                  Ver pagamento no acerto
                </PrivateLink>
              </Button>
              {movementHref && (
                <Button asChild variant="outline">
                  <PrivateLink href={movementHref} prefetch={false}>
                    Ver movimento de caixa
                  </PrivateLink>
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            <SourceNotices
              needsReview={source.sourceNeedsReview}
              closed={source.sourcePeriodClosed}
            />
            {hidden ? (
              <p>Mostre os valores para revisar a conciliação.</p>
            ) : source.allocations.length === 0 ? (
              <p role="status">Nenhuma alocação disponível para reversão.</p>
            ) : (
              <form
                ref={form}
                method="post"
                noValidate
                className="form-fields max-w-2xl"
                onSubmit={(event) => event.preventDefault()}
              >
                <fieldset className="form-fields min-w-0" disabled={!hydrated || pending || locked}>
                  <legend className="font-semibold">Alocações</legend>
                  {source.allocations.map((row, index) => {
                    const id = row.obligationId;
                    const checked = selected[id] !== undefined;
                    const missingSelection = index === 0 && issue?.field === 'selection';
                    return (
                      <div key={id} className="stack min-w-0 border-b pb-3">
                        <label className="flex min-h-11 items-center gap-2 wrap-anywhere">
                          <input
                            type="checkbox"
                            checked={checked}
                            aria-invalid={missingSelection}
                            aria-describedby={
                              missingSelection ? 'reversal-selection-error' : undefined
                            }
                            onChange={(event) => toggle(id, event.target.checked)}
                          />
                          Desfazer em {row.description}
                        </label>
                        <p>
                          Valor alocado <MoneyValue cents={row.cents} />
                        </p>
                        {checked && (
                          <MoneyField
                            id={`reversal-${id}`}
                            label={`Valor a desfazer em ${row.description}`}
                            value={selected[id]}
                            error={issue?.field === id ? issue.text : undefined}
                            onChange={(event) => {
                              setSelected({ ...selected, [id]: event.target.value });
                              clearPreview();
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                  {issue?.field === 'selection' && (
                    <p id="reversal-selection-error" role="alert">
                      {issue.text}
                    </p>
                  )}
                  {missing && (
                    <div className="stack">
                      <p role="status">Uma alocação selecionada ficou indisponível.</p>
                      <Button
                        type="button"
                        variant="outline"
                        className="justify-self-start"
                        onClick={() => {
                          setSelected(
                            Object.fromEntries(
                              Object.entries(selected).filter(([id]) =>
                                source.allocations.some(({ obligationId }) => obligationId === id),
                              ),
                            ),
                          );
                          clearPreview();
                        }}
                      >
                        Retirar seleções indisponíveis
                      </Button>
                    </div>
                  )}
                  <CivilDateField
                    id="reversal-adjustment-date"
                    label="Data contábil do ajuste"
                    value={date}
                    error={issue?.field === 'date' ? issue.text : undefined}
                    onChange={(event) => {
                      setDate(event.target.value);
                      clearPreview();
                    }}
                  />
                  <div className="field">
                    <label htmlFor="bank-reversal-reason">Justificativa</label>
                    <input
                      id="bank-reversal-reason"
                      maxLength={500}
                      value={reason}
                      aria-invalid={issue?.field === 'reason'}
                      aria-describedby={
                        issue?.field === 'reason' ? 'bank-reversal-reason-error' : undefined
                      }
                      onChange={(event) => {
                        setReason(event.target.value);
                        clearPreview();
                      }}
                    />
                    {issue?.field === 'reason' && (
                      <p id="bank-reversal-reason-error" role="alert">
                        {issue.text}
                      </p>
                    )}
                  </div>
                </fieldset>
                {message && <p role="alert">{message}</p>}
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
                    Atualizar dados da conciliação
                  </Button>
                )}
                {pending && <p role="status">Conferindo a reversão…</p>}
                <fieldset
                  className="form-actions min-w-0"
                  disabled={!hydrated || pending || (missing && !locked)}
                >
                  <FinancialConfirmation
                    triggerLabel="Prévia da reversão"
                    title="Confirmar reversão de conciliação"
                    beforeOpen={beforeOpen}
                    onConfirm={confirm}
                  >
                    {review && (
                      <BankReconciliationReversalImpact
                        preview={review.command.preview}
                        names={names}
                      />
                    )}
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
