'use client';
import { DataTable, type DataTablePagination } from '@/components/data-table';
import { PrivateLink as Link } from '@/components/private-link';
import { MoneyValue } from '@/components/financial-fields';
import { Icon } from '@/components/ui/icon';
import { formatCivil } from '@/domain/dates/civil';
import type { CardBill, CardBillSource } from '@/domain/card-bills';
import { coverageLabels } from './bill-summary';

export function BillCollection({
  rows,
  query,
  pagination,
}: {
  rows: CardBill[];
  query: string;
  pagination: DataTablePagination;
}) {
  const link = (r: CardBill) => (
    <Link
      className="action-link icon-action"
      href={`/app/contas/faturas/${r.id}?${query}`}
      aria-label="Ver fatura"
      title="Ver fatura"
    >
      <Icon name="eye" />
    </Link>
  );
  return (
    <DataTable
      rows={rows}
      caption="Faturas conferidas"
      pagination={pagination}
      columns={[
        {
          id: 'due',
          header: 'Vencimento',
          cell: ({ row }) =>
            row.original.dueDate ? formatCivil(row.original.dueDate) : 'Não informado',
        },
        {
          id: 'total',
          header: 'Total declarado',
          cell: ({ row }) => <MoneyValue cents={row.original.totalCents} />,
        },
        {
          id: 'known',
          header: 'Soma conhecida',
          cell: ({ row }) => <MoneyValue cents={row.original.knownItemsCents} />,
        },
        {
          id: 'coverage',
          header: 'Composição',
          cell: ({ row }) => coverageLabels[row.original.coverageState],
        },
        { id: 'open', header: 'Consultar', cell: ({ row }) => link(row.original) },
      ]}
      card={(r) => (
        <div className="stack">
          <div className="collection-toolbar">
            <h3>{r.dueDate ? formatCivil(r.dueDate) : 'Vencimento não informado'}</h3>
            {link(r)}
          </div>
          <MoneyValue cents={r.totalCents} />
          <p>{coverageLabels[r.coverageState]}</p>
        </div>
      )}
    />
  );
}
export function BillSources({
  rows,
  query,
  pagination,
}: {
  rows: CardBillSource[];
  query: string;
  pagination: DataTablePagination;
}) {
  const link = (r: CardBillSource) => (
    <Link
      className="action-link"
      href={
        r.existingBillId
          ? `/app/contas/faturas/${r.existingBillId}?${query}`
          : `/app/contas/faturas/nova?${query}&fonte=${r.importedBillId}`
      }
    >
      {r.existingBillId ? 'Ver conferência' : 'Conferir fonte'}
    </Link>
  );
  return (
    <DataTable
      rows={rows.map((r) => ({ ...r, id: r.importedBillId }))}
      caption="Fontes de faturas importadas"
      pagination={pagination}
      columns={[
        { id: 'reference', header: 'Referência', accessorKey: 'externalId' },
        {
          id: 'due',
          header: 'Vencimento',
          cell: ({ row }) =>
            row.original.dueDate ? formatCivil(row.original.dueDate) : 'Não informado',
        },
        {
          id: 'total',
          header: 'Total original',
          cell: ({ row }) => (
            <MoneyValue
              cents={row.original.originalTotalCents}
              currency={row.original.originalCurrency}
            />
          ),
        },
        { id: 'open', header: 'Conferência', cell: ({ row }) => link(row.original) },
      ]}
      card={(r) => (
        <div className="stack">
          <h3 className="break-all">{r.externalId}</h3>
          <p>{r.dueDate ? formatCivil(r.dueDate) : 'Vencimento não informado'}</p>
          <MoneyValue cents={r.originalTotalCents} currency={r.originalCurrency} />
          {link(r)}
        </div>
      )}
    />
  );
}
