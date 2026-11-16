'use client';
import type { ComponentProps } from 'react';
import { DataTable } from '@/components/data-table';
import { PrivateLink as Link } from '@/components/private-link';
import { MoneyValue } from '@/components/financial-fields';
import { formatCivil } from '@/domain/dates/civil';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
type Purchase = { id: string; description: string; due_date: string; total: string | null };
export function PurchaseCollection({
  rows,
  query,
  pagination,
}: {
  rows: Purchase[];
  query: string;
  pagination: ComponentProps<typeof DataTable>['pagination'];
}) {
  const detail = (row: Purchase) => (
    <Button
      asChild
      variant="ghost"
      size="icon"
      aria-label={`Ver compra: ${row.description}`}
      title={`Ver compra: ${row.description}`}
    >
      <Link href={`/app/compromissos/${row.id}?${query}`}>
        <Icon name="arrow-right" />
      </Link>
    </Button>
  );
  return (
    <DataTable
      rows={rows}
      caption="Compras por competência"
      pagination={pagination}
      columns={[
        { accessorKey: 'description', header: 'Compra' },
        { id: 'due', header: 'Vencimento', cell: ({ row }) => formatCivil(row.original.due_date) },
        {
          id: 'amount',
          header: 'Valor',
          cell: ({ row }) => (
            <div className="financial-value">
              <MoneyValue cents={row.original.total} />
            </div>
          ),
        },
        { id: 'detail', header: 'Detalhe', cell: ({ row }) => detail(row.original) },
      ]}
      card={(row) => (
        <div className="stack">
          <div className="collection-toolbar">
            <h3>{row.description}</h3>
            <MoneyValue cents={row.total} />
          </div>
          <p>Vencimento {formatCivil(row.due_date)}</p>
          {detail(row)}
        </div>
      )}
    />
  );
}
