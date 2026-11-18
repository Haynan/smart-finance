'use client';

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { CivilDateField, MoneyField, MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { HiddenValues } from '@/components/privacy';
import { visibilityHref } from '@/domain/navigation';
import { responsibilityLabels } from '@/components/purchase-summary';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import type {
  CardBillAdjustmentCommand,
  CardBillAdjustmentPayload,
  CardBillAdjustmentPreview,
} from '@/domain/card-bill-adjustments';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import { moneyInput, purchaseFields } from '@/domain/purchase-fields';
import { isConclusiveWriteFailure } from '@/domain/write-attempt';
import type { CommandResult } from '@/server/commands/result';

type AdjustmentItem = { itemId: string; description: string; cents: string | null };
type Original = {
  itemId: string;
  billId: string;
  description: string;
  availableCents: string | null;
};
type Names = [string, string];
type Kind = CardBillAdjustmentPayload['kind'];
type PolicyMode = keyof typeof responsibilityLabels;
export type CardBillAdjustmentEditorProps = {
  bill: { id: string; version: number };
  refundSources: {
    id: string;
    version: number;
    description: string;
    date: string;
    cents: string | null;
  }[];
  originals: Original[];
  adjustmentItems: AdjustmentItem[];
  feeItems: AdjustmentItem[];
  priorBills: { id: string; label: string }[];
  carrySources: {
    priorBillId: string;
    sourceItemId: string;
    description: string;
    availableCents: string | null;
  }[];
  categories: { id: string; name: string }[];
  names: Names;
  query: string;
  previewAction: (
    payload: CardBillAdjustmentPayload,
  ) => Promise<CommandResult<CardBillAdjustmentPreview>>;
  saveAction: (request: CardBillAdjustmentCommand) => Promise<CommandResult<{ id: string }>>;
};

type Slice = { key: string; itemId: string; value: string };
type Draft = {
  kind: Kind;
  postingDate: string;
  reason: string;
  refundId: string;
  slices: Slice[];
  refundLine: string;
  feeId: string;
  categoryId: string;
  mode: PolicyMode | '';
  shares: Names;
  priorBillId: string;
  carrySourceId: string;
  carryValue: string;
  carryLine: string;
};
type Review = {
  command: CardBillAdjustmentCommand;
  names: Names;
  selectedOriginals: Original[];
  description: string;
  priorBillLabel?: string;
};
type Receipt = { id: string; version: number; correlationId: string };
type Option = { value: string; label: string; disabled?: boolean };
const blankSlice = (key: string): Slice => ({ key, itemId: '', value: '' });
const policyInput = purchaseFields.shape.components.element.shape.policy;
const kinds = { REFUND: 'Estorno', FEE: 'Encargo', CARRY: 'Saldo carregado' };
const componentLabels = { BASE: 'Consumo', FEE: 'Encargo', DISCOUNT: 'Desconto' };
const total = (cents: readonly string[]) => cents.reduce((sum, value) => sum + BigInt(value), 0n);
const hasAmount = (cents: string | null) => cents !== null && BigInt(cents) > 0n;
const amountLabel = (description: string, cents: string | null) =>
  `${description} · ${formatBRL(cents)}`;

function Shares({ values, names }: { values: Names; names: Names }) {
  return (
    <dl className="summary-grid">
      {values.map((value, index) => (
        <div key={index}>
          <dt className="break-words">{names[index]}</dt>
          <dd>
            <MoneyValue cents={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AdjustmentPreview({ review, query }: { review: Review; query: string }) {
  const {
    command: { preview, reason },
    names,
    description,
    selectedOriginals,
    priorBillLabel,
  } = review;
  const { effect } = preview;
  return (
    <div className="stack">
      <p>
        {kinds[preview.kind]} · <MoneyValue cents={preview.amountCents} />
      </p>
      <p>
        Data do ajuste {formatCivil(preview.postingDate)} · Competência{' '}
        {formatPeriod(preview.postingDate.slice(0, 7))}
      </p>
      <p className="break-words">
        {preview.kind === 'REFUND' ? (
          <PrivateLink href={`/app/lancamentos/${preview.transactionId}?${query}`}>
            {description}
          </PrivateLink>
        ) : (
          description
        )}
      </p>
      {effect.kind === 'REFUND' && (
        <>
          <dl className="summary-grid">
            <div>
              <dt>Redução do saldo a pagar</dt>
              <dd>
                <MoneyValue cents={effect.unpaidReductionCents} />
              </dd>
            </div>
            <div>
              <dt>Crédito para revisão</dt>
              <dd>
                <MoneyValue cents={effect.creditReviewCents} />
              </dd>
            </div>
          </dl>
          <p>
            O ajuste segue o rateio aprovado na compra. A origem e os pagamentos registrados
            permanecem preservados.
          </p>
          {effect.originals.map((row) => {
            const original = selectedOriginals.find((item) => item.itemId === row.itemId);
            return (
              <section key={row.itemId} className="grid gap-2 border-t py-3">
                <h3 className="break-words">{original?.description ?? 'Compra original'}</h3>
                <PrivateLink href={`/app/compromissos/${row.obligationId}?${query}`}>
                  Ver obrigação original
                </PrivateLink>
                {original && original.billId !== preview.billId && (
                  <PrivateLink href={`/app/contas/faturas/${original.billId}?${query}`}>
                    Ver fatura original
                  </PrivateLink>
                )}
                <p>
                  Saldo antes <MoneyValue cents={total(row.dueBefore).toString()} /> · Saldo depois{' '}
                  <MoneyValue cents={total(row.dueAfter).toString()} />
                </p>
                <Shares values={row.shares} names={names} />
                <details className="disclosure">
                  <summary>Conferir componentes do estorno</summary>
                  <ul>
                    {row.components.map((component) => (
                      <li key={component.componentId}>
                        {componentLabels[component.kind]} · <MoneyValue cents={component.cents} />
                        <Shares values={component.shares} names={names} />
                      </li>
                    ))}
                  </ul>
                </details>
              </section>
            );
          })}
        </>
      )}
      {effect.kind === 'FEE' && (
        <>
          {effect.reused && effect.obligationId ? (
            <PrivateLink href={`/app/compromissos/${effect.obligationId}?${query}`}>
              Obrigação de encargo existente
            </PrivateLink>
          ) : (
            <p>O valor informado será registrado como encargo.</p>
          )}
          <Shares values={effect.shares} names={names} />
        </>
      )}
      {effect.kind === 'CARRY' && (
        <>
          <PrivateLink href={`/app/contas/faturas/${effect.priorBillId}?${query}`}>
            {priorBillLabel ?? 'Fatura anterior'}
          </PrivateLink>
          <p>
            O saldo continua vinculado à obrigação original. O transporte preserva o consumo já
            registrado.
          </p>
          <PrivateLink href={`/app/compromissos/${effect.obligationId}?${query}`}>
            Ver obrigação original
          </PrivateLink>
          <p>
            Saldo carregado <MoneyValue cents={effect.carriedCents} /> · Limite aprovado{' '}
            <MoneyValue cents={effect.eligibleCents} />
          </p>
        </>
      )}
      <p className="break-words">Motivo: {reason}</p>
    </div>
  );
}

export function CardBillAdjustmentEditor({
  bill,
  refundSources,
  originals,
  adjustmentItems,
  feeItems,
  priorBills,
  carrySources,
  categories,
  names,
  query,
  previewAction,
  saveAction,
}: CardBillAdjustmentEditorProps) {
  const formId = useId();
  const hidden = useContext(HiddenValues);
  const [draft, setDraft] = useState<Draft>({
    kind: 'REFUND',
    postingDate: '',
    reason: '',
    refundId: '',
    slices: [blankSlice('first')],
    refundLine: '',
    feeId: '',
    categoryId: '',
    mode: '',
    shares: ['', ''],
    priorBillId: '',
    carrySourceId: '',
    carryValue: '',
    carryLine: '',
  });
  const [review, setReview] = useState<Review | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const sending = useRef(false);
  const receiptNode = useRef<HTMLParagraphElement>(null);
  const sources = carrySources.filter((item) => item.priorBillId === draft.priorBillId);
  const refund = refundSources.find((row) => row.id === draft.refundId);
  const fee = feeItems.find((row) => row.itemId === draft.feeId);
  const predecessor = priorBills.find((row) => row.id === draft.priorBillId);
  const carried = sources.find((row) => row.sourceItemId === draft.carrySourceId);
  const eligibleOriginals = originals.filter((row) => hasAmount(row.availableCents));
  const lines = adjustmentItems.filter(
    (row) =>
      row.cents !== null &&
      (draft.kind === 'REFUND' ? BigInt(row.cents) < 0n : BigInt(row.cents) > 0n),
  );
  const inputId = (field: string) => `${formId}-${field}`;

  useEffect(() => {
    if (!receipt || hidden) return;
    // Permite que o diálogo finalize a devolução de foco.
    const timer = setTimeout(() => receiptNode.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [hidden, receipt]);

  function edit(values: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...values }));
    setReview(null);
    setError(null);
  }

  function invalid(field: string, message: string) {
    setError({ field, message });
    document.getElementById(inputId(field))?.focus();
    return false;
  }

  async function prepare() {
    if (sending.current || hidden || receipt) return false;
    if (uncertain) return review !== null;
    setReview(null);
    setError(null);
    const date = purchaseFields.shape.dueDate.safeParse(draft.postingDate);
    if (!date.success) return invalid('date', date.error.issues[0].message);
    const reason = purchaseFields.shape.reason.safeParse(draft.reason);
    if (!reason.success) return invalid('reason', reason.error.issues[0].message);
    const base = { billId: bill.id, billVersion: bill.version, postingDate: date.data };
    let payload: CardBillAdjustmentPayload;
    let description: string;
    const selectedOriginals: Original[] = [];
    if (draft.kind === 'REFUND') {
      if (!refund?.cents || !hasAmount(refund.cents))
        return invalid('refund', 'Selecione um crédito de estorno com valor em reais.');
      if (!eligibleOriginals.length)
        return invalid('original-first', 'O estorno exige uma compra original comprovada.');
      if (draft.refundLine && !lines.some((row) => row.itemId === draft.refundLine))
        return invalid('line', 'Selecione uma linha de estorno disponível.');
      const requested: Extract<CardBillAdjustmentPayload, { kind: 'REFUND' }>['originals'] = [];
      for (const row of draft.slices) {
        const original = eligibleOriginals.find((item) => item.itemId === row.itemId);
        if (!original?.availableCents || selectedOriginals.includes(original))
          return invalid(
            `original-${row.key}`,
            'Escolha uma compra original diferente em cada linha.',
          );
        const value = moneyInput.safeParse(row.value);
        if (
          !value.success ||
          value.data === '0' ||
          BigInt(value.data) > BigInt(original.availableCents)
        )
          return invalid(
            `slice-${row.key}`,
            'Informe um valor positivo até o limite disponível da compra.',
          );
        selectedOriginals.push(original);
        requested.push({ itemId: row.itemId, cents: value.data });
      }
      if (total(requested.map((row) => row.cents)) !== BigInt(refund.cents))
        return invalid('slice-first', 'As parcelas precisam somar o valor do estorno.');
      payload = {
        ...base,
        kind: 'REFUND',
        transactionId: refund.id,
        transactionVersion: refund.version,
        originals: requested,
        itemId: draft.refundLine || null,
      };
      description = refund.description;
    } else if (draft.kind === 'FEE') {
      if (!fee?.cents || !hasAmount(fee.cents))
        return invalid('fee', 'Selecione um encargo positivo já informado na fatura.');
      if (draft.categoryId && !categories.some((row) => row.id === draft.categoryId))
        return invalid('category', 'Selecione uma categoria disponível para o encargo.');
      if (!draft.mode) return invalid('policy', 'Escolha a responsabilidade pelo encargo.');
      const policy = policyInput.safeParse({
        mode: draft.mode,
        points: draft.shares,
        amounts: draft.shares,
      });
      if (!policy.success)
        return invalid(
          `share-${policy.error.issues[0].path[1] === 1 ? 1 : 0}`,
          policy.error.issues[0].message,
        );
      if (policy.data.mode === 'CUSTOM_PERCENT' && total(policy.data.points) !== 10000n)
        return invalid('share-0', 'A soma dos percentuais precisa ser 100%.');
      if (policy.data.mode === 'CUSTOM_AMOUNT' && total(policy.data.amounts) !== BigInt(fee.cents))
        return invalid('share-0', 'As responsabilidades precisam somar o valor do encargo.');
      payload = {
        ...base,
        kind: 'FEE',
        itemId: fee.itemId,
        categoryId: draft.categoryId || null,
        responsibility: policy.data,
      };
      description = fee.description;
    } else {
      if (!predecessor) return invalid('prior', 'Selecione a fatura anterior.');
      if (!carried?.availableCents || !hasAmount(carried.availableCents))
        return invalid('carry-source', 'Selecione uma origem com saldo disponível.');
      const line = lines.find((row) => row.itemId === draft.carryLine);
      if (draft.carryLine && !line)
        return invalid('line', 'Selecione uma linha de saldo disponível.');
      const value = moneyInput.safeParse(draft.carryValue);
      if (
        !value.success ||
        value.data === '0' ||
        (BigInt(value.data) > BigInt(carried.availableCents) && line?.cents !== value.data)
      )
        return invalid('carry-value', 'Informe um valor positivo até o saldo disponível.');
      payload = {
        ...base,
        kind: 'CARRY',
        priorBillId: predecessor.id,
        sourceItemId: carried.sourceItemId,
        cents: value.data,
        itemId: draft.carryLine || null,
      };
      description = carried.description;
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = await previewAction(payload);
      if (!result.ok) return invalid('', result.message);
      setReview({
        command: {
          payload,
          preview: result.data,
          expectedVersion: payload.billVersion,
          idempotencyKey: crypto.randomUUID(),
          reason: reason.data,
        },
        selectedOriginals,
        names,
        description,
        priorBillLabel: predecessor?.label,
      });
      return true;
    } catch {
      return invalid('', 'Não foi possível conferir o ajuste. Seus campos foram preservados.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (!review || sending.current || hidden || receipt)
      return { ok: false as const, message: 'Revise o ajuste antes de confirmar.' };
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
        Mostre os valores para conferir os ajustes. Seus campos foram preservados.
      </p>
    );
  if (receipt)
    return (
      <ContentPanel title="Recibo do ajuste">
        <p ref={receiptNode} tabIndex={-1} role="status">
          Ajuste registrado.
        </p>
        <p>
          Versão {receipt.version} · Recibo {receipt.correlationId}
        </p>
        <a
          className="action-link"
          href={visibilityHref(
            `/app/contas/faturas/${bill.id}?${query}#ajuste-${receipt.id}`,
            hidden,
          )}
        >
          Consultar histórico
        </a>
      </ContentPanel>
    );

  const issue = (field: string) => (error?.field === field ? error.message : undefined);
  const inlineIssues =
    error?.field === 'date' ||
    error?.field === 'carry-value' ||
    error?.field.startsWith('slice-') ||
    (draft.mode === 'CUSTOM_AMOUNT' && error?.field.startsWith('share-'));
  function choices(
    field: string,
    label: string,
    value: string,
    change: (next: string) => void,
    options: Option[],
    placeholder: string,
  ) {
    return (
      <div className="field">
        <label htmlFor={inputId(field)}>{label}</label>
        <select
          id={inputId(field)}
          value={value}
          aria-invalid={!!issue(field)}
          aria-describedby={issue(field) ? inputId('error') : undefined}
          onChange={(event) => change(event.currentTarget.value)}
        >
          {placeholder && <option value="">{placeholder}</option>}
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    );
  }
  const lineOptions = lines.map((row) => ({
    value: row.itemId,
    label: amountLabel(row.description, row.cents),
  }));
  const sliceItems = new Set(draft.slices.map((row) => row.itemId));
  function changeSlice(key: string, change: Partial<Slice>) {
    edit({ slices: draft.slices.map((row) => (row.key === key ? { ...row, ...change } : row)) });
  }
  return (
    <ContentPanel title="Ajustes da fatura">
      <form
        className="form-panel stack"
        method="post"
        noValidate
        onSubmit={(event) => event.preventDefault()}
      >
        {error && !inlineIssues && (
          <p id={inputId('error')} role="alert">
            {error.message}
          </p>
        )}
        {uncertain && (
          <p role="status">Repita a confirmação para recuperar o resultado deste envio.</p>
        )}
        <fieldset className="form-fields" disabled={busy || uncertain}>
          {choices(
            'kind',
            'Tipo de ajuste',
            draft.kind,
            (kind) => edit({ kind: kind as Kind }),
            Object.entries(kinds).map(([value, label]) => ({ value, label })),
            '',
          )}
          {draft.kind === 'REFUND' && (
            <>
              {choices(
                'refund',
                'Crédito do estorno',
                draft.refundId,
                (refundId) => edit({ refundId }),
                refundSources.map((row) => ({
                  value: row.id,
                  label: amountLabel(`${row.description} · ${formatCivil(row.date)}`, row.cents),
                  disabled: !hasAmount(row.cents),
                })),
                'Selecione o crédito',
              )}
              {!eligibleOriginals.length && (
                <p role="status">Sem compra original comprovada. O estorno fica em revisão.</p>
              )}
              {draft.slices.map((row, index) => (
                <div key={row.key} className="grid gap-2 rounded-md border p-3">
                  {choices(
                    `original-${row.key}`,
                    `Compra original ${index + 1}`,
                    row.itemId,
                    (itemId) => changeSlice(row.key, { itemId }),
                    originals.map((item) => ({
                      value: item.itemId,
                      label: amountLabel(item.description, item.availableCents),
                      disabled:
                        !hasAmount(item.availableCents) ||
                        (row.itemId !== item.itemId && sliceItems.has(item.itemId)),
                    })),
                    'Selecione a compra original',
                  )}
                  <MoneyField
                    id={inputId(`slice-${row.key}`)}
                    label={`Valor do estorno ${index + 1}`}
                    value={row.value}
                    error={issue(`slice-${row.key}`)}
                    onChange={(event) => changeSlice(row.key, { value: event.currentTarget.value })}
                  />
                  {draft.slices.length > 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={`Remover compra original ${index + 1}`}
                      title={`Remover compra original ${index + 1}`}
                      onClick={() =>
                        edit({ slices: draft.slices.filter((item) => item.key !== row.key) })
                      }
                    >
                      <Icon name="x" />
                    </Button>
                  )}
                </div>
              ))}
              {eligibleOriginals.length > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={draft.slices.length >= eligibleOriginals.length}
                  onClick={() =>
                    edit({ slices: [...draft.slices, blankSlice(crypto.randomUUID())] })
                  }
                >
                  Adicionar compra original
                </Button>
              )}
              {lineOptions.length > 0 &&
                choices(
                  'line',
                  'Linha de ajuste existente',
                  draft.refundLine,
                  (refundLine) => edit({ refundLine }),
                  lineOptions,
                  'Sem linha existente',
                )}
            </>
          )}
          {draft.kind === 'FEE' && (
            <>
              {choices(
                'fee',
                'Encargo da fatura',
                draft.feeId,
                (feeId) => edit({ feeId }),
                feeItems.map((row) => ({
                  value: row.itemId,
                  label: amountLabel(row.description, row.cents),
                  disabled: !hasAmount(row.cents),
                })),
                'Selecione o encargo',
              )}
              {choices(
                'category',
                'Categoria do encargo',
                draft.categoryId,
                (categoryId) => edit({ categoryId }),
                categories.map((row) => ({ value: row.id, label: row.name })),
                'Sem categoria',
              )}
              {choices(
                'policy',
                'Responsabilidade',
                draft.mode,
                (mode) => edit({ mode: mode as PolicyMode, shares: ['', ''] }),
                Object.entries(responsibilityLabels).map(([value, label]) => ({
                  value,
                  label:
                    value === 'PERSONAL_A'
                      ? `Pessoal de ${names[0]}`
                      : value === 'PERSONAL_B'
                        ? `Pessoal de ${names[1]}`
                        : label,
                })),
                'Selecione a responsabilidade',
              )}
              {(draft.mode === 'CUSTOM_AMOUNT' || draft.mode === 'CUSTOM_PERCENT') &&
                ([0, 1] as const).map((index) => {
                  const field = `share-${index}`;
                  const change = (value: string) => {
                    const shares: Names = [...draft.shares];
                    shares[index] = value;
                    edit({ shares });
                  };
                  return draft.mode === 'CUSTOM_AMOUNT' ? (
                    <MoneyField
                      key={index}
                      id={inputId(field)}
                      label={`Valor de ${names[index]}`}
                      value={draft.shares[index]}
                      error={issue(field)}
                      onChange={(event) => change(event.currentTarget.value)}
                    />
                  ) : (
                    <div className="field" key={index}>
                      <label htmlFor={inputId(field)}>Percentual de {names[index]}</label>
                      <input
                        id={inputId(field)}
                        inputMode="decimal"
                        maxLength={6}
                        value={draft.shares[index]}
                        aria-invalid={!!issue(field)}
                        aria-describedby={issue(field) ? inputId('error') : undefined}
                        onChange={(event) => change(event.currentTarget.value)}
                      />
                    </div>
                  );
                })}
            </>
          )}
          {draft.kind === 'CARRY' && (
            <>
              {choices(
                'prior',
                'Fatura anterior',
                draft.priorBillId,
                (priorBillId) => edit({ priorBillId, carrySourceId: '' }),
                priorBills.map((row) => ({ value: row.id, label: row.label })),
                'Selecione a fatura',
              )}
              {choices(
                'carry-source',
                'Origem do saldo',
                draft.carrySourceId,
                (carrySourceId) => edit({ carrySourceId }),
                sources.map((row) => ({
                  value: row.sourceItemId,
                  label:
                    row.availableCents === null
                      ? `${row.description} · Origem em revisão`
                      : amountLabel(row.description, row.availableCents),
                  disabled: !hasAmount(row.availableCents),
                })),
                'Selecione a origem',
              )}
              <MoneyField
                id={inputId('carry-value')}
                label="Saldo a carregar"
                value={draft.carryValue}
                error={issue('carry-value')}
                onChange={(event) => edit({ carryValue: event.currentTarget.value })}
              />
              {lineOptions.length > 0 &&
                choices(
                  'line',
                  'Linha de ajuste existente',
                  draft.carryLine,
                  (carryLine) => edit({ carryLine }),
                  lineOptions,
                  'Sem linha existente',
                )}
            </>
          )}
          <CivilDateField
            id={inputId('date')}
            label="Data do ajuste"
            value={draft.postingDate}
            error={issue('date')}
            required
            onChange={(event) => edit({ postingDate: event.currentTarget.value })}
          />
          <div className="field">
            <label htmlFor={inputId('reason')}>Motivo do registro</label>
            <input
              id={inputId('reason')}
              required
              maxLength={500}
              value={draft.reason}
              aria-invalid={!!issue('reason')}
              aria-describedby={issue('reason') ? inputId('error') : undefined}
              onChange={(event) => edit({ reason: event.currentTarget.value })}
            />
          </div>
        </fieldset>
        <FinancialConfirmation
          triggerLabel="Revisar ajuste da fatura"
          title="Confirmar ajuste da fatura"
          beforeOpen={prepare}
          onConfirm={confirm}
        >
          {review && <AdjustmentPreview review={review} query={query} />}
        </FinancialConfirmation>
        {busy && <p role="status">Conferindo ajuste…</p>}
      </form>
    </ContentPanel>
  );
}
