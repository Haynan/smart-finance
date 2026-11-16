'use client';
import { useEffect, useRef, useState } from 'react';
import type { ReviewTransaction } from '@/domain/transaction-review';
import type { ManualCatalog } from '@/server/manual-catalog';
import type { RuleApplication, RuleRecord } from '@/domain/classification-rules';
import { RuleApplyForm } from '../configuracoes/regras/rule-controls';
import { formatCivil } from '@/domain/dates/civil';
import { MoneyValue } from '@/components/financial-fields';
import { economicLabels } from '@/components/manual-summary';
import { PrivateLink as Link } from '@/components/private-link';
import { DataTable } from '@/components/data-table';
import { FormPanel } from '@/components/form-panel';
import { ReviewEditor } from './review-editor';
import { sourceLabels, reviewLabels, responsibilityNames } from './review-labels';
import type { TransferRecord } from '@/domain/transfers';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
const ruleReasons: Record<RuleApplication['reasonCode'], string> = {
  SUGGESTION: 'Sugestão de regra para revisar',
  TIE: 'Empate entre regras; revisão manual',
  INCOME_REQUIRED: 'Renda confirmada necessária; revisão pendente',
  INVALID_ACTION: 'Classificação automática indisponível',
  ORIGIN_REVIEW: 'Origem requer revisão',
  APPLIED: 'Regra aplicada',
};

