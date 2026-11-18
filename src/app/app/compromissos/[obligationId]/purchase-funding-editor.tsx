'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { MoneyField } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { formatCivil } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import {
  purchaseFundingPayloadSchema,
  type PurchaseFunding,
  type PurchaseFundingPayload,
  type PurchaseFundingPreview,
} from '@/domain/purchase-funding';
import { moneyInput, purchaseFields } from '@/domain/purchase-fields';
import { isConclusiveWriteFailure } from '@/domain/write-attempt';
import type { CommandResult } from '@/server/commands/result';
import {
  FundingAmounts,
  FundingLinks,
  FundingStatus,
  PurchaseFundingImpact,
  fundingBlockedLabels,
} from './purchase-funding-summary';

type Draft = {
  action: PurchaseFundingPayload['action'] | '';
  componentId: string;
  loanId: string;
  amount: string;
  reason: string;
};
const initial: Draft = { action: '', componentId: '', loanId: '', amount: '', reason: '' };
type Issue = { field: keyof Draft; message: string };
type Command = {
  payload: PurchaseFundingPayload;
  preview: PurchaseFundingPreview;
  version: number;
  key: string;
  reason: string;
};
type Review = { command: Command; state: 'ready' | 'unconfirmed' | 'stale' };
const unknown = 'Resultado não confirmado. Tente novamente com esta prévia.';
const changed = 'Os dados da origem mudaram. Feche a confirmação e consulte uma nova prévia.';

