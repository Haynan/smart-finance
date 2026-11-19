'use client';

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { CivilDateField, MoneyField, MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import type {
  CardBillPaymentCommand,
  CardBillPaymentPayload,
  CardBillPaymentPreview,
} from '@/domain/money/card-bill-payments';
import { paymentFields, reversalFields } from '@/domain/payment-fields';
import { moneyInput } from '@/domain/purchase-fields';
import { isConclusiveWriteFailure } from '@/domain/write-attempt';
import type { CommandResult } from '@/server/commands/result';

type Pair = [string, string];
export type CardBillPaymentOrigin = {
  transferId: string;
  transferVersion: number;
  transactionId: string | null;
  description: string;
  amountCents: string | null;
  paidOn: string | null;
  confirmable: boolean;
  accountType?: 'BANK' | 'CASH';
};
export type CardBillPaymentTarget = {
  itemId: string | null;
  description: string;
  openCents: string | null;
  classified?: boolean;
};
export type EditableCardBillPayment = {
  id: string;
  version: number;
  status: 'CONFIRMED' | 'PROVISIONAL' | 'REVERSED';
  transferId: string;
  transferVersion: number;
  transactionId: string;
  description: string;
  paidOn: string;
  postingDate: string;
  amountCents: string;
  contributions: Pair;
  borrowedContributions?: Pair;
  pendingTargets: { itemId: string | null; cents: string; eligible: boolean }[];
};
export type CardBillPaymentEditorProps = {
  bill: { id: string; version: number; openCents: string | null; proportionalAvailable?: boolean };
  origins: CardBillPaymentOrigin[];
  targets: CardBillPaymentTarget[];
  pendingPayments: EditableCardBillPayment[];
  names: Pair;
  query: string;
  previewAction: (
    payload: CardBillPaymentPayload,
  ) => Promise<CommandResult<CardBillPaymentPreview>>;
  saveAction: (request: CardBillPaymentCommand) => Promise<CommandResult<{ id: string }>>;
};

const gapKey = 'gap';
const originLabels = {
  CONFIRMED: 'Revisar pendência',
  PROVISIONAL: 'Confirmar relato provisório',
  REVERSED: 'Reaplicar pagamento revertido',
};
const pendingLabels = {
  UNCLASSIFIED: 'Classificação pendente',
  COVERAGE_GAP: 'Diferença de cobertura',
  UNKNOWN_BRL: 'Conversão em reais ausente',
  ADJUSTMENT: 'Ajuste pendente',
};
type TargetDraft = { key: string; choice: string; value: string };
type Draft = {
  paymentId: string;
  transferId: string;
  postingDate: string;
  contributions: Pair;
  borrowedDraft: string;
  confirmed: boolean;
  mode: CardBillPaymentPayload['distribution']['mode'];
  targets: TargetDraft[];
  reason: string;
};
type Review = {
  command: CardBillPaymentCommand;
  origin: string;
  targets: Record<string, string>;
  names: Pair;
};
type Receipt = { id: string; version: number; correlationId: string; reviewed: boolean };
const blankTarget = (key: string): TargetDraft => ({ key, choice: '', value: '' });
const moneyText = (value: string) => formatBRL(value).replace(/^R\$\s*/, '');
const sumPair = ([a, b]: Pair) => BigInt(a) + BigInt(b);
const targetKey = (itemId: string | null) => itemId ?? gapKey;

function PaymentPreview({ review, query }: { review: Review; query: string }) {
  const {
    command: { preview, reason },
    names,
    origin,
    targets,
  } = review;
  const amend = preview.operation === 'REVIEW_PENDING';
  const targetLabel = (itemId: string | null) =>
    targets[targetKey(itemId)] ?? (itemId === null ? 'Diferença de cobertura' : 'Item da fatura');
  const previous = preview.allocations.reduce((total, row) => total + sumPair(row.preserved), 0n);
  const current = sumPair(preview.appliedContributions);
  const funding = preview.funding;
  return (
    <div className="stack">
      <p>
        {preview.confirmed ? 'Pagamento confirmado' : 'Relato provisório'} ·{' '}
        <MoneyValue cents={preview.amountCents} />
      </p>
      {!preview.confirmed && <p>Reserva provisória. O acerto confirmado permanece igual.</p>}
      {amend && <p>Mesmo pagamento. A revisão aplica apenas a pendência selecionada.</p>}
      {preview.contextBefore && preview.contextBefore.billId !== preview.billId && (
        <p>
          Reaplicação nesta fatura.{' '}
          <PrivateLink href={`/app/contas/faturas/${preview.contextBefore.billId}?${query}`}>
            Conferir fatura anterior
          </PrivateLink>
        </p>
      )}
      {preview.contextBefore && preview.contextBefore.transferId !== preview.transferId && (
        <p>A transferência selecionada será usada com a mesma saída.</p>
      )}
      <p className="break-words">
        <PrivateLink href={`/app/lancamentos/${preview.transactionId}?${query}`}>
          {origin}
        </PrivateLink>{' '}
        · Caixa {formatCivil(preview.paidOn)} · Acerto {formatCivil(preview.postingDate)}
      </p>
      <p>
        Competência do acerto {formatPeriod(preview.postingDate.slice(0, 7))} ·{' '}
        {preview.evidence.accountType === 'CASH'
          ? 'Saída em espécie'
          : preview.evidence.confirmable
            ? 'Saída bancária com evidência'
            : 'Evidência bancária pendente'}
      </p>
      <p>
        {preview.incomingId ? (
          <PrivateLink href={`/app/lancamentos/${preview.incomingId}?${query}`}>
            Ver a entrada no cartão
          </PrivateLink>
        ) : (
          'Entrada no cartão ainda sem vínculo.'
        )}{' '}
        O pagamento não adiciona consumo.
      </p>
      <dl className="summary-grid">
        {[
          { title: 'Fatura antes', balance: preview.before },
          { title: 'Fatura depois', balance: preview.after },
        ].map(({ title, balance }) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>
              Pago <MoneyValue cents={balance.paidCents} />
            </dd>
            <dd>
              Reservado <MoneyValue cents={balance.reservedCents} />
            </dd>
            <dd>
              Saldo <MoneyValue cents={balance.openCents} />
            </dd>
          </div>
        ))}
      </dl>
      <dl className="summary-grid">
        {names.map((name, index) => (
          <div key={index}>
            <dt className="break-words">{name}</dt>
            <dd>
              {funding ? 'Contribuição no movimento' : 'Contribuição própria'}{' '}
              <MoneyValue cents={preview.contributions[index]} />
            </dd>
            <dd>
              {funding ? 'Contribuição própria aplicada' : 'Contribuição aplicada'}{' '}
              <MoneyValue
                cents={(
                  BigInt(preview.appliedContributions[index]) -
                  BigInt(funding?.contributions[index] ?? '0')
                ).toString()}
              />
            </dd>
            {funding && (
              <dd>
                Parte financiada usada <MoneyValue cents={funding.contributions[index]} />
              </dd>
            )}
            <dd>
              Contribuição pendente <MoneyValue cents={preview.pendingContributions[index]} />
            </dd>
            <dd>
              {funding ? 'Responsabilidade com recursos próprios' : 'Responsabilidade financiada'}{' '}
              <MoneyValue
                cents={(
                  BigInt(preview.responsibility[index]) -
                  BigInt(funding?.responsibility[index] ?? '0')
                ).toString()}
              />
            </dd>
            <dd>
              {preview.confirmed ? 'Crédito' : 'Crédito provisório'}{' '}
              <MoneyValue cents={preview.credits[index]} />
            </dd>
          </div>
        ))}
      </dl>
      {amend && (
        <p>
          Financiamento antes <MoneyValue cents={previous.toString()} /> · Financiamento depois{' '}
          <MoneyValue cents={current.toString()} /> · Incremento{' '}
          <MoneyValue cents={(current - previous).toString()} />
        </p>
      )}
      {preview.allocations.length > 0 && (
        <details className="disclosure">
          <summary>Alocações em compras classificadas ({preview.allocations.length})</summary>
          <ul className="grid gap-2">
            {preview.allocations.map((row) => (
              <li key={row.itemId} className="border-t py-2">
                <p className="break-words">
                  {targetLabel(row.itemId)} · <MoneyValue cents={row.cents} />
                </p>
                {amend && (
                  <p>
                    Preservado <MoneyValue cents={sumPair(row.preserved).toString()} /> ·
                    Acrescentado <MoneyValue cents={sumPair(row.additional).toString()} />
                  </p>
                )}
                <p className="break-words">
                  {names[0]} <MoneyValue cents={row.financed[0]} /> · {names[1]}{' '}
                  <MoneyValue cents={row.financed[1]} />
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {preview.pendingTargets.length > 0 && (
        <details className="disclosure">
          <summary>Valores pendentes por alvo ({preview.pendingTargets.length})</summary>
          <ul className="grid gap-2">
            {preview.pendingTargets.map((row) => (
              <li key={targetKey(row.itemId)} className="border-t py-2">
                <p className="break-words">
                  {targetLabel(row.itemId)} · <MoneyValue cents={row.cents} />
                </p>
                <p>{pendingLabels[row.reason]}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="break-words">Motivo: {reason}</p>
    </div>
  );
}

export function CardBillPaymentEditor({
  bill,
  origins,
  targets,
  pendingPayments,
  names,
  query,
  previewAction,
  saveAction,
}: CardBillPaymentEditorProps) {
  const formId = useId();
  const hidden = useContext(HiddenValues);
  const [draft, setDraft] = useState<Draft>({
    paymentId: '',
    transferId: '',
    postingDate: '',
    contributions: ['', ''],
    borrowedDraft: '',
    confirmed: false,
    mode: 'PROPORTIONAL',
    targets: [blankTarget('first')],
    reason: '',
  });
  const [review, setReview] = useState<Review | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const sending = useRef(false);
  const receiptNode = useRef<HTMLParagraphElement>(null);
  const payment = pendingPayments.find((row) => row.id === draft.paymentId);
  const amend = payment?.status === 'CONFIRMED';
  const parsedContributions = paymentFields.shape.contributions.safeParse(draft.contributions);
  const showBorrowed = amend
    ? payment.contributions.every((cents) => cents !== '0')
    : parsedContributions.success && parsedContributions.data.every((cents) => cents !== '0');
  const proportionalAvailable =
    !amend && bill.openCents !== null && bill.proportionalAvailable !== false;
  const mode = proportionalAvailable ? draft.mode : 'EXPLICIT';
  const choices = origins.filter((origin) =>
    payment
      ? origin.transactionId === payment.transactionId &&
        (payment.status === 'REVERSED' || origin.transferId === payment.transferId)
      : !origin.transactionId ||
        !pendingPayments.some((row) => row.transactionId === origin.transactionId),
  );
  if (amend && !choices.length) choices.push({ ...payment, confirmable: true });
  const origin = choices.find((row) => row.transferId === draft.transferId);
  const reserved = payment?.pendingTargets ?? [];
  const gap = reserved.find((row) => row.itemId === null);
  const eligible = new Set(reserved.filter((row) => row.eligible).map((row) => row.itemId));
  const availableTargets = amend
    ? targets.filter(
        (target) =>
          target.itemId !== null && (eligible.has(target.itemId) || (gap && target.classified)),
      )
    : targets;

  useEffect(() => {
    if (!receipt || hidden) return;
    // Deixa o diálogo devolver o foco antes de focar o recibo.
    const timer = setTimeout(() => receiptNode.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [hidden, receipt]);

  function edit(values: Partial<Draft>) {
    setDraft((draft) => ({ ...draft, ...values }));
    setReview(null);
    setError(null);
  }

  function invalid(field: string, message: string) {
    setError({ field, message });
    document.getElementById(`${formId}-${field}`)?.focus();
    return false;
  }

  async function prepare() {
    if (sending.current || hidden || receipt) return false;
    if (uncertain) return review !== null;
    setReview(null);
    setError(null);
    if (draft.paymentId && !payment)
      return invalid('payment', 'O pagamento selecionado mudou. Selecione a operação novamente.');
    if (!origin?.transactionId || origin.paidOn === null || origin.amountCents === null)
      return invalid('origin', 'Selecione uma saída de banco ou de caixa para este pagamento.');
    const confirmed = amend || (origin.confirmable && draft.confirmed);
    if (payment?.status === 'PROVISIONAL' && !confirmed)
      return invalid('confirmed', 'Confirme o desembolso com evidência para concluir a revisão.');
    const date = reversalFields.shape.date.safeParse(draft.postingDate);
    if (!date.success) return invalid('posting', date.error.issues[0].message);
    if (!parsedContributions.success) {
      const { message, path } = parsedContributions.error.issues[0];
      return invalid(`contribution-${path[0] === 1 ? 1 : 0}`, message);
    }
    const contributions = amend ? payment.contributions : parsedContributions.data;
    if (sumPair(contributions) !== BigInt(origin.amountCents))
      return invalid('contribution-0', 'As contribuições precisam somar o valor do pagamento.');
    const borrowed =
      showBorrowed && draft.borrowedDraft.trim() ? moneyInput.safeParse(draft.borrowedDraft) : null;
    if (borrowed && !borrowed.success)
      return invalid('borrowed-a', borrowed.error.issues[0].message);
    if (borrowed && BigInt(borrowed.data) > BigInt(contributions[0]))
      return invalid('borrowed-a', `A parte financiada supera a contribuição de ${names[0]}.`);
    const reason = reversalFields.shape.reason.safeParse(draft.reason);
    if (!reason.success) return invalid('reason', reason.error.issues[0].message);
    const distribution: CardBillPaymentPayload['distribution'] = { mode, targets: [] };
    if (mode === 'EXPLICIT') {
      const chosen = new Set<string>();
      let sum = 0n;
      for (const row of draft.targets) {
        const target = availableTargets.find(
          (candidate) => targetKey(candidate.itemId) === row.choice,
        );
        if (!target || chosen.has(row.choice))
          return invalid(`target-${row.key}`, 'Selecione um alvo diferente para cada alocação.');
        const amount = moneyInput.safeParse(row.value);
        if (!amount.success || amount.data === '0')
          return invalid(`value-${row.key}`, 'Informe um valor maior que zero.');
        chosen.add(row.choice);
        sum += BigInt(amount.data);
        distribution.targets.push({ itemId: target.itemId, cents: amount.data });
      }
      const pending = reserved.reduce((total, row) => total + BigInt(row.cents), 0n);
      if (!amend && sum !== BigInt(origin.amountCents))
        return invalid('distribution', 'As alocações precisam somar o valor do pagamento.');
      if (amend && sum > pending)
        return invalid('distribution', 'As alocações excedem o valor pendente deste pagamento.');
    }
    const payload: CardBillPaymentPayload = {
      operation: amend ? 'REVIEW_PENDING' : 'RECORD',
      billId: bill.id,
      billVersion: bill.version,
      transferId: origin.transferId,
      transferVersion: origin.transferVersion,
      paymentId: payment?.id ?? null,
      paymentVersion: payment?.version ?? 0,
      postingDate: date.data,
      confirmed,
      contributions,
      ...(borrowed?.success && { borrowedContributionA: borrowed.data }),
      distribution,
    };
    sending.current = true;
    setBusy(true);
    try {
      const result = await previewAction(payload);
      if (!result.ok) {
        setError({ field: '', message: result.message });
        return false;
      }
      setReview({
        command: {
          payload,
          preview: result.data,
          expectedVersion: payload.paymentVersion,
          idempotencyKey: crypto.randomUUID(),
          reason: reason.data,
        },
        origin: origin.description,
        names,
        targets: Object.fromEntries(
          targets.map((target) => [targetKey(target.itemId), target.description]),
        ),
      });
      return true;
    } catch {
      setError({
        field: '',
        message: 'Não foi possível conferir o pagamento. Seus campos foram preservados.',
      });
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (!review || sending.current || hidden || receipt)
      return { ok: false as const, message: 'Revise o pagamento antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    const unknown = {
      ok: false as const,
      message: 'Resultado não confirmado. Repita a mesma confirmação para consultar o resultado.',
    };
    try {
      const result = await saveAction(review.command);
      if (result.ok)
        setReceipt({
          id: result.data.id,
          version: result.version,
          correlationId: result.correlationId,
          reviewed: review.command.payload.operation === 'REVIEW_PENDING',
        });
      else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setUncertain(true);
        return unknown;
      } else if (!uncertain || isConclusiveWriteFailure(result.code)) {
        setUncertain(false);
        setReview(null);
      }
      return result;
    } catch {
      setUncertain(true);
      return unknown;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (hidden)
    return (
      <p role="status">
        Mostre os valores para conferir o pagamento. Seus campos foram preservados.
      </p>
    );
  if (receipt)
    return (
      <ContentPanel title="Recibo do pagamento">
        <p ref={receiptNode} tabIndex={-1} role="status">
          {receipt.reviewed ? 'Pendência revisada no mesmo pagamento.' : 'Pagamento registrado.'}
        </p>
        <p>
          Versão {receipt.version} · Recibo {receipt.correlationId}
        </p>
        <PrivateLink className="action-link" href={`/app/acerto/pagamentos/${receipt.id}?${query}`}>
          Ver pagamento registrado
        </PrivateLink>
      </ContentPanel>
    );

  const issue = (field: string) => (error?.field === field ? error.message : undefined);
  const inputId = (field: string) => `${formId}-${field}`;
  const select = (field: string) => ({
    id: inputId(field),
    'aria-invalid': !!issue(field),
    'aria-describedby': issue(field) ? `${formId}-error` : undefined,
  });
  function selectPayment(id: string) {
    const current = pendingPayments.find((row) => row.id === id);
    edit({
      paymentId: id,
      transferId: current?.transferId ?? '',
      postingDate: current ? formatCivil(current.postingDate) : '',
      contributions: current
        ? [moneyText(current.contributions[0]), moneyText(current.contributions[1])]
        : ['', ''],
      borrowedDraft: '',
      confirmed: false,
      mode: 'PROPORTIONAL',
      targets: [blankTarget('first')],
    });
  }
  function changeTarget(key: string, change: Partial<TargetDraft>) {
    edit({ targets: draft.targets.map((row) => (row.key === key ? { ...row, ...change } : row)) });
  }
  const inlineFields = ['posting', 'contribution-0', 'contribution-1', 'borrowed-a'];
  const effectiveReview = review ? review.command.payload.operation === 'REVIEW_PENDING' : amend;
  const selectedTargets = new Set(draft.targets.map((target) => target.choice));
  return (
    <ContentPanel title="Pagamento da fatura">
      <form
        className="form-panel stack"
        method="post"
        noValidate
        onSubmit={(event) => event.preventDefault()}
      >
        {error && !inlineFields.includes(error.field) && !error.field.startsWith('value-') && (
          <p id={`${formId}-error`} role="alert">
            {error.message}
          </p>
        )}
        {uncertain && (
          <p role="status">Repita a confirmação para recuperar o resultado deste envio.</p>
        )}
        <fieldset className="form-fields" disabled={busy || uncertain}>
          {(pendingPayments.length > 0 || draft.paymentId) && (
            <div className="field">
              <label htmlFor={inputId('payment')}>Operação do pagamento</label>
              <select
                {...select('payment')}
                value={draft.paymentId}
                onChange={(event) => selectPayment(event.currentTarget.value)}
              >
                <option value="">Registrar pagamento</option>
                {draft.paymentId && !payment && (
                  <option value={draft.paymentId} disabled>
                    Pagamento indisponível
                  </option>
                )}
                {pendingPayments.map((row) => (
                  <option key={row.id} value={row.id}>
                    {originLabels[row.status]} · {row.description} · {formatBRL(row.amountCents)}
                  </option>
                ))}
              </select>
              {payment && (
                <PrivateLink
                  className="action-link"
                  href={`/app/acerto/pagamentos/${payment.id}?${query}`}
                >
                  Conferir pagamento original
                </PrivateLink>
              )}
            </div>
          )}
          <div className="field">
            <label htmlFor={inputId('origin')}>Origem do pagamento</label>
            <select
              {...select('origin')}
              value={draft.transferId}
              disabled={amend}
              required
              onChange={(event) =>
                edit({ transferId: event.currentTarget.value, confirmed: false, borrowedDraft: '' })
              }
            >
              <option value="">Selecione a saída</option>
              {choices.map((row) => (
                <option
                  key={row.transferId}
                  value={row.transferId}
                  disabled={!row.transactionId || row.amountCents === null || !row.paidOn}
                >
                  {row.description} ·{' '}
                  {row.paidOn && row.amountCents !== null
                    ? `${formatCivil(row.paidOn)} · ${formatBRL(row.amountCents)}`
                    : 'Saída ainda sem vínculo'}
                </option>
              ))}
            </select>
            {origin?.paidOn && (
              <p className="field-help">
                Data de caixa {formatCivil(origin.paidOn)} ·{' '}
                <MoneyValue cents={origin.amountCents} />
              </p>
            )}
          </div>
          {!amend &&
            origin &&
            (origin.confirmable ? (
              <label className="flex min-h-11 items-center gap-2">
                <input
                  {...select('confirmed')}
                  type="checkbox"
                  checked={draft.confirmed}
                  onChange={(event) => edit({ confirmed: event.currentTarget.checked })}
                />
                {origin.accountType === 'CASH'
                  ? 'Confirmar desembolso em espécie'
                  : 'Confirmar desembolso com evidência'}
              </label>
            ) : (
              <p>Esta saída permite somente relato provisório até haver evidência.</p>
            ))}
          <CivilDateField
            id={inputId('posting')}
            label="Data do lançamento no acerto"
            value={draft.postingDate}
            error={issue('posting')}
            required
            onChange={(event) => edit({ postingDate: event.currentTarget.value })}
          />
          {([0, 1] as const).map((index) => (
            <MoneyField
              key={index}
              id={inputId(`contribution-${index}`)}
              label={`Contribuição de ${names[index]}`}
              value={amend ? moneyText(payment.contributions[index]) : draft.contributions[index]}
              error={issue(`contribution-${index}`)}
              readOnly={amend}
              required
              onChange={(event) => {
                const contributions: Pair = [...draft.contributions];
                contributions[index] = event.currentTarget.value;
                edit({ contributions });
              }}
            />
          ))}
          {showBorrowed && (
            <div className="grid gap-1">
              <MoneyField
                id={inputId('borrowed-a')}
                label={`Parte financiada usada por ${names[0]}`}
                value={draft.borrowedDraft}
                error={issue('borrowed-a')}
                aria-details={inputId('borrowed-help')}
                onChange={(event) => edit({ borrowedDraft: event.currentTarget.value })}
              />
              {amend && payment.borrowedContributions && (
                <p className="field-help">
                  Parte financiada já usada por {names[0]}{' '}
                  <MoneyValue cents={payment.borrowedContributions[0]} />
                </p>
              )}
              <p id={inputId('borrowed-help')} className="field-help">
                {amend && 'Informe só a parte financiada das novas alocações. '}A parte financiada
                restante fica com {names[1]}.
                {!amend && ' Se não houve empréstimo, deixe em branco.'}
              </p>
            </div>
          )}
          <div className="field">
            <label htmlFor={inputId('distribution')}>Distribuição do pagamento</label>
            <select
              {...select('distribution')}
              value={mode}
              disabled={amend}
              onChange={(event) =>
                edit({
                  mode: event.currentTarget.value === 'EXPLICIT' ? 'EXPLICIT' : 'PROPORTIONAL',
                })
              }
            >
              <option value="PROPORTIONAL" disabled={!proportionalAvailable}>
                Proporcional
              </option>
              <option value="EXPLICIT">Por item</option>
            </select>
            {!proportionalAvailable && !amend && (
              <p className="field-help">Distribuição proporcional indisponível para esta fatura.</p>
            )}
          </div>
          {mode === 'EXPLICIT' && (
            <>
              {amend && availableTargets.length === 0 && (
                <p role="status">Nenhum item com classificação disponível para esta revisão.</p>
              )}
              {amend && reserved.length > 0 && (
                <ul className="grid gap-1">
                  {reserved.map((row) => (
                    <li key={targetKey(row.itemId)} className="break-words">
                      {targets.find((target) => target.itemId === row.itemId)?.description ??
                        'Diferença de cobertura'}{' '}
                      · Pendente <MoneyValue cents={row.cents} />
                    </li>
                  ))}
                </ul>
              )}
              {draft.targets.map((row, index) => (
                <div className="rounded-md border p-3 grid gap-2" key={row.key}>
                  <div className="field">
                    <label htmlFor={inputId(`target-${row.key}`)}>Alvo {index + 1}</label>
                    <select
                      {...select(`target-${row.key}`)}
                      required
                      value={row.choice}
                      onChange={(event) =>
                        changeTarget(row.key, { choice: event.currentTarget.value })
                      }
                    >
                      <option value="">Selecione o item ou a diferença</option>
                      {availableTargets.map((target) => (
                        <option
                          key={targetKey(target.itemId)}
                          value={targetKey(target.itemId)}
                          disabled={
                            row.choice !== targetKey(target.itemId) &&
                            selectedTargets.has(targetKey(target.itemId))
                          }
                        >
                          {target.description}
                          {target.openCents !== null ? ` · ${formatBRL(target.openCents)}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <MoneyField
                    id={inputId(`value-${row.key}`)}
                    label={`Valor alocado ${index + 1}`}
                    value={row.value}
                    error={issue(`value-${row.key}`)}
                    required
                    onChange={(event) =>
                      changeTarget(row.key, { value: event.currentTarget.value })
                    }
                  />
                  {draft.targets.length > 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={`Remover alocação ${index + 1}`}
                      title={`Remover alocação ${index + 1}`}
                      onClick={() =>
                        edit({ targets: draft.targets.filter((target) => target.key !== row.key) })
                      }
                    >
                      <Icon name="x" />
                    </Button>
                  )}
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                disabled={draft.targets.length >= availableTargets.length}
                onClick={() =>
                  edit({ targets: [...draft.targets, blankTarget(crypto.randomUUID())] })
                }
              >
                Adicionar alocação
              </Button>
            </>
          )}
          <div className="field">
            <label htmlFor={inputId('reason')}>Motivo do registro</label>
            <input
              {...select('reason')}
              required
              maxLength={500}
              value={draft.reason}
              onChange={(event) => edit({ reason: event.currentTarget.value })}
            />
          </div>
        </fieldset>
        <FinancialConfirmation
          triggerLabel="Revisar pagamento da fatura"
          title={
            effectiveReview ? 'Revisar pendência do pagamento' : 'Confirmar pagamento da fatura'
          }
          beforeOpen={prepare}
          onConfirm={confirm}
        >
          {review && <PaymentPreview review={review} query={query} />}
        </FinancialConfirmation>
        {busy && <p role="status">Conferindo pagamento…</p>}
      </form>
    </ContentPanel>
  );
}
