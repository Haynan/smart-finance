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
import { MAX_LOAN_INSTALLMENTS } from '@/domain/cash-loans';
import { formatCivil, parseCivil } from '@/domain/dates/civil';
import {
  debtAgreementPayloadSchema,
  type DebtAgreement,
  type DebtAgreementPayload,
  type DebtAgreementPreview,
} from '@/domain/debt-agreement';
import { moneyInput, purchaseFields } from '@/domain/purchase-fields';
import { isConclusiveWriteFailure } from '@/domain/write-attempt';
import type { CommandResult } from '@/server/commands/result';
import { AgreementRegisteredPayments, DebtAgreementImpact } from './agreement-summary';

type Draft = {
  action: DebtAgreementPayload['action'] | '';
  adjustmentDate: string;
  firstDueDate: string;
  installmentCount: string;
  chargesCents: string;
  discountCents: string;
  reason: string;
};
const initial: Draft = {
  action: '',
  adjustmentDate: '',
  firstDueDate: '',
  installmentCount: '1',
  chargesCents: '',
  discountCents: '',
  reason: '',
};
type Issue = { field: keyof Draft; message: string };
type Command = {
  payload: DebtAgreementPayload;
  preview: DebtAgreementPreview;
  version: number;
  key: string;
  reason: string;
};
type Review = { command: Command; state: 'ready' | 'unconfirmed' | 'stale' };
const unknown = 'Resultado não confirmado. Tente novamente com esta prévia.';
const choices: Record<DebtAgreementPayload['action'], string> = {
  RENEGOTIATE: 'Renegociar saldo',
  FORGIVE: 'Perdoar saldo',
  CANCEL: 'Cancelar saldo',
};

function civil(value: string) {
  try {
    return parseCivil(value);
  } catch {
    return null;
  }
}
function cents(value: string) {
  const parsed = moneyInput.safeParse(value || '0');
  return parsed.success ? parsed.data : null;
}

