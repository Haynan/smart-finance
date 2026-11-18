'use client';
import { useContext, useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import {
  cardBillPayloadSchema,
  isStrongBillMatch,
  type CardBill,
  type CardBillSource,
  type CardBillItem,
  type CardBillCandidate,
  type CardBillPayload,
  type CardBillPreview,
} from '@/domain/card-bills';
import type { ManualCatalog } from '@/server/manual-catalog';
import { parseBRL, formatBRL } from '@/domain/money/format';
import { parseCivil, formatCivil } from '@/domain/dates/civil';
import { purchaseFields } from '@/domain/purchase-fields';
import { MoneyField, MoneyValue, CivilDateField } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { FormPanel } from '@/components/form-panel';
import { ContentPanel } from '@/components/page-layout';
import { DataTable } from '@/components/data-table';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { PrivateLink as Link } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { previewCardBill, saveCardBill } from './actions';
import { BillTotals, BillSource, BillPreview } from './bill-summary';
import { responsibilityNames } from '../../lancamentos/review-labels';

type Page<T> = { rows: T[]; count: number; lastPage: number };
type Review = {
  payload: CardBillPayload;
  preview: CardBillPreview;
  version: number;
  key: string;
  reason: string;
  removalDescriptions: Record<string, string>;
};
type Props = {
  bill: CardBill | null;
  source: CardBillSource | null;
  account: ManualCatalog['accounts'][number];
  catalog: ManualCatalog;
  items: Page<CardBillItem>;
  candidates: Page<CardBillCandidate>;
  itemPage: number;
  candidatePage: number;
  query: string;
};
function moneyText(cents: string | null) {
  if (cents === null) return '';
  const value = BigInt(cents);
  return `${value < 0n ? '-' : ''}${formatBRL(value < 0n ? -value : value)
    .replace('R$', '')
    .trim()}`;
}
function signedMoney(text: string) {
  const value = text.trim();
  return value.startsWith('-') ? (-BigInt(parseBRL(value.slice(1)))).toString() : parseBRL(value);
}
export function CardBillEditor({
  bill,
  source,
  account,
  catalog,
  items,
  candidates,
  itemPage,
  candidatePage,
  query,
}: Props) {
  const hidden = useContext(HiddenValues),
    router = useRouter(),
    sending = useRef(false);
  const [refreshing, startRefresh] = useTransition();
  const [base, setBase] = useState({ bill, source });
  const initial = bill ?? source;
  const [draft, setDraft] = useState({
    total: moneyText(initial?.totalCents ?? null),
    closing: initial?.closingDate ? formatCivil(initial.closingDate) : '',
    due: initial?.dueDate ? formatCivil(initial.dueDate) : '',
    reason: '',
  });
  const [adjustments, setAdjustments] = useState<
    { id: string; description: string; amount: string }[]
  >([]);
  const [chargeIds, setChargeIds] = useState<string[]>([]);
  const context = new URLSearchParams(query);
  context.delete('ocultar');
  const scope = `${itemPage}:${candidatePage}:${context}`;
  const [selection, setSelection] = useState({
    scope,
    addIds: [] as string[],
    removeIds: [] as string[],
    reconfirmIds: [] as string[],
  });
  if (selection.scope !== scope)
    setSelection({ scope, addIds: [], removeIds: [], reconfirmIds: [] });
  const selected =
    selection.scope === scope ? selection : { scope, addIds: [], removeIds: [], reconfirmIds: [] };
  const [review, setReview] = useState<Review | null>(null),
    [receipt, setReceipt] = useState<{ id: string; version: number; correlationId: string } | null>(
      null,
    );
  const receiptNode = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!receipt) return;
    // Aguarda a restauração de foco do diálogo que acabou de ser desmontado.
    const timer = setTimeout(() => receiptNode.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [receipt]);
  const [busy, setBusy] = useState(false),
    [attempted, setAttempted] = useState(false),
    [conflict, setConflict] = useState(false),
    [error, setError] = useState(''),
    [epoch, setEpoch] = useState(0);
  const locked = busy || attempted || !!receipt;
  const stale =
    bill?.version !== base.bill?.version ||
    JSON.stringify(source?.sourceSnapshot) !== JSON.stringify(base.source?.sourceSnapshot);
  const newerThanReceipt =
    receipt &&
    ((bill !== null && bill.version > receipt.version) ||
      JSON.stringify(source?.sourceSnapshot ?? null) !==
        JSON.stringify(review?.preview.sourceSnapshot ?? null));
  const owner =
    account.ownership === 'JOINT'
      ? 'Conjunta'
      : (catalog.members.find((m) => m.id === account.ownerId)?.name ?? 'Não informado');
  const path = base.bill ? `/app/contas/faturas/${base.bill.id}` : '/app/contas/faturas/nova';
  const href = (key: string, page: number) => {
    const q = new URLSearchParams(query);
    q.set('conta', account.id);
    if (base.source) q.set('fonte', base.source.importedBillId);
    q.set(key, String(page));
    return `${path}?${q}`;
  };
  const pagination = (key: string, page: number, result: Page<unknown>) => ({
    page,
    total: result.count,
    pageSize: 50,
    previousHref: page > 1 ? href(key, page - 1) : null,
    nextHref: page < result.lastPage ? href(key, page + 1) : null,
  });
  function invalidate() {
    setReview(null);
    setEpoch((n) => n + 1);
    setError('');
  }
  function change(name: keyof typeof draft, value: string) {
    setDraft((d) => ({ ...d, [name]: value }));
    invalidate();
  }
  function revise() {
    if (busy || hidden || refreshing) return;
    if (receipt) setAdjustments([]);
    setBase({ bill, source });
    setReview(null);
    setReceipt(null);
    setAttempted(false);
    setConflict(false);
    setError('');
    setEpoch((n) => n + 1);
    setSelection({ scope, addIds: [], removeIds: [], reconfirmIds: [] });
    setChargeIds([]);
  }
  async function prepare() {
    if (sending.current || hidden || receipt || conflict) return false;
    if (review) return true;
    setError('');
    let payload: CardBillPayload, reason: string;
    try {
      reason = purchaseFields.shape.reason.parse(draft.reason);
      const addItems: CardBillPayload['addItems'] = candidates.rows
        .filter((c) => selected.addIds.includes(c.transactionId))
        .map((c) => ({
          kind: 'TRANSACTION',
          transactionId: c.transactionId,
          transactionVersion: c.version,
        }));
      for (const item of items.rows.filter((i) => selected.reconfirmIds.includes(i.id))) {
        const current = item.currentBasis;
        if (current && 'transactionId' in current)
          addItems.push({
            kind: 'TRANSACTION',
            transactionId: current.canonicalId,
            transactionVersion: current.version,
          });
        else if (current && 'charge' in current)
          addItems.push({
            kind: 'ADJUSTMENT',
            description: item.description,
            cents: current.charge.currency === 'BRL' ? current.charge.cents : null,
            importedChargeId: current.charge.id,
          });
      }
      for (const adjustment of adjustments)
        addItems.push({
          kind: 'ADJUSTMENT',
          description: adjustment.description,
          cents: signedMoney(adjustment.amount),
          importedChargeId: null,
        });
      for (const charge of base.source?.financeCharges ?? [])
        if (chargeIds.includes(charge.id))
          addItems.push({
            kind: 'ADJUSTMENT',
            description: charge.type ?? 'Encargo conferido',
            cents: charge.currency === 'BRL' ? charge.cents : null,
            importedChargeId: charge.id,
          });
      payload = cardBillPayloadSchema.parse({
        id: base.bill?.id ?? null,
        accountId: account.id,
        importedBillId: base.source?.importedBillId ?? null,
        closingDate: draft.closing.trim() ? parseCivil(draft.closing) : null,
        dueDate: draft.due.trim() ? parseCivil(draft.due) : null,
        totalCents: draft.total.trim() ? signedMoney(draft.total) : null,
        addItems,
        removeItemIds: [...new Set([...selected.removeIds, ...selected.reconfirmIds])],
      });
    } catch (e) {
      setError(
        e instanceof z.ZodError
          ? 'Revise os campos e o motivo. Cada alteração aceita até 50 inclusões e 50 remoções.'
          : e instanceof Error
            ? e.message
            : 'Revise os valores e datas.',
      );
      return false;
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = await previewCardBill(payload);
      if (!result.ok) {
        setError(result.message);
        if (result.code === 'VERSION_CONFLICT') {
          setConflict(true);
          startRefresh(() => router.refresh());
        }
        return false;
      }
      setReview({
        payload,
        preview: result.data,
        version: base.bill?.version ?? 0,
        reason,
        key: crypto.randomUUID(),
        removalDescriptions: Object.fromEntries(
          items.rows
            .filter((i) => payload.removeItemIds.includes(i.id))
            .map((i) => [i.id, i.description]),
        ),
      });
      return true;
    } catch {
      setError('Não foi possível gerar a prévia. Seu rascunho foi preservado.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function confirm() {
    if (sending.current || !review || hidden || receipt || conflict)
      return { ok: false as const, message: 'Revise a fatura antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    setAttempted(true);
    try {
      const result = await saveCardBill({
        payload: review.payload,
        preview: review.preview,
        version: review.version,
        key: review.key,
        reason: review.reason,
      });
      if (result.ok) {
        setReceipt({
          id: result.data.id,
          version: result.version,
          correlationId: result.correlationId,
        });
        startRefresh(() => router.refresh());
      } else if (result.code === 'VERSION_CONFLICT') {
        setConflict(true);
        startRefresh(() => router.refresh());
      }
      return result;
    } catch {
      return {
        ok: false as const,
        message:
          'Resultado não confirmado. Repita a mesma confirmação ou confira o histórico antes de revisar novamente.',
      };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const detail = (row: CardBillCandidate) => (
    <div className="stack">
      <Link className="action-link" href={`/app/lancamentos/${row.transactionId}?${query}`}>
        {row.description}
      </Link>
      <small>
        {formatCivil(row.date)}
        {row.needsReview ? ' · Revisão pendente' : ''}
        {row.activeBillId ? ' · Já agrupada' : ''}
      </small>
      {base.source && isStrongBillMatch(base.source, row) && <small>Referência compatível</small>}
      {row.cents === null && (
        <small>
          Original: <MoneyValue cents={row.originalCents} currency={row.originalCurrency} /> · Sem
          conversão em reais
        </small>
      )}
    </div>
  );
  const reconfirm = (item: CardBillItem) =>
    item.needsReview &&
    item.currentBasis && (
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={`Reconferir ${item.description}`}
        title="Reconferir item"
        disabled={locked || selected.reconfirmIds.includes(item.id)}
        onClick={() => {
          setSelection({ ...selected, reconfirmIds: [...selected.reconfirmIds, item.id] });
          invalidate();
        }}
      >
        <Icon name="refresh" />
      </Button>
    );
  if (!base.bill && base.source?.existingBillId)
    return (
      <ContentPanel title="Fonte já conferida">
        <Link
          className="action-link"
          href={`/app/contas/faturas/${base.source.existingBillId}?${query}`}
        >
          Ver fatura registrada
        </Link>
      </ContentPanel>
    );
  return (
    <div className="stack">
      <ContentPanel title={account.name}>
        <p>Titularidade: {owner}</p>
        <p>Agrupar não confirma pagamento nem altera a classificação das compras.</p>
        {base.bill && !receipt && (
          <>
            <p>Base da conferência · Versão {base.bill.version}</p>
            <BillTotals summary={base.bill} />
          </>
        )}
        {base.source && <BillSource source={base.source} />}
      </ContentPanel>
      {hidden && (
        <p role="status">
          Mostre os valores para editar. Seu rascunho e a conferência foram preservados.
        </p>
      )}
      {!hidden && receipt && (
        <ContentPanel title="Conferência registrada">
          <p role="status" ref={receiptNode} tabIndex={-1}>
            Fatura registrada.
          </p>
          {review && <BillTotals summary={review.preview.summaryAfter} />}
          <p>
            Versão {receipt.version} · Recibo {receipt.correlationId}
          </p>
          <Link className="action-link" href={`/app/contas/faturas/${receipt.id}?${query}`}>
            Ver fatura registrada
          </Link>
          {bill && (
            <Button type="button" variant="outline" disabled={refreshing} onClick={revise}>
              Editar novamente
            </Button>
          )}
        </ContentPanel>
      )}
      {!hidden && !receipt && (stale || conflict) && (
        <p role="status">
          Há dados atuais para conferir. Seu rascunho e a base aprovada foram preservados.
        </p>
      )}
      {!hidden && newerThanReceipt && (
        <p role="status">
          Há dados mais recentes que este recibo. Ele preserva a conferência registrada na versão{' '}
          {receipt!.version}.
        </p>
      )}
      {!hidden && !receipt && (review || stale || conflict) && (
        <Button type="button" variant="outline" onClick={revise} disabled={busy || refreshing}>
          Revisar com dados atuais
        </Button>
      )}
      {refreshing && <p role="status">Atualizando dados para revisão…</p>}
      {!hidden && error && <p role="alert">{error}</p>}
      <form
        className="stack"
        aria-label="Conferir fatura"
        hidden={hidden || !!receipt}
        inert={hidden || !!receipt}
        noValidate
        onSubmit={(e) => e.preventDefault()}
      >
        <ContentPanel title={base.bill ? 'Editar conferência' : 'Conferir fatura'}>
          <fieldset className="form-fields" disabled={locked}>
            <MoneyField
              id="bill-total"
              label="Total declarado"
              placeholder="Não informado"
              value={draft.total}
              onChange={(e) => change('total', e.target.value)}
            />
            <small>Deixe vazio se desconhecido. Use sinal negativo para crédito informado.</small>
            <CivilDateField
              id="bill-closing"
              label="Fechamento"
              value={draft.closing}
              onChange={(e) => change('closing', e.target.value)}
            />
            <CivilDateField
              id="bill-due"
              label="Vencimento"
              value={draft.due}
              onChange={(e) => change('due', e.target.value)}
            />
            {base.source && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDraft((d) => ({
                    ...d,
                    total: moneyText(base.source!.totalCents),
                    due: base.source!.dueDate ? formatCivil(base.source!.dueDate) : '',
                    closing: base.source!.closingDate ? formatCivil(base.source!.closingDate) : '',
                  }));
                  invalidate();
                }}
              >
                Usar metadados da fonte
              </Button>
            )}
          </fieldset>
        </ContentPanel>
        {base.bill && (
          <ContentPanel title="Itens da fatura" flush>
            <DataTable
              rows={items.rows}
              caption="Itens da fatura"
              pagination={pagination('itensPagina', itemPage, items)}
              selection={{
                selectedIds: selected.removeIds,
                onChange: (ids) => {
                  setSelection({ ...selected, removeIds: ids });
                  invalidate();
                },
                getRowLabel: (r) => `desvincular ${r.description}`,
                isRowSelectable: () => !locked,
              }}
              columns={[
                {
                  id: 'description',
                  header: 'Item',
                  cell: ({ row }) => (
                    <div>
                      {row.original.description}
                      <p>{responsibilityNames[row.original.responsibility]}</p>
                      {row.original.needsReview && <small> · Revisão pendente</small>}
                      {selected.reconfirmIds.includes(row.original.id) && (
                        <small> · Reconferência selecionada</small>
                      )}
                    </div>
                  ),
                },
                {
                  id: 'cents',
                  header: 'Valor aprovado',
                  cell: ({ row }) => (
                    <div className="stack">
                      <MoneyValue cents={row.original.cents} />
                      {row.original.cents === null && (
                        <small>
                          Original:{' '}
                          <MoneyValue
                            cents={row.original.originalCents}
                            currency={row.original.originalCurrency ?? 'BRL'}
                          />
                        </small>
                      )}
                    </div>
                  ),
                },
                {
                  id: 'actions',
                  header: 'Revisar',
                  cell: ({ row }) => (
                    <div className="flex flex-wrap gap-2">
                      {row.original.canonicalId && (
                        <Link
                          className="action-link icon-action"
                          href={`/app/lancamentos/${row.original.canonicalId}?${query}`}
                          aria-label="Revisar compra"
                          title="Revisar compra"
                        >
                          <Icon name="eye" />
                        </Link>
                      )}
                      {reconfirm(row.original)}
                    </div>
                  ),
                },
              ]}
              card={(r) => (
                <div className="stack">
                  <h3>{r.description}</h3>
                  <MoneyValue cents={r.cents} />
                  {r.cents === null && (
                    <MoneyValue cents={r.originalCents} currency={r.originalCurrency ?? 'BRL'} />
                  )}
                  <p>{responsibilityNames[r.responsibility]}</p>
                  <p>{r.needsReview ? 'Revisão pendente' : 'Base conferida'}</p>
                  {r.canonicalId && (
                    <Link
                      className="action-link icon-action"
                      href={`/app/lancamentos/${r.canonicalId}?${query}`}
                      aria-label="Revisar compra"
                      title="Revisar compra"
                    >
                      <Icon name="eye" />
                    </Link>
                  )}
                  {reconfirm(r)}
                </div>
              )}
            />
            <p className="px-4 pb-4 text-sm">
              Selecionar itens acima propõe desvinculá-los. O lançamento original permanece.
            </p>
          </ContentPanel>
        )}
        <ContentPanel title="Adicionar compras" flush>
          <DataTable
            rows={candidates.rows.map((r) => ({ ...r, id: r.transactionId }))}
            caption="Compras disponíveis"
            pagination={pagination('comprasPagina', candidatePage, candidates)}
            selection={{
              selectedIds: selected.addIds,
              onChange: (ids) => {
                setSelection({ ...selected, addIds: ids });
                invalidate();
              },
              getRowLabel: (r) => r.description,
              isRowSelectable: (r) => !locked && r.activeBillId === null,
            }}
            columns={[
              { id: 'description', header: 'Compra', cell: ({ row }) => detail(row.original) },
              {
                id: 'amount',
                header: 'Valor em reais',
                cell: ({ row }) => <MoneyValue cents={row.original.cents} />,
              },
            ]}
            card={(r) => (
              <div className="stack">
                {detail(r)}
                <MoneyValue cents={r.cents} />
              </div>
            )}
          />
        </ContentPanel>
        <FormPanel title="Ajustes e encargos">
          <fieldset className="form-fields" disabled={locked}>
            {adjustments.map((a, index) => (
              <div className="form-fields" key={a.id}>
                <label>
                  Descrição do ajuste {index + 1}
                  <input
                    value={a.description}
                    maxLength={200}
                    onChange={(e) => {
                      setAdjustments((rows) =>
                        rows.map((r) =>
                          r.id === a.id ? { ...r, description: e.target.value } : r,
                        ),
                      );
                      invalidate();
                    }}
                  />
                </label>
                <MoneyField
                  id={`adjustment-${a.id}`}
                  label={`Valor do ajuste ${index + 1}`}
                  value={a.amount}
                  onChange={(e) => {
                    setAdjustments((rows) =>
                      rows.map((r) => (r.id === a.id ? { ...r, amount: e.target.value } : r)),
                    );
                    invalidate();
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={`Remover ajuste ${index + 1}`}
                  title="Remover ajuste"
                  onClick={() => {
                    setAdjustments((rows) => rows.filter((r) => r.id !== a.id));
                    invalidate();
                  }}
                >
                  <Icon name="x" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              disabled={adjustments.length >= 50}
              onClick={() => {
                setAdjustments((rows) => [
                  ...rows,
                  { id: crypto.randomUUID(), description: '', amount: '' },
                ]);
                invalidate();
              }}
            >
              Adicionar ajuste manual
            </Button>
            <small>Ajuste manual em reais, com sinal. Crédito: valor negativo.</small>
            {base.source &&
              (base.source.financeCharges === null ? (
                <p>Encargos não informados.</p>
              ) : (
                base.source.financeCharges.map((c, index) => (
                  <label className="flex min-h-11 items-center gap-2" key={`${c.id}:${index}`}>
                    <input
                      type="checkbox"
                      checked={chargeIds.includes(c.id)}
                      disabled={
                        base.source!.financeCharges!.filter((v) => v.id === c.id).length !== 1
                      }
                      onChange={(e) => {
                        setChargeIds((ids) =>
                          e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id),
                        );
                        invalidate();
                      }}
                    />
                    {c.type ?? 'Encargo'} · <MoneyValue cents={c.cents} currency={c.currency} />
                  </label>
                ))
              ))}
          </fieldset>
        </FormPanel>
        <fieldset className="form-fields" disabled={locked}>
          <label>
            Motivo da conferência
            <input
              value={draft.reason}
              maxLength={500}
              onChange={(e) => change('reason', e.target.value)}
            />
          </label>
        </fieldset>
        {!hidden && !receipt && (
          <FinancialConfirmation
            key={epoch}
            triggerLabel="Revisar fatura"
            title="Confirmar composição da fatura"
            beforeOpen={prepare}
            onConfirm={confirm}
          >
            {review && (
              <BillPreview
                preview={review.preview}
                reason={review.reason}
                removalDescriptions={review.removalDescriptions}
                previousDates={{
                  closingDate: base.bill?.closingDate ?? null,
                  dueDate: base.bill?.dueDate ?? null,
                }}
              />
            )}
          </FinancialConfirmation>
        )}
      </form>
    </div>
  );
}
