'use client';

import { useContext, useEffect, useRef, useState, type ComponentProps } from 'react';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { CivilDateField, MoneyField } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { PrivateLink } from '@/components/private-link';
import { responsibilityLabels } from '@/components/purchase-summary';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { MAX_LOAN_INSTALLMENTS } from '@/domain/cash-loans';
import type { ThirdPartyCardPayload, ThirdPartyCardPreview } from '@/domain/third-party-card';
import { isConclusiveWriteFailure } from '@/domain/write-attempt';
import type { CommandResult } from '@/server/commands/result';
import { CardSchedule, CardTerms, thirdPartyCardRoute } from '../card-summary';
import {
  cardDraftDate,
  initialDraft,
  parseDraft,
  type CardDraft,
  type CardIssue,
} from './card-draft';

type Named = { id: string; name: string };
type Command = {
  payload: ThirdPartyCardPayload;
  preview: ThirdPartyCardPreview;
  version: 0;
  key: string;
  reason: string;
};
type Review = { command: Command; state: 'ready' | 'unconfirmed' | 'stale' };
const unknown = 'Resultado não confirmado. Tente novamente com esta prévia.';
const pastRepayment = 'O primeiro vencimento do reembolso está no passado.';

function FieldHint({ error, id }: { error?: string; id: string }) {
  return error ? (
    <p role="alert" id={id + '-error'}>
      {error}
    </p>
  ) : null;
}
function TextField({
  label,
  error,
  id,
  ...input
}: ComponentProps<'input'> & {
  id: string;
  label: string;
  error?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        id={id}
        aria-invalid={!!error}
        aria-describedby={error ? id + '-error' : undefined}
      />
      <FieldHint id={id} error={error} />
    </div>
  );
}

