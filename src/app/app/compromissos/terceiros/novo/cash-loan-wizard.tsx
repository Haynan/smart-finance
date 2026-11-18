'use client';

import { useContext, useEffect, useRef, useState, type ComponentProps } from 'react';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { CivilDateField, MoneyField, MoneyValue, PeriodField } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { PrivateLink } from '@/components/private-link';
import { responsibilityLabels } from '@/components/purchase-summary';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import {
  MAX_LOAN_INSTALLMENTS,
  type CashLoanPayload,
  type CashLoanPreview,
  type CashLoanReceiptOption,
} from '@/domain/cash-loans';
import { formatCivil, formatPeriod, parsePeriod } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import { isConclusiveWriteFailure } from '@/domain/write-attempt';
import type { CommandResult } from '@/server/commands/result';
import type { CashLoanReceiptPage } from '../actions';
import { CashLoanSchedule, CashLoanTerms, cashLoanRoute } from '../cash-loan-summary';
import { initialDraft, validateDraft, type DraftIssue, type LoanDraft } from './cash-loan-draft';

type Person = { id: string; name: string };
type Command = {
  payload: CashLoanPayload;
  preview: CashLoanPreview;
  version: 0;
  key: string;
  reason: string;
};
type Review = { command: Command; outcome: 'ready' | 'unconfirmed' | 'stale' };
const unknown = 'Resultado não confirmado. Tente novamente com esta prévia.';
const steps = ['Credor e recebimento', 'Valores e parcelas', 'Responsabilidade e revisão'];
type TextKey = Exclude<keyof LoanDraft, 'origin' | 'received' | 'confirmCash' | 'responsibility'>;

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
      {error && (
        <p id={id + '-error'} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function CashLoanWizard({
  creditors,
  members,
  shell,
  previewAction,
  createAction,
  readReceiptsAction,
}: {
  creditors: Person[];
  members: readonly [Person, Person];
  shell: string;
  previewAction: (payload: CashLoanPayload) => Promise<CommandResult<CashLoanPreview>>;
  createAction: (request: Command) => Promise<CommandResult<{ id: string }>>;
  readReceiptsAction: (input: {
    period: string;
    page: number;
  }) => Promise<CommandResult<CashLoanReceiptPage>>;
}) {
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [draft, setDraft] = useState<LoanDraft>(() => ({
    ...initialDraft,
    creditor: creditors.length ? '' : 'NEW',
  }));
  const [step, setStep] = useState(0);
  const [issue, setIssue] = useState<DraftIssue | null>(null);
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [month, setMonth] = useState(() => {
    const period = new URLSearchParams(shell).get('periodo');
    return period ? formatPeriod(period) : '';
  });
  const [found, setFound] = useState<{ period: string; page: CashLoanReceiptPage } | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [looking, setLooking] = useState(false);
  const searching = useRef(false);
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const receiptHeading = useRef<HTMLParagraphElement>(null);
  const advanced = useRef(false);
  const lookupField = useRef<HTMLInputElement>(null);
  const locked = review?.outcome === 'unconfirmed';
  const opening = draft.origin === 'OPENING';
  const names: [string, string] = [members[0].name, members[1].name];

  useEffect(() => {
    if (advanced.current) heading.current?.focus();
    advanced.current = false;
  }, [step]);
  useEffect(() => {
    if (!issue) return;
    if (issue.field === 'received') {
      const firstReceipt = form.current?.querySelector<HTMLInputElement>(
        'input[name="loan-receipt"]',
      );
      if (firstReceipt) {
        firstReceipt.focus();
        return;
      }
    }
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (!receipt) return;
    const frame = requestAnimationFrame(() => receiptHeading.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [receipt]);

  function change<K extends keyof LoanDraft>(field: K, value: LoanDraft[K]) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setIssue(null);
    setMessage('');
    setReview(null);
  }
  function move(next: number) {
    advanced.current = true;
    setStep(next);
    setIssue(null);
    setMessage('');
    setReview(null);
  }
  function choose(row: CashLoanReceiptOption) {
    const value = formatBRL(row.cents).replace(/^R\$\s*/, '');
    setDraft((previous) => ({
      ...previous,
      received: row,
      confirmCash: false,
      principal: value,
      charges: '0,00',
      total: value,
      discount: '',
      discountReason: '',
    }));
    setIssue(null);
    setMessage('');
    setReview(null);
  }
  function chooseOrigin(origin: LoanDraft['origin']) {
    setDraft((previous) => ({
      ...previous,
      origin,
      received: null,
      confirmCash: false,
      principal: '',
      charges: '',
      total: '',
      discount: '',
      discountReason: '',
    }));
    setIssue(null);
    setLookupError('');
  }
  async function search(page: number) {
    if (hidden || searching.current || sending.current) return;
    let period: string;
    try {
      period = `${parsePeriod(month)}-01`;
    } catch {
      setLookupError('Informe a competência do recebimento no formato MM/aaaa.');
      lookupField.current?.focus();
      return;
    }
    searching.current = true;
    setLooking(true);
    setIssue(null);
    setLookupError('');
    try {
      const result = await readReceiptsAction({ period, page });
      if (!result.ok) {
        setLookupError(result.message);
        return;
      }
      setFound({ period, page: result.data });
      const refreshed = result.data.rows.find(({ id }) => id === draft.received?.id);
      if (refreshed && refreshed.version !== draft.received?.version) {
        setDraft((previous) => ({ ...previous, received: null, confirmCash: false }));
        setLookupError('A entrada mudou. Selecione novamente antes de continuar.');
      }
    } catch {
      setLookupError('Não foi possível consultar as entradas. Tente novamente.');
    } finally {
      setLooking(false);
      searching.current = false;
    }
  }
  function advance() {
    const checked = validateDraft(draft, step);
    if (!checked.ok) {
      setIssue(checked);
      return;
    }
    move(step + 1);
  }

  async function beforeOpen() {
    if (!hydrated || hidden || sending.current) return false;
    if (locked) return true;
    const parsed = validateDraft(draft, step);
    if (!parsed.ok) {
      setIssue(parsed);
      return false;
    }
    if (!parsed.payload || !parsed.reason) return false;
    const { payload, reason } = parsed;
    setReview(null);
    setMessage('');
    sending.current = true;
    setPending(true);
    try {
      const result = await previewAction(payload);
      if (!result.ok) {
        setMessage(result.message);
        return false;
      }
      if (result.data.approval.members.some((id, index) => id !== members[index].id)) {
        setMessage('Atualize os integrantes antes de revisar o empréstimo.');
        return false;
      }
      setReview({
        command: { payload, preview: result.data, version: 0, reason, key: crypto.randomUUID() },
        outcome: 'ready',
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
    if (hidden || !review || sending.current || review.outcome === 'stale')
      return { ok: false as const, message: 'Feche a confirmação e consulte uma nova prévia.' };
    sending.current = true;
    setPending(true);
    try {
      const result = await createAction(review.command);
      if (result.ok) setReceipt(result.data.id);
      else if (isConclusiveWriteFailure(result.code)) setReview({ ...review, outcome: 'stale' });
      else {
        setReview({ ...review, outcome: 'unconfirmed' });
        return { ok: false as const, message: unknown };
      }
      return result;
    } catch {
      setReview({ ...review, outcome: 'unconfirmed' });
      return { ok: false as const, message: unknown };
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  const fieldError = (field: keyof LoanDraft) =>
    issue?.field === field ? issue.message : undefined;
  const input = (field: TextKey) => ({
    id: 'loan-' + field,
    value: draft[field],
    error: fieldError(field),
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(field, event.target.value),
  });
  const money = (field: Parameters<typeof input>[0], label: string) => (
    <MoneyField {...input(field)} label={label} />
  );
  const validFound = found && formatPeriod(found.period.slice(0, 7)) === month ? found.page : null;

  if (receipt)
    return (
      <div className="form-panel stack max-w-2xl">
        <p ref={receiptHeading} tabIndex={-1} role="status">
          Empréstimo registrado.
        </p>
        <Button asChild className="justify-self-start">
          <PrivateLink href={`${cashLoanRoute}/${receipt}${shell ? '?' + shell : ''}`}>
            Ver empréstimo
          </PrivateLink>
        </Button>
      </div>
    );
  if (hidden)
    return (
      <p role="status">Mostre os valores para editar o empréstimo. Seu rascunho foi preservado.</p>
    );
  return (
    <form
      ref={form}
      className="form-panel stack max-w-2xl"
      method="post"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (step < 2 && !looking) advance();
      }}
    >
      <h2 ref={heading} tabIndex={-1}>
        {steps[step]}
      </h2>
      <fieldset
        className="form-fields min-w-0"
        disabled={!hydrated || pending || locked || looking}
      >
        {step === 0 && (
          <>
            <TextField {...input('description')} label="Descrição" maxLength={200} />
            <div className="field">
              <label htmlFor="loan-creditor">Credor</label>
              <select
                id="loan-creditor"
                value={draft.creditor}
                aria-invalid={!!fieldError('creditor')}
                aria-describedby={fieldError('creditor') ? 'loan-creditor-error' : undefined}
                onChange={(event) => change('creditor', event.target.value)}
              >
                <option value="">Escolher credor</option>
                <option value="NEW">Novo credor</option>
                {creditors.map(({ id, name }) => (
                  <option value={id} key={id}>
                    {name}
                  </option>
                ))}
              </select>
              {fieldError('creditor') && (
                <p id="loan-creditor-error" role="alert">
                  {fieldError('creditor')}
                </p>
              )}
            </div>
            {draft.creditor === 'NEW' && (
              <TextField {...input('creditorName')} label="Nome do credor" maxLength={120} />
            )}
            <CivilDateField {...input('contractDate')} label="Data do contrato" />
            <div className="field">
              <label htmlFor="loan-origin">Origem do empréstimo</label>
              <select
                id="loan-origin"
                value={draft.origin}
                onChange={(event) => chooseOrigin(event.target.value as LoanDraft['origin'])}
              >
                <option value="NEW">Recebimento novo</option>
                <option value="OPENING">Saldo anterior</option>
              </select>
            </div>
            {opening ? (
              <CivilDateField {...input('asOfDate')} label="Data de referência do saldo" />
            ) : (
              <div className="form-fields border-t pt-3">
                <PeriodField
                  ref={lookupField}
                  id="loan-receipt-period"
                  label="Competência do recebimento"
                  value={month}
                  error={
                    lookupError || (!validFound?.rows.length ? fieldError('received') : undefined)
                  }
                  onChange={(event) => {
                    setMonth(event.target.value);
                    setLookupError('');
                    setIssue(null);
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="justify-self-start"
                  onClick={() => void search(1)}
                >
                  Buscar entradas
                </Button>
                {validFound && (
                  <fieldset className="form-fields min-w-0">
                    <legend className="font-semibold">Entradas elegíveis</legend>
                    {!validFound.rows.length && (
                      <p role="status">Nenhuma entrada elegível nesta competência.</p>
                    )}
                    {validFound.rows.map((row) => (
                      <label
                        key={row.id}
                        className="flex min-h-11 min-w-0 items-start gap-2 rounded-md border px-3 py-2"
                      >
                        <input
                          className="mt-1 shrink-0"
                          type="radio"
                          name="loan-receipt"
                          aria-label={row.description}
                          aria-describedby={
                            fieldError('received') ? 'loan-receipt-error' : undefined
                          }
                          checked={
                            row.id === draft.received?.id && row.version === draft.received.version
                          }
                          onChange={() => choose(row)}
                        />
                        <span className="min-w-0 wrap-anywhere">
                          <strong>{row.description}</strong>
                          <br />
                          {formatCivil(row.civilDate)} · {row.accountName} ·{' '}
                          <MoneyValue cents={row.cents} />
                        </span>
                      </label>
                    ))}
                    {validFound.rows.length > 0 && fieldError('received') && (
                      <p role="alert" id="loan-receipt-error">
                        {fieldError('received')}
                      </p>
                    )}
                    {validFound.total > validFound.pageSize && (
                      <div className="page-actions" aria-label="Páginas de entradas">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={validFound.page === 1}
                          onClick={() => void search(validFound.page - 1)}
                        >
                          Página anterior
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={validFound.page * validFound.pageSize >= validFound.total}
                          onClick={() => void search(validFound.page + 1)}
                        >
                          Próxima página
                        </Button>
                      </div>
                    )}
                  </fieldset>
                )}
                {draft.received && (
                  <div className="stack">
                    <p className="wrap-anywhere">
                      Entrada escolhida · {draft.received.accountName} ·{' '}
                      {formatCivil(draft.received.civilDate)} ·{' '}
                      <MoneyValue cents={draft.received.cents} />
                    </p>
                    {draft.received.requiresCashConfirmation && (
                      <label className="flex min-h-11 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={draft.confirmCash}
                          aria-invalid={!!fieldError('confirmCash')}
                          aria-describedby={
                            fieldError('confirmCash') ? 'loan-cash-error' : undefined
                          }
                          onChange={(event) => change('confirmCash', event.target.checked)}
                        />
                        Confirmo o recebimento em espécie
                      </label>
                    )}
                    {fieldError('confirmCash') && (
                      <p role="alert" id="loan-cash-error">
                        {fieldError('confirmCash')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
        {step === 1 && (
          <>
            {opening ? (
              <>
                {money('balance', 'Saldo remanescente')}
                <details
                  className="disclosure"
                  open={
                    fieldError('remainingPrincipal') || fieldError('remainingCharges')
                      ? true
                      : undefined
                  }
                >
                  <summary>Composição do saldo</summary>
                  <div className="form-fields">
                    {money('remainingPrincipal', 'Principal remanescente')}
                    {money('remainingCharges', 'Encargos remanescentes')}
                  </div>
                </details>
                <TextField
                  {...input('priorPaidCount')}
                  label="Parcelas já pagas"
                  type="number"
                  min={0}
                  max={MAX_LOAN_INSTALLMENTS}
                />
                {money('priorPaidCents', 'Valor já pago')}
              </>
            ) : (
              <>
                {money('principal', 'Principal recebido')}
                {money('charges', 'Encargos manuais')}
                {money('total', 'Total a devolver')}
              </>
            )}
            <details
              className="disclosure"
              open={
                fieldError('discount') ||
                fieldError('discountReason') ||
                (opening &&
                  (fieldError('principal') || fieldError('charges') || fieldError('total')))
                  ? true
                  : undefined
              }
            >
              <summary>{opening ? 'Termos originais do contrato' : 'Desconto ou perdão'}</summary>
              <div className="form-fields">
                {opening && (
                  <>
                    {money('principal', 'Principal original')}
                    {money('charges', 'Encargos originais')}
                    {money('total', 'Total original a devolver')}
                  </>
                )}
                {money('discount', 'Valor do desconto ou perdão')}
                <TextField
                  {...input('discountReason')}
                  label="Justificativa do desconto ou perdão"
                  maxLength={500}
                />
              </div>
            </details>
            <CivilDateField
              {...input('firstDueDate')}
              label={opening ? 'Próximo vencimento' : 'Primeiro vencimento'}
            />
            <TextField
              {...input('installmentCount')}
              label={opening ? 'Parcelas restantes' : 'Número de parcelas'}
              type="number"
              min={1}
              max={MAX_LOAN_INSTALLMENTS}
            />
          </>
        )}
        {step === 2 && (
          <>
            <div className="field">
              <label htmlFor="loan-responsibility">Responsabilidade</label>
              <select
                id="loan-responsibility"
                value={draft.responsibility}
                onChange={(event) =>
                  change('responsibility', event.target.value as LoanDraft['responsibility'])
                }
              >
                {Object.entries(responsibilityLabels).map(([mode, label]) => (
                  <option key={mode} value={mode}>
                    {mode === 'PERSONAL_A' ? names[0] : mode === 'PERSONAL_B' ? names[1] : label}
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
                {money('shareA', `Valor de ${names[0]}`)}
                {money('shareB', `Valor de ${names[1]}`)}
              </>
            )}
            <TextField {...input('reason')} label="Justificativa" maxLength={500} />
          </>
        )}
      </fieldset>
      {message && <p role="alert">{message}</p>}
      {(pending || looking) && (
        <p role="status">{looking ? 'Buscando entradas…' : 'Conferindo o empréstimo…'}</p>
      )}
      <fieldset className="form-actions min-w-0" disabled={!hydrated || pending || looking}>
        {step > 0 && (
          <Button type="button" variant="outline" disabled={locked} onClick={() => move(step - 1)}>
            Voltar
          </Button>
        )}
        {step < 2 ? (
          <Button type="submit">Continuar</Button>
        ) : (
          <FinancialConfirmation
            triggerLabel="Prévia do empréstimo"
            title="Confirmar empréstimo"
            beforeOpen={beforeOpen}
            onConfirm={confirm}
          >
            {review && (
              <div className="stack">
                <CashLoanTerms
                  preview={review.command.preview}
                  names={names}
                  creditorName={
                    draft.creditor === 'NEW'
                      ? draft.creditorName
                      : (creditors.find(({ id }) => id === draft.creditor)?.name ?? '')
                  }
                />
                <CashLoanSchedule preview={review.command.preview} />
              </div>
            )}
          </FinancialConfirmation>
        )}
      </fieldset>
    </form>
  );
}