export function ReviewQueue({
  rows,
  catalog,
  query,
  applications = [],
  rule = null,
  transfers = [],
}: {
  rows: ReviewTransaction[];
  catalog: ManualCatalog;
  query: string;
  applications?: RuleApplication[];
  rule?: RuleRecord | null;
  transfers?: TransferRecord[];
}) {
  const [selectionState, setSelection] = useState({ query, ids: [] as string[] });
  const [receipt, setReceipt] = useState('');
  const receiptElement = useRef<HTMLParagraphElement>(null);
  const eligible = (row: ReviewTransaction) =>
    row.importUndoneAt === null && row.cents !== null && row.cents !== '0';
  const selected =
    selectionState.query === query
      ? selectionState.ids.filter((id) => rows.some((row) => row.id === id && eligible(row)))
      : [];
  if (selectionState.query !== query || selectionState.ids.length !== selected.length) {
    setSelection({ query, ids: selected });
  }
  const selection = rows.filter((row) => selected.includes(row.id) && eligible(row));
  useEffect(() => {
    if (!receipt || selection.length > 0) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) receiptElement.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [receipt, selection.length]);
  const categories = new Map(catalog.categories.map((category) => [category.id, category.name]));
  const applicationById = new Map(
    applications.map((application) => [application.transactionId, application]),
  );
  const title = (row: ReviewTransaction) => (
    <div className="flex min-w-0 items-start justify-between gap-3">
      <strong className="min-w-0 flex-1 line-clamp-2" title={row.description}>
        {row.description}
      </strong>
      <Button
        asChild
        variant="ghost"
        size="icon"
        aria-label={`Ver movimento: ${row.description}`}
        title={`Ver movimento: ${row.description}`}
      >
        <Link href={`/app/lancamentos/${row.id}?${query}`}>
          <Icon name="arrow-right" />
        </Link>
      </Button>
    </div>
  );
  const states = (row: ReviewTransaction) => (
    <div className="status-list">
      <span className="status">
        Banco: <span>{row.status === 'POSTED' ? 'Processado' : 'Pendente'}</span>
      </span>
      <span className="status">
        Revisão: <span>{reviewLabels[row.reviewState]}</span>
      </span>
      {row.needsReview && <span className="status">Alteração da origem a revisar</span>}
      {row.importUndoneAt && <span>Importação desfeita; classificação indisponível.</span>}
      {row.cents === null && <span>Conversão em BRL pendente; classificação indisponível.</span>}
      {applicationById.has(row.id) && (
        <span className="status">
          {applicationById.get(row.id)!.state === 'UNDONE'
            ? 'Aplicação de regra desfeita'
            : ruleReasons[applicationById.get(row.id)!.reasonCode]}
        </span>
      )}
      {transfers
        .filter((transfer) => [transfer.outgoing?.id, transfer.incoming?.id].includes(row.id))
        .map((transfer) => (
          <span key={transfer.id} className="status">
            {transfer.needsReview
              ? 'Vínculo com divergência a revisar'
              : transfer.state === 'PENDING_COUNTERPART'
                ? 'Contraparte pendente'
                : 'Operação vinculada'}
          </span>
        ))}
    </div>
  );
  const context = (row: ReviewTransaction) => (
    <div>
      <span>
        {formatCivil(row.date)} · {row.direction === 'OUT' ? 'Saída' : 'Entrada'}
      </span>
      <p>
        {row.accountName} · {sourceLabels[row.source]}
      </p>
    </div>
  );
  const classification = (row: ReviewTransaction) => (
    <div>
      <span>{economicLabels[row.economicType]}</span>
      <p>{categories.get(row.categoryId ?? '') ?? 'Sem categoria / revisar'}</p>
      <small>{responsibilityNames[row.responsibility]}</small>
    </div>
  );
  const associations = (row: ReviewTransaction) => {
    const application = applicationById.get(row.id);
    const operations = transfers.filter((transfer) =>
      [transfer.outgoing?.id, transfer.incoming?.id].includes(row.id),
    );
    return (
      <details className="disclosure">
        <summary>Origem e vínculos</summary>
        <div className="stack">
          {application && (
            <Link href={`/app/lancamentos/${row.id}?${query}`}>
              Ver regra e revisão deste movimento
            </Link>
          )}
          {operations.map((transfer) => (
            <Link key={transfer.id} href={`/app/lancamentos/${row.id}/vinculo?${query}`}>
              Conferir operação e contraparte
            </Link>
          ))}
          <Link href={`/app/lancamentos/duplicados?${query}&lancamento=${row.id}`}>
            Revisar coincidências deste movimento
          </Link>
        </div>
      </details>
    );
  };
  return (
    <div className="stack">
      {receipt && (
        <p ref={receiptElement} role="status" tabIndex={-1}>
          {receipt}
        </p>
      )}
      {selection.length > 0 && (
        <FormPanel defaultOpen title={`Classificar selecionados (${selection.length})`}>
          <p>
            {selection.length} {selection.length === 1 ? 'selecionado' : 'selecionados'} nesta
            página.
          </p>
          {rule && (
            <RuleApplyForm
              key={`rule:${query}:${rule.id}:${selected.join(',')}`}
              rule={rule}
              rows={selection}
              catalog={catalog}
              onSaved={() =>
                setReceipt('Regra aplicada aos selecionados. Nenhum pagamento foi confirmado.')
              }
            />
          )}
          <ReviewEditor
            key={`${query}:${selected.join(',')}`}
            rows={selection}
            catalog={catalog}
            onSaved={() =>
              setReceipt('Classificação registrada. Os pagamentos permanecem como estavam.')
            }
          />
        </FormPanel>
      )}
      <DataTable
        rows={rows}
        caption="Lançamentos por data de caixa"
        selection={
          rows.length
            ? {
                selectedIds: selected,
                onChange: (ids) => setSelection({ query, ids }),
                isRowSelectable: eligible,
                getRowLabel: (row) => row.description,
              }
            : undefined
        }
        columns={[
          { id: 'movement', header: 'Movimento', cell: ({ row }) => title(row.original) },
          { id: 'context', header: 'Data e conta', cell: ({ row }) => context(row.original) },
          {
            id: 'amount',
            header: 'Valor',
            cell: ({ row }) => (
              <div className="financial-value">
                <MoneyValue cents={row.original.cents} />
              </div>
            ),
          },
          { id: 'states', header: 'Conferências', cell: ({ row }) => states(row.original) },
          {
            id: 'classification',
            header: 'Classificação',
            cell: ({ row }) => (
              <div className="stack">
                {classification(row.original)}
                {associations(row.original)}
              </div>
            ),
          },
        ]}
        card={(row) => (
          <div className="stack">
            {title(row)}
            <div className="financial-value">
              <MoneyValue cents={row.cents} />
            </div>
            {context(row)}
            {states(row)}
            {classification(row)}
            {associations(row)}
          </div>
        )}
      />
    </div>
  );
}