export function PurchaseFundingEditor({
  source,
  names,
  previewAction,
  recordAction,
}: {
  source: PurchaseFunding;
  names: [string, string];
  previewAction: (
    payload: PurchaseFundingPayload,
  ) => Promise<CommandResult<PurchaseFundingPreview>>;
  recordAction: (command: Command) => Promise<CommandResult<{ id: string }>>;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(initial);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState<PurchaseFunding | null>(null);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const accept = useRef<HTMLInputElement>(null);
  const receiptHeading = useRef<HTMLParagraphElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const locked = review?.state === 'unconfirmed';
  const shown = receipt && source.fundingVersion < receipt.fundingVersion ? receipt : source;
  const existing = shown.links.find(({ componentId }) => componentId === draft.componentId);
  const canLink =
    !shown.blockedReason &&
    shown.components.length > 0 &&
    shown.loans.some(
      ({ availableCents, id }) =>
        availableCents !== '0' || shown.links.some((item) => item.loanId === id),
    );
  const canClear = !shown.blockedReason && shown.links.length > 0;
  const canUseOwn =
    shown.blockedReason !== 'PERIOD_CLOSED' &&
    shown.blockedReason !== 'PURCHASE_REVISION' &&
    shown.links.length === 0 &&
    shown.originStatus !== 'OWN_FUNDS';
  const disableDraft = !hydrated || pending || locked;
  const loans = shown.loans.filter(
    (loan) => loan.availableCents !== '0' || loan.id === existing?.loanId,
  );

  useEffect(() => {
    if (issue) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (editing) form.current?.querySelector<HTMLElement>('#purchase-funding-action')?.focus();
  }, [editing]);
  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => receiptHeading.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  function change(values: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...values }));
    setIssue(null);
    setMessage('');
    setReview(null);
    setAccepted(false);
  }
  function reject(field: keyof Draft, message: string) {
    setIssue({ field, message });
    return false;
  }
  function loanCap(loan: PurchaseFunding['loans'][number]) {
    return (
      BigInt(loan.availableCents) + (existing?.loanId === loan.id ? BigInt(existing.cents) : 0n)
    );
  }
  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (locked) return true;
    if (conflict) {
      refresh.current?.focus();
      return false;
    }
    setReview(null);
    setAccepted(false);
    setMessage('');
    if (!draft.action) return reject('action', 'Escolha uma ação para a origem.');
    const actionAllowed = { LINK: canLink, CLEAR: canClear, OWN_FUNDS: canUseOwn }[draft.action];
    if (!actionAllowed) return reject('action', 'Escolha uma ação disponível para esta compra.');
    const reason = purchaseFields.shape.reason.safeParse(draft.reason);
    const base = {
      obligationId: shown.id,
      obligationVersion: shown.obligationVersion,
      fundingVersion: shown.fundingVersion,
    };
    let input: PurchaseFundingPayload;
    if (draft.action === 'LINK') {
      const component = shown.components.find(({ id }) => id === draft.componentId);
      if (!component) return reject('componentId', 'Escolha o componente da compra.');
      const loan = loans.find(({ id }) => id === draft.loanId);
      if (!loan) return reject('loanId', 'Escolha um empréstimo recebido.');
      const parsed = moneyInput.safeParse(draft.amount);
      if (!parsed.success || parsed.data === '0')
        return reject('amount', 'Informe um valor financiado maior que zero.');
      const cents = BigInt(parsed.data);
      if (cents > loanCap(loan))
        return reject('amount', 'O valor financiado excede o disponível do empréstimo.');
      if (
        cents > BigInt(component.cents) ||
        cents > BigInt(shown.ownCents) + BigInt(existing?.cents ?? '0')
      )
        return reject('amount', 'O valor financiado excede o saldo elegível da compra.');
      input = {
        ...base,
        action: draft.action,
        componentId: component.id,
        loanId: loan.id,
        loanVersion: loan.version,
        cents: parsed.data,
        confirmShareDifference: false,
      };
    } else if (draft.action === 'CLEAR') {
      if (!existing) return reject('componentId', 'Escolha o componente com vínculo ativo.');
      input = { ...base, action: draft.action, componentId: existing.componentId };
    } else input = { ...base, action: draft.action };
    if (!reason.success)
      return reject('reason', 'Informe uma justificativa de 3 a 500 caracteres.');
    const parsed = purchaseFundingPayloadSchema.safeParse(input);
    if (!parsed.success) {
      setMessage('Revise os dados da origem.');
      return false;
    }
    setIssue(null);
    sending.current = true;
    setPending(true);
    try {
      const result = await previewAction(parsed.data);
      if (!result.ok) {
        setMessage(result.message);
        setConflict(result.code === 'VERSION_CONFLICT');
        return false;
      }
      if (result.data.before.members.some((id, index) => id !== shown.members[index])) {
        setMessage('Atualize os integrantes antes de revisar a origem.');
        return false;
      }
      setReview({
        command: {
          payload: parsed.data,
          preview: result.data,
          version: shown.fundingVersion,
          key: crypto.randomUUID(),
          reason: reason.data,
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
      (!locked &&
        (review.command.version !== shown.fundingVersion ||
          review.command.payload.obligationVersion !== shown.obligationVersion))
    )
      return { ok: false as const, message: changed };
    let command = review.command;
    if (command.preview.shareDifference && !accepted && !locked) {
      requestAnimationFrame(() => accept.current?.focus());
      return {
        ok: false as const,
        message: 'Aceite a divergência de responsabilidade para continuar.',
      };
    }
    sending.current = true;
    setPending(true);
    try {
      if (
        command.payload.action === 'LINK' &&
        command.preview.shareDifference &&
        !command.payload.confirmShareDifference
      ) {
        const payload = { ...command.payload, confirmShareDifference: true };
        let result;
        try {
          result = await previewAction(payload);
        } catch {
          return {
            ok: false as const,
            message: 'Não foi possível conferir o aceite. Tente novamente.',
          };
        }
        if (!result.ok) {
          if (result.code === 'VERSION_CONFLICT') {
            setReview({ command, state: 'stale' });
            setConflict(true);
          }
          return result;
        }
        if (JSON.stringify(result.data) !== JSON.stringify({ ...command.preview, payload })) {
          setReview({ command, state: 'stale' });
          return { ok: false as const, message: changed };
        }
        command = { ...command, payload, preview: result.data };
      }
      const result = await recordAction(command);
      if (result.ok) {
        setReceipt(command.preview.after);
        setEditing(false);
        setDraft(initial);
        setReview(null);
      } else if (isConclusiveWriteFailure(result.code)) {
        setReview({ command, state: 'stale' });
        setConflict(result.code === 'VERSION_CONFLICT');
      } else {
        setReview({ command, state: 'unconfirmed' });
        return { ok: false as const, message: unknown };
      }
      return result;
    } catch {
      setReview({ command, state: 'unconfirmed' });
      return { ok: false as const, message: unknown };
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  function field(key: keyof Draft) {
    const id = 'purchase-funding-' + key;
    const error = issue?.field === key ? issue.message : undefined;
    return {
      id,
      error,
      aria: { 'aria-invalid': !!error, 'aria-describedby': error ? id + '-error' : undefined },
    };
  }
  const action = field('action');
  const component = field('componentId');
  const loan = field('loanId');
  const reason = field('reason');
  return (
    <ContentPanel title="Origem do pagamento">
      <div className="stack">
        <FundingStatus status={shown.originStatus} />
        {receipt && (
          <p role="status" ref={receiptHeading} tabIndex={-1}>
            Origem registrada.
          </p>
        )}
        <FundingAmounts funding={shown} />
        {!hidden && <FundingLinks funding={shown} />}
        {shown.blockedReason && <p>{fundingBlockedLabels[shown.blockedReason]}</p>}
        {!hidden && (canLink || canUseOwn || canClear || locked) && (
          <>
            <Button
              type="button"
              variant="outline"
              className="justify-self-start"
              aria-expanded={editing}
              disabled={!hydrated || pending || locked}
              onClick={() => setEditing(!editing)}
            >
              {editing ? 'Fechar edição' : 'Editar origem'}
            </Button>
            {editing && (
              <form
                ref={form}
                className="form-fields max-w-2xl"
                method="post"
                noValidate
                onSubmit={(event) => event.preventDefault()}
              >
                <fieldset className="form-fields min-w-0" disabled={disableDraft}>
                  <div className="field">
                    <label htmlFor={action.id}>Ação da origem</label>
                    <select
                      id={action.id}
                      {...action.aria}
                      value={draft.action}
                      onChange={(event) =>
                        change({
                          action: event.target.value as Draft['action'],
                          componentId: '',
                          loanId: '',
                          amount: '',
                        })
                      }
                    >
                      <option value="">Escolha uma ação</option>
                      {canLink && <option value="LINK">Vincular empréstimo</option>}
                      {canClear && <option value="CLEAR">Retirar vínculo</option>}
                      {canUseOwn && <option value="OWN_FUNDS">Confirmar recursos próprios</option>}
                    </select>
                    {action.error && (
                      <p role="alert" id={action.id + '-error'}>
                        {action.error}
                      </p>
                    )}
                  </div>
                  {(draft.action === 'LINK' || draft.action === 'CLEAR') && (
                    <div className="field">
                      <label htmlFor={component.id}>Componente da compra</label>
                      <select
                        id={component.id}
                        {...component.aria}
                        value={draft.componentId}
                        onChange={(event) =>
                          change({ componentId: event.target.value, loanId: '', amount: '' })
                        }
                      >
                        <option value="">Escolha um componente</option>
                        {shown.components
                          .filter(
                            ({ id }) =>
                              draft.action === 'LINK' ||
                              shown.links.some((link) => link.componentId === id),
                          )
                          .map(({ id, description }) => (
                            <option key={id} value={id}>
                              {description}
                            </option>
                          ))}
                      </select>
                      {component.error && (
                        <p role="alert" id={component.id + '-error'}>
                          {component.error}
                        </p>
                      )}
                    </div>
                  )}
                  {draft.action === 'LINK' && (
                    <>
                      <div className="field">
                        <label htmlFor={loan.id}>Empréstimo recebido</label>
                        <select
                          id={loan.id}
                          {...loan.aria}
                          value={draft.loanId}
                          onChange={(event) => change({ loanId: event.target.value })}
                        >
                          <option value="">Escolha um empréstimo</option>
                          {loans.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.description} · {formatCivil(item.receivedOn)} ·{' '}
                              {formatBRL(loanCap(item))} disponível
                            </option>
                          ))}
                        </select>
                        {loan.error && (
                          <p role="alert" id={loan.id + '-error'}>
                            {loan.error}
                          </p>
                        )}
                      </div>
                      <MoneyField
                        id="purchase-funding-amount"
                        label="Valor financiado"
                        value={draft.amount}
                        error={issue?.field === 'amount' ? issue.message : undefined}
                        onChange={(event) => change({ amount: event.target.value })}
                      />
                    </>
                  )}
                  <div className="field">
                    <label htmlFor={reason.id}>Justificativa</label>
                    <input
                      id={reason.id}
                      {...reason.aria}
                      value={draft.reason}
                      maxLength={500}
                      onChange={(event) => change({ reason: event.target.value })}
                    />
                    {reason.error && (
                      <p role="alert" id={reason.id + '-error'}>
                        {reason.error}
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
                    Atualizar dados da origem
                  </Button>
                )}
                {pending && <p role="status">Conferindo a origem…</p>}
                <fieldset className="form-actions min-w-0" disabled={!hydrated || pending}>
                  <FinancialConfirmation
                    triggerLabel="Prévia da origem"
                    title="Confirmar origem financiada"
                    beforeOpen={beforeOpen}
                    onConfirm={confirm}
                  >
                    {review && (
                      <>
                        <PurchaseFundingImpact preview={review.command.preview} names={names} />
                        {review.command.preview.shareDifference && (
                          <label className="flex min-h-11 items-center gap-2">
                            <input
                              ref={accept}
                              type="checkbox"
                              checked={accepted}
                              disabled={pending || locked}
                              onChange={(event) => setAccepted(event.target.checked)}
                            />
                            Aceito a divergência de responsabilidade
                          </label>
                        )}
                      </>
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
