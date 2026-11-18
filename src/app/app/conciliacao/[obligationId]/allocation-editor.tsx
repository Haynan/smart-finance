'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { MoneyField, MoneyValue } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import {
  bankReconciliationPayloadSchema,
  type BankReconciliationPayload,
  type BankReconciliationPreview,
} from '@/domain/bank-reconciliation';
import { formatCivil } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import type { Candidates, ReconciliationTargets } from '@/domain/payment-match';
import { moneyInput } from '@/domain/purchase-fields';
import { confirmReconciliationAllocation, previewReconciliationAllocation } from '../actions';
import { AllocationSummary, type AllocationMembers } from './allocation-summary';
import { AllocationTargets } from './allocation-targets';

type Target = ReconciliationTargets['rows'][number];
type Entry = { target: Target; amount: string; attachReport: boolean };
type Command = {
  payload: BankReconciliationPayload;
  preview: BankReconciliationPreview;
  key: string;
  reason: string;
};
type Review = { command: Command; state: 'ready' | 'unconfirmed' | 'stale' };
const unknown = 'Resultado não confirmado. Tente novamente com esta prévia.';

export function AllocationEditor({
  candidate,
  obligation,
  period,
  members,
  available,
  onRecorded,
}: {
  candidate: Candidates['rows'][number];
  obligation: Target;
  period: string;
  members: AllocationMembers;
  available: boolean;
  onRecorded: (paymentId: string) => void;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [entries, setEntries] = useState<Entry[]>([
    { target: obligation, amount: '', attachReport: false },
  ]);
  const currentContributions = candidate.lockedContributions ?? null;
  const [recorded, setRecorded] = useState(currentContributions);
  const [contributions, setContributions] = useState<[string, string]>(['', '']);
  const [borrowedDraft, setBorrowedDraft] = useState('');
  const [cashAcceptedVersion, setCashAcceptedVersion] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const locked = review?.state === 'unconfirmed';
  const confirmCash =
    candidate.requiresCashConfirmation && cashAcceptedVersion === candidate.version;
  const cashError = confirmCash ? undefined : errors.cash;
  const first = entries[0].target;
  const allocationChanged =
    first.version !== obligation.version ||
    first.reported?.version !== obligation.reported?.version;
  const contributionsChanged =
    recorded?.[0] !== currentContributions?.[0] || recorded?.[1] !== currentContributions?.[1];
  const needsReview = !available || allocationChanged || contributionsChanged;
  const disabled = !hydrated || pending || locked || !available;
  useEffect(() => {
    if (Object.keys(errors).length)
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const amounts = entries.map(({ amount }) => moneyInput.safeParse(amount));
  const allocated = amounts.reduce(
    (total, amount) => total + (amount.success ? BigInt(amount.data) : 0n),
    0n,
  );
  const remaining = BigInt(candidate.availableCents) - allocated;
  const parsedContributions = contributions.map((value) => moneyInput.safeParse(value));
  const showBorrowed = recorded
    ? recorded.every((cents) => cents !== '0')
    : parsedContributions.every((parsed) => parsed.success && parsed.data !== '0');
  const extendPayment = recorded && BigInt(candidate.availableCents) < BigInt(candidate.cents);

  function update(id: string, change: Partial<Pick<Entry, 'amount' | 'attachReport'>>) {
    setEntries((previous) =>
      previous.map((row) => (row.target.id === id ? { ...row, ...change } : row)),
    );
  }

  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (locked) return true;
    if (needsReview) return false;
    setReview(null);
    setMessage('');
    const issues: Record<string, string> = {};
    const allocations = entries.map(({ target, attachReport }, index) => {
      const value = amounts[index];
      const cents = value.success ? value.data : '';
      if (!cents || cents === '0') issues[target.id] = 'Informe um valor aplicado maior que zero.';
      else if (BigInt(cents) > BigInt(target.openCents))
        issues[target.id] = 'O valor aplicado excede o saldo da obrigação.';
      return {
        obligationId: target.id,
        obligationVersion: target.version,
        cents,
        reportVersion: attachReport ? (target.reported?.version ?? null) : null,
      };
    });
    const contributionCents =
      recorded ??
      parsedContributions.map((parsed, index) => {
        if (parsed.success) return parsed.data;
        issues[`person${index}`] = 'Informe a contribuição em reais. Use zero quando aplicável.';
        return '';
      });
    if (
      contributionCents.every(Boolean) &&
      BigInt(contributionCents[0]) + BigInt(contributionCents[1]) !== BigInt(candidate.cents)
    )
      issues.person0 = 'As contribuições precisam somar o valor do movimento.';
    const borrowed =
      showBorrowed && borrowedDraft.trim() ? moneyInput.safeParse(borrowedDraft) : null;
    if (borrowed && !borrowed.success) issues.borrowed = borrowed.error.issues[0].message;
    else if (borrowed && BigInt(borrowed.data) > BigInt(contributionCents[0]))
      issues.borrowed = `A parte financiada supera a contribuição de ${members[0].name}.`;
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > 500)
      issues.reason = 'Informe uma justificativa de 3 a 500 caracteres.';
    if (candidate.requiresCashConfirmation && !confirmCash)
      issues.cash = 'Confirme o pagamento em espécie para consultar a prévia.';
    setErrors(issues);
    if (Object.keys(issues).length) return false;
    if (remaining < 0n) {
      setMessage('O total aplicado excede o valor disponível do movimento.');
      return false;
    }
    const payload = bankReconciliationPayloadSchema.safeParse({
      transactionId: candidate.id,
      transactionVersion: candidate.version,
      allocations,
      contributions: contributionCents,
      ...(borrowed?.success && { borrowedContributionA: borrowed.data }),
      ...(confirmCash && { confirmCash: true }),
    });
    if (!payload.success) {
      setMessage('Revise os dados da conciliação.');
      return false;
    }
    sending.current = true;
    setPending(true);
    try {
      const result = await previewReconciliationAllocation(payload.data);
      if (!result.ok) {
        setMessage(result.message);
        setConflict(result.code === 'VERSION_CONFLICT');
        return false;
      }
      if (!result.data.members.every((member, index) => member === members[index].id)) {
        setMessage('Revise os integrantes antes de confirmar a conciliação.');
        return false;
      }
      setReview({
        command: {
          payload: payload.data,
          preview: result.data,
          key: crypto.randomUUID(),
          reason: trimmed,
        },
        state: 'ready',
      });
      setConflict(false);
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
      sending.current ||
      !review ||
      review.state === 'stale' ||
      (!locked &&
        (needsReview ||
          obligation.version !== review.command.payload.allocations[0].obligationVersion ||
          candidate.version !== review.command.payload.transactionVersion))
    )
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    sending.current = true;
    setPending(true);
    try {
      const result = await confirmReconciliationAllocation(review.command);
      if (result.ok) onRecorded(result.data.id);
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

  if (hidden)
    return (
      <p role="status">
        Mostre os valores para conciliar o pagamento. Seu rascunho foi preservado.
      </p>
    );
  return (
    <form
      ref={form}
      className="form-fields max-w-2xl"
      method="post"
      noValidate
      onSubmit={(event) => event.preventDefault()}
    >
      {!available && !locked && (
        <p role="status">Selecione novamente o movimento atualizado para conciliar.</p>
      )}
      {allocationChanged && !locked && (
        <div className="stack">
          <p role="status">A obrigação atual mudou. Confira o novo saldo antes de revisar.</p>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() =>
              setEntries((previous) =>
                previous.map((row, index) =>
                  index === 0 ? { ...row, target: obligation, attachReport: false } : row,
                ),
              )
            }
          >
            Usar saldo atualizado
          </Button>
        </div>
      )}
      {available && contributionsChanged && !locked && (
        <div className="stack">
          <p role="status">As contribuições do pagamento mudaram. Confira os dados atualizados.</p>
          <Button
            type="button"
            variant="outline"
            disabled={!hydrated || pending}
            onClick={() => {
              setRecorded(currentContributions);
              setContributions(['', '']);
              setBorrowedDraft('');
              setReview(null);
            }}
          >
            Usar contribuições atualizadas
          </Button>
        </div>
      )}
      <fieldset className="form-fields" disabled={disabled}>
        {entries.map(({ target, amount, attachReport }, index) => (
          <section className="stack border-b pb-3" key={target.id}>
            <h3 className="wrap-anywhere">{target.description}</h3>
            <p>
              Saldo a conciliar <MoneyValue cents={target.openCents} />
            </p>
            <MoneyField
              id={`apply-${target.id}`}
              label={`Valor aplicado em ${target.description}`}
              value={amount}
              error={errors[target.id]}
              onChange={(event) => update(target.id, { amount: event.target.value })}
            />
            {target.reported && (
              <div className="grid gap-1">
                <p>
                  Informe de {formatCivil(target.reported.paidOn)} ·{' '}
                  <MoneyValue cents={target.reported.cents} />
                </p>
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={attachReport}
                    onChange={(event) => update(target.id, { attachReport: event.target.checked })}
                  />
                  Associar informe a {target.description}
                </label>
              </div>
            )}
            {index > 0 && (
              <Button
                type="button"
                variant="outline"
                className="justify-self-start"
                onClick={() =>
                  setEntries((previous) => previous.filter((row) => row.target.id !== target.id))
                }
              >
                Remover {target.description}
              </Button>
            )}
          </section>
        ))}
      </fieldset>
      <AllocationTargets
        period={period}
        debtOnly={candidate.debtOnly}
        selected={entries.map(({ target }) => target.id)}
        disabled={disabled || entries.length >= 100}
        onAdd={(target) =>
          setEntries((previous) =>
            previous.some((row) => row.target.id === target.id)
              ? previous
              : [...previous, { target, amount: '', attachReport: false }],
          )
        }
      />
      {entries.length >= 100 && <p role="status">Limite de 100 obrigações por conciliação.</p>}
      {remaining >= 0n && (
        <p>
          Valor disponível para novas alocações <MoneyValue cents={remaining.toString()} />
        </p>
      )}
      <fieldset className="form-fields" disabled={disabled}>
        {recorded && <p>Contribuições registradas neste pagamento</p>}
        {members.map(({ id, name }, index) => (
          <MoneyField
            key={id}
            id={`contribution-${id}`}
            label={`Contribuição de ${name}`}
            value={
              recorded ? formatBRL(recorded[index]).replace(/^R\$\s*/, '') : contributions[index]
            }
            readOnly={recorded !== null}
            error={errors[`person${index}`]}
            onChange={(event) => {
              if (recorded) return;
              const value = event.target.value;
              setContributions(([a, b]) => (index === 0 ? [value, b] : [a, value]));
            }}
          />
        ))}
        {showBorrowed && (
          <div className="grid gap-1">
            <MoneyField
              id="allocation-borrowed-a"
              label={`Parte financiada usada por ${members[0].name}`}
              value={borrowedDraft}
              error={errors.borrowed}
              aria-details="allocation-borrowed-help"
              onChange={(event) => setBorrowedDraft(event.currentTarget.value)}
            />
            <p id="allocation-borrowed-help" className="field-help">
              {extendPayment && 'Informe só a parte financiada das novas alocações. '}A parte
              financiada restante fica com {members[1].name}.
              {!extendPayment && ' Se não houve empréstimo, deixe em branco.'}
            </p>
          </div>
        )}
        {candidate.requiresCashConfirmation && (
          <div className="grid gap-1">
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={!!confirmCash}
                aria-invalid={!!cashError}
                aria-describedby={cashError ? 'allocation-cash-error' : undefined}
                onChange={(event) =>
                  setCashAcceptedVersion(event.target.checked ? candidate.version : null)
                }
              />
              Confirmo o pagamento em espécie
            </label>
            {cashError && (
              <p role="alert" id="allocation-cash-error">
                {cashError}
              </p>
            )}
          </div>
        )}
        <div className="field">
          <label htmlFor="allocation-reason">Justificativa</label>
          <input
            id="allocation-reason"
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
            aria-invalid={!!errors.reason}
            aria-describedby={errors.reason ? 'allocation-reason-error' : undefined}
          />
          {errors.reason && (
            <p id="allocation-reason-error" role="alert">
              {errors.reason}
            </p>
          )}
        </div>
      </fieldset>
      {message && <p role="alert">{message}</p>}
      {conflict && !locked && (
        <Button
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
      {pending && <p role="status">Conferindo a conciliação…</p>}
      <fieldset
        className="form-actions min-w-0"
        disabled={!hydrated || pending || (needsReview && !locked)}
      >
        <FinancialConfirmation
          triggerLabel="Prévia da conciliação"
          title="Confirmar conciliação"
          beforeOpen={beforeOpen}
          onConfirm={confirm}
        >
          {review && (
            <AllocationSummary
              preview={review.command.preview}
              members={members}
              requestedAllocations={review.command.payload.allocations}
            />
          )}
        </FinancialConfirmation>
      </fieldset>
    </form>
  );
}