export function DebtAgreementEditor({
  source,
  names,
  debtHref,
  previewAction,
  recordAction,
}: {
  source: DebtAgreement;
  names: [string, string];
  debtHref: string;
  previewAction: (payload: DebtAgreementPayload) => Promise<CommandResult<DebtAgreementPreview>>;
  recordAction: (command: Command) => Promise<CommandResult<{ id: string }>>;
}) {
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(initial);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const receiptHeading = useRef<HTMLParagraphElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const locked = review?.state === 'unconfirmed';
  const disabled = !hydrated || pending || locked;

  useEffect(() => {
    if (issue) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => receiptHeading.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);
  function change<K extends keyof Draft>(field: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
    setIssue(null);
    setReview(null);
    setMessage('');
  }
  function reject(field: Issue['field'], detail: string) {
    setIssue({ field, message: detail });
    return false;
  }
  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (locked) return true;
    if (conflict) {
      refresh.current?.focus();
      return false;
    }
    if (source.openCents === '0') return false;
    setReview(null);
    setMessage('');
    if (!draft.action) return reject('action', 'Escolha uma ação para o acordo.');
    const adjustmentDate = civil(draft.adjustmentDate);
    if (!adjustmentDate)
      return reject('adjustmentDate', 'Informe a data do ajuste no formato dd/MM/aaaa.');
    const reason = purchaseFields.shape.reason.safeParse(draft.reason);
    if (!reason.success)
      return reject('reason', 'Informe uma justificativa de 3 a 500 caracteres.');
    const base = { debtId: source.id, debtVersion: source.version, adjustmentDate };
    let input: DebtAgreementPayload;
    if (draft.action === 'RENEGOTIATE') {
      const firstDueDate = civil(draft.firstDueDate);
      if (!firstDueDate)
        return reject('firstDueDate', 'Informe o novo vencimento no formato dd/MM/aaaa.');
      if (firstDueDate < adjustmentDate)
        return reject('firstDueDate', 'O primeiro vencimento deve ser no dia do ajuste ou depois.');
      const installmentCount = Number(draft.installmentCount);
      if (
        !/^[0-9]{1,3}$/.test(draft.installmentCount) ||
        installmentCount < 1 ||
        installmentCount > MAX_LOAN_INSTALLMENTS
      )
        return reject(
          'installmentCount',
          `Informe um número inteiro de 1 a ${MAX_LOAN_INSTALLMENTS} parcelas.`,
        );
      const chargesCents = cents(draft.chargesCents);
      const discountCents = cents(draft.discountCents);
      if (chargesCents === null) return reject('chargesCents', 'Informe um acréscimo válido.');
      if (discountCents === null) return reject('discountCents', 'Informe um desconto válido.');
      const nextOpen = BigInt(source.openCents) + BigInt(chargesCents) - BigInt(discountCents);
      if (nextOpen <= 0n)
        return reject(
          'discountCents',
          'O novo saldo deve ser positivo. Para encerrar por perdão, escolha essa ação.',
        );
      if (nextOpen < BigInt(installmentCount))
        return reject(
          'installmentCount',
          'O novo saldo precisa ter pelo menos um centavo por parcela.',
        );
      input = {
        ...base,
        action: draft.action,
        firstDueDate,
        installmentCount,
        chargesCents,
        discountCents,
      };
    } else input = { ...base, action: draft.action };
    const parsed = debtAgreementPayloadSchema.safeParse(input);
    if (!parsed.success) {
      setMessage('Revise os dados do acordo.');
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
      if (result.data.members.some((id, index) => id !== source.members[index])) {
        setMessage('Atualize os integrantes antes de revisar o acordo.');
        return false;
      }
      setReview({
        command: {
          payload: parsed.data,
          preview: result.data,
          version: source.version,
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
      (!locked && review.command.version !== source.version)
    )
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    sending.current = true;
    setPending(true);
    try {
      const result = await recordAction(review.command);
      if (result.ok) setReceipt(review.command.preview.paidCents);
      else if (isConclusiveWriteFailure(result.code)) {
        setReview({ ...review, state: 'stale' });
        setConflict(result.code === 'VERSION_CONFLICT');
      } else {
        setReview({ ...review, state: 'unconfirmed' });
        return { ok: false as const, message: unknown };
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
  function field(key: keyof Draft) {
    const id = 'agreement-' + key;
    const error = issue?.field === key ? issue.message : undefined;
    return {
      id,
      error,
      aria: { 'aria-invalid': !!error, 'aria-describedby': error ? id + '-error' : undefined },
    };
  }
  function input(key: Exclude<keyof Draft, 'action'>) {
    const { id, error } = field(key);
    return {
      id,
      error,
      value: draft[key],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(key, event.target.value),
    };
  }
  const action = field('action');
  const reason = field('reason');
  const count = field('installmentCount');
  return (
    <ContentPanel title="Alterar acordo">
      {receipt ? (
        <div className="stack">
          <p ref={receiptHeading} role="status" tabIndex={-1}>
            Acordo registrado.
          </p>
          <dl className="summary-grid">
            <AgreementRegisteredPayments cents={receipt} />
          </dl>
          <Button asChild variant="outline" className="justify-self-start">
            <PrivateLink href={debtHref}>Ver dívida</PrivateLink>
          </Button>
        </div>
      ) : hidden ? (
        <p role="status">Mostre os valores para alterar o acordo. Seu rascunho foi preservado.</p>
      ) : source.openCents === '0' && !locked ? (
        <p role="status">Nenhum saldo em aberto para alterar.</p>
      ) : (
        <div className="stack">
          <h3 className="wrap-anywhere">{source.description}</h3>
          <dl className="summary-grid">
            <div>
              <dt>Saldo em aberto</dt>
              <dd>
                <MoneyValue cents={source.openCents} />
              </dd>
            </div>
            <AgreementRegisteredPayments cents={source.paidCents} />
            {source.nextDueDate && (
              <div>
                <dt>Próximo vencimento</dt>
                <dd>{formatCivil(source.nextDueDate)}</dd>
              </div>
            )}
          </dl>
          <form
            ref={form}
            className="form-fields max-w-2xl"
            method="post"
            noValidate
            onSubmit={(event) => event.preventDefault()}
          >
            <fieldset className="form-fields min-w-0" disabled={disabled}>
              <div className="field">
                <label htmlFor={action.id}>Ação do acordo</label>
                <select
                  id={action.id}
                  {...action.aria}
                  value={draft.action}
                  onChange={(event) => change('action', event.target.value as Draft['action'])}
                >
                  <option value="">Escolha uma ação</option>
                  {Object.entries(choices).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                {action.error && (
                  <p role="alert" id={action.id + '-error'}>
                    {action.error}
                  </p>
                )}
              </div>
              <CivilDateField {...input('adjustmentDate')} label="Data do ajuste" />
              {draft.action === 'RENEGOTIATE' && (
                <>
                  <CivilDateField
                    {...input('firstDueDate')}
                    label="Primeiro vencimento do novo acordo"
                  />
                  <div className="field">
                    <label htmlFor={count.id}>Número de parcelas</label>
                    <input
                      id={count.id}
                      {...count.aria}
                      type="number"
                      min={1}
                      max={MAX_LOAN_INSTALLMENTS}
                      value={draft.installmentCount}
                      onChange={(event) => change('installmentCount', event.target.value)}
                    />
                    {count.error && (
                      <p role="alert" id={count.id + '-error'}>
                        {count.error}
                      </p>
                    )}
                  </div>
                  <MoneyField
                    {...input('chargesCents')}
                    label="Acréscimo do acordo"
                    placeholder="Opcional"
                  />
                  <MoneyField
                    {...input('discountCents')}
                    label="Desconto do acordo"
                    placeholder="Opcional"
                  />
                </>
              )}
              <div className="field">
                <label htmlFor={reason.id}>Justificativa</label>
                <input
                  id={reason.id}
                  {...reason.aria}
                  maxLength={500}
                  value={draft.reason}
                  onChange={(event) => change('reason', event.target.value)}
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
                Atualizar dados do acordo
              </Button>
            )}
            {pending && <p role="status">Conferindo o acordo…</p>}
            <fieldset className="form-actions min-w-0" disabled={!hydrated || pending}>
              <FinancialConfirmation
                triggerLabel="Prévia do acordo"
                title="Confirmar alteração do acordo"
                beforeOpen={beforeOpen}
                onConfirm={confirm}
              >
                {review && <DebtAgreementImpact preview={review.command.preview} names={names} />}
              </FinancialConfirmation>
            </fieldset>
          </form>
        </div>
      )}
    </ContentPanel>
  );
}