export function ThirdPartyCardEditor({
  creditors,
  members,
  categories,
  shell,
  civilToday,
  previewAction,
  createAction,
}: {
  creditors: Named[];
  members: readonly [Named, Named];
  categories: Named[];
  shell: string;
  civilToday: string;
  previewAction: (payload: ThirdPartyCardPayload) => Promise<CommandResult<ThirdPartyCardPreview>>;
  createAction: (request: Command) => Promise<CommandResult<{ id: string }>>;
}) {
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [draft, setDraft] = useState(() => ({
    ...initialDraft,
    creditor: creditors.length ? '' : 'NEW',
  }));
  const [copiesAcquisition, setCopies] = useState(true);
  const [issue, setIssue] = useState<CardIssue | null>(null);
  const [message, setMessage] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const receiptHeading = useRef<HTMLParagraphElement>(null);
  const sending = useRef(false);
  const locked = review?.state === 'unconfirmed';
  const names: [string, string] = [members[0].name, members[1].name];

  useEffect(() => {
    if (issue) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => receiptHeading.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  function change(values: Partial<CardDraft>) {
    setDraft((current) => ({ ...current, ...values }));
    setIssue(null);
    setReview(null);
    setMessage('');
  }
  function copy(checked: boolean) {
    setCopies(checked);
    change(
      checked
        ? {}
        : { repaymentDate: draft.acquisitionDate, repaymentCount: draft.acquisitionCount },
    );
  }
  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (locked) return true;
    setIssue(null);
    setMessage('');
    setReview(null);
    const parsed = parseDraft(draft, copiesAcquisition);
    if (!parsed.ok) {
      setIssue(parsed);
      return false;
    }
    sending.current = true;
    setPending(true);
    try {
      const result = await previewAction(parsed.payload);
      if (!result.ok) {
        setMessage(result.message);
        return false;
      }
      if (result.data.members.some((id, index) => id !== members[index].id)) {
        setMessage('Atualize os integrantes antes de revisar a compra.');
        return false;
      }
      setReview({
        command: {
          payload: parsed.payload,
          preview: result.data,
          version: 0,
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
    if (hidden || !review || sending.current || review.state === 'stale')
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    sending.current = true;
    setPending(true);
    try {
      const result = await createAction(review.command);
      if (result.ok) setReceipt(result.data.id);
      else if (isConclusiveWriteFailure(result.code)) setReview({ ...review, state: 'stale' });
      else {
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

  function field(key: keyof CardDraft) {
    return { id: 'third-card-' + key, error: issue?.field === key ? issue.message : undefined };
  }
  function input(key: Exclude<keyof CardDraft, 'responsibility'>) {
    return {
      ...field(key),
      value: draft[key],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
        change({ [key]: event.target.value }),
    };
  }
  function select(
    key: 'creditor' | 'categoryId',
    label: string,
    options: Named[],
    includeNew = false,
  ) {
    const { id, error } = field(key);
    return (
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <select
          id={id}
          value={draft[key]}
          aria-invalid={!!error}
          aria-describedby={error ? id + '-error' : undefined}
          onChange={(event) => change({ [key]: event.target.value })}
        >
          <option value="">Selecione</option>
          {includeNew && <option value="NEW">Novo titular</option>}
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
        <FieldHint id={id} error={error} />
      </div>
    );
  }
  const disabled = !hydrated || pending || locked;
  const repaymentDate = cardDraftDate(
    copiesAcquisition ? draft.acquisitionDate : draft.repaymentDate,
  );
  if (receipt)
    return (
      <div className="form-panel stack max-w-2xl">
        <p ref={receiptHeading} role="status" tabIndex={-1}>
          Compra registrada.
        </p>
        <Button asChild className="justify-self-start">
          <PrivateLink href={`${thirdPartyCardRoute}/${receipt}${shell ? '?' + shell : ''}`}>
            Ver compra
          </PrivateLink>
        </Button>
      </div>
    );
  if (hidden)
    return (
      <p role="status">Mostre os valores para editar a compra. Seu rascunho foi preservado.</p>
    );
  return (
    <form
      ref={form}
      className="form-panel stack max-w-2xl"
      method="post"
      noValidate
      onSubmit={(event) => event.preventDefault()}
    >
      <fieldset className="form-fields min-w-0" disabled={disabled}>
        <legend className="font-semibold">Dados da compra</legend>
        <TextField {...input('description')} label="Descrição" maxLength={200} />
        {select('creditor', 'Titular do cartão', creditors, true)}
        {draft.creditor === 'NEW' && (
          <TextField {...input('creditorName')} label="Nome do titular" maxLength={120} />
        )}
        {select('categoryId', 'Categoria de consumo', categories)}
        <CivilDateField {...input('acquiredOn')} label="Data da compra" />
        <MoneyField {...input('acquisitionCents')} label="Valor da compra" />
      </fieldset>
      <fieldset className="form-fields min-w-0" disabled={disabled}>
        <legend className="font-semibold">Calendário da compra</legend>
        <CivilDateField {...input('acquisitionDate')} label="Primeiro vencimento da compra" />
        <TextField
          {...input('acquisitionCount')}
          type="number"
          min={1}
          max={MAX_LOAN_INSTALLMENTS}
          label="Parcelas da compra"
        />
      </fieldset>
      <fieldset className="form-fields min-w-0" disabled={disabled}>
        <legend className="font-semibold">Calendário do reembolso</legend>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={copiesAcquisition}
            onChange={(event) => copy(event.target.checked)}
          />
          Usar o calendário da compra
        </label>
        <CivilDateField
          {...input('repaymentDate')}
          value={copiesAcquisition ? draft.acquisitionDate : draft.repaymentDate}
          readOnly={copiesAcquisition}
          label="Primeiro vencimento do reembolso"
        />
        {repaymentDate && repaymentDate < civilToday && <p>{pastRepayment}</p>}
        <TextField
          {...input('repaymentCount')}
          value={copiesAcquisition ? draft.acquisitionCount : draft.repaymentCount}
          readOnly={copiesAcquisition}
          type="number"
          min={1}
          max={MAX_LOAN_INSTALLMENTS}
          label="Parcelas do reembolso"
        />
        <MoneyField
          {...input('chargesCents')}
          label="Encargos do reembolso"
          placeholder="Opcional"
        />
      </fieldset>
      <fieldset className="form-fields min-w-0" disabled={disabled}>
        <legend className="font-semibold">Rateio e confirmação</legend>
        <div className="field">
          <label htmlFor="third-card-responsibility">Responsabilidade</label>
          <select
            id="third-card-responsibility"
            value={draft.responsibility}
            onChange={(event) =>
              change({
                responsibility: event.target.value as CardDraft['responsibility'],
                shareA: '',
                shareB: '',
              })
            }
          >
            {Object.entries(responsibilityLabels).map(([mode, label]) => (
              <option key={mode} value={mode}>
                {mode === 'PERSONAL_A'
                  ? `Integral de ${names[0]}`
                  : mode === 'PERSONAL_B'
                    ? `Integral de ${names[1]}`
                    : label}
              </option>
            ))}
          </select>
        </div>
        {draft.responsibility === 'CUSTOM_PERCENT' && (
          <>
            <TextField
              {...input('shareA')}
              label={`Percentual de ${names[0]}`}
              inputMode="decimal"
              maxLength={6}
            />
            <TextField
              {...input('shareB')}
              label={`Percentual de ${names[1]}`}
              inputMode="decimal"
              maxLength={6}
            />
          </>
        )}
        {draft.responsibility === 'CUSTOM_AMOUNT' && (
          <>
            <MoneyField {...input('shareA')} label={`Valor da compra de ${names[0]}`} />
            <MoneyField {...input('shareB')} label={`Valor da compra de ${names[1]}`} />
          </>
        )}
        <TextField {...input('reason')} label="Justificativa" maxLength={500} />
      </fieldset>
      {message && <p role="alert">{message}</p>}
      {pending && <p role="status">Conferindo a compra…</p>}
      <fieldset className="form-actions min-w-0" disabled={!hydrated || pending}>
        <FinancialConfirmation
          triggerLabel="Prévia da compra"
          title="Confirmar compra no cartão de terceiro"
          beforeOpen={beforeOpen}
          onConfirm={confirm}
        >
          {review && (
            <div className="stack">
              <CardTerms
                preview={review.command.preview}
                creditorName={
                  draft.creditor === 'NEW'
                    ? draft.creditorName
                    : (creditors.find(({ id }) => id === draft.creditor)?.name ?? '')
                }
                categoryName={categories.find(({ id }) => id === draft.categoryId)?.name ?? ''}
              />
              <CardSchedule
                kind="acquisition"
                plan={review.command.preview.acquisition}
                names={names}
              />
              {review.command.preview.repayment.firstDueDate < civilToday && <p>{pastRepayment}</p>}
              <CardSchedule
                kind="repayment"
                plan={review.command.preview.repayment}
                names={names}
              />
            </div>
          )}
        </FinancialConfirmation>
      </fieldset>
    </form>
  );
}
