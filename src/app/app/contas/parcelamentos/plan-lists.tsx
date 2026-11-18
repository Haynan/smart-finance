'use client';

import { DataTable, type DataTablePagination } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { CardPurchaseOccurrence, CardPurchasePlan } from '@/server/card-purchase-plans';

export function PlanList({
  rows,
  query,
  pagination,
}: {
  rows: (CardPurchasePlan & { cardName: string })[];
  query: string;
  pagination: DataTablePagination;
}) {
  const detail = (p: CardPurchasePlan) => (
    <Link className="action-link" href={`/app/contas/parcelamentos/${p.id}?${query}`}>
      {p.description}
    </Link>
  );
  return (
    <DataTable
      rows={rows}
      caption="Compras parceladas"
      pagination={pagination}
      columns={[
        {
          id: 'purchase',
          header: 'Compra',
          cell: ({ row }) => (
            <>
              {detail(row.original)}
              <p>{row.original.cardName}</p>
            </>
          ),
        },
        {
          id: 'total',
          header: 'Total contratado',
          cell: ({ row }) => <MoneyValue cents={row.original.total_cents} />,
        },
        { id: 'parts', header: 'Parcelas', accessorKey: 'installment_count' },
        {
          id: 'end',
          header: 'Último vencimento',
          cell: ({ row }) => formatCivil(row.original.last_due_date),
        },
      ]}
      card={(p) => (
        <div className="stack">
          <h3>{detail(p)}</h3>
          <p>{p.cardName}</p>
          <p>
            {p.installment_count} parcelas · Até {formatCivil(p.last_due_date)}
          </p>
          <MoneyValue cents={p.total_cents} />
        </div>
      )}
    />
  );
}

export function OccurrenceList({
  planId,
  rows,
  query,
  pagination,
}: {
  planId: string;
  rows: CardPurchaseOccurrence[];
  query: string;
  pagination: DataTablePagination;
}) {
  const detail = (p: CardPurchaseOccurrence) => (
    <Link
      className="action-link icon-action"
      href={`/app/compromissos/${p.effective_obligation_id}?${query}`}
      aria-label={`Ver parcela ${p.sequence}`}
      title="Ver parcela"
    >
      <Icon name="eye" />
    </Link>
  );
  const match = (p: CardPurchaseOccurrence) => (
    <Link
      className="action-link icon-action"
      href={`/app/contas/parcelamentos/${planId}/${p.id}?${query}`}
      aria-label={`Conferir referência da parcela ${p.sequence}`}
      title="Conferir referência"
    >
      <Icon name="link" />
    </Link>
  );
  return (
    <DataTable
      rows={rows}
      caption="Parcelas da compra"
      pagination={pagination}
      columns={[
        { id: 'sequence', header: 'Parcela', accessorKey: 'sequence' },
        {
          id: 'period',
          header: 'Competência',
          cell: ({ row }) => formatPeriod(row.original.period.slice(0, 7)),
        },
        { id: 'due', header: 'Vencimento', cell: ({ row }) => formatCivil(row.original.due_date) },
        {
          id: 'amount',
          header: 'Valor',
          cell: ({ row }) => <MoneyValue cents={row.original.total_cents} />,
        },
        {
          id: 'open',
          header: 'Consultar',
          cell: ({ row }) => (
            <div className="flex flex-wrap gap-2">
              {detail(row.original)}
              {match(row.original)}
            </div>
          ),
        },
      ]}
      card={(p) => (
        <div className="stack">
          <div className="collection-toolbar">
            <h3>Parcela {p.sequence}</h3>
            <div className="flex flex-wrap gap-2">
              {detail(p)}
              {match(p)}
            </div>
          </div>
          <p>
            {formatPeriod(p.period.slice(0, 7))} · Vence {formatCivil(p.due_date)}
          </p>
          <MoneyValue cents={p.total_cents} />
        </div>
      )}
    />
  );
}
