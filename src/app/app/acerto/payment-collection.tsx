'use client';
import type { ComponentProps } from 'react';
import { DataTable } from '@/components/data-table';
import { PrivateLink as Link } from '@/components/private-link';
import { MoneyValue } from '@/components/financial-fields';
import { formatCivil } from '@/domain/dates/civil';
import { paymentStatusLabels } from '@/components/payment-summary';
import type { PaymentStatus } from '@/domain/money/payments';
type Row = { id: string; amount: string; paid_on: string; status: PaymentStatus };
export function PaymentCollection({
  rows,
  shell,
  pagination,
}: {
  rows: Row[];
  shell: string;
  pagination: ComponentProps<typeof DataTable>['pagination'];
}) {
  const detail = (row: Row) => (
    <Link href={`/app/acerto/pagamentos/${row.id}?${shell}`}>Ver pagamento</Link>
  );
  return (
    <DataTable
      rows={rows}
      caption="Pagamentos registrados"
      pagination={pagination}
      columns={[
        {
          id: 'state',
          header: 'Estado do pagamento',
          cell: ({ row }) => (
            <span className="status">{paymentStatusLabels[row.original.status]}</span>
          ),
        },
        {
          id: 'date',
          header: 'Data de caixa',
          cell: ({ row }) => formatCivil(row.original.paid_on),
        },
        {
          id: 'amount',
          header: 'Valor',
          cell: ({ row }) => (
            <div className="financial-value">
              <MoneyValue cents={row.original.amount} />
            </div>
          ),
        },
        { id: 'detail', header: 'Detalhe', cell: ({ row }) => detail(row.original) },
      ]}
      card={(row) => (
        <div className="stack">
          <div className="collection-toolbar">
            <h4>{paymentStatusLabels[row.status]}</h4>
            <MoneyValue cents={row.amount} />
          </div>
          <p>Caixa em {formatCivil(row.paid_on)}</p>
          {detail(row)}
        </div>
      )}
    />
  );
}
