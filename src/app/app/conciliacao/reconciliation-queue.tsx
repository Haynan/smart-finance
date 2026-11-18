'use client';

import { DataTable, type DataTablePagination } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil } from '@/domain/dates/civil';
import type { ReconciliationTargets } from '@/domain/payment-match';
import { targetHref } from './reconciliation-query';

type Target = ReconciliationTargets['rows'][number];
export const targetLabels = {
  OPEN: 'Em aberto',
  PARTIAL: 'Parcialmente quitada',
  REPORTED: 'Aguardando conciliação',
};

function State({ row }: { row: Target }) {
  return (
    <div className="grid gap-1">
      <p>{targetLabels[row.status]}</p>
      {row.reported && row.status !== 'REPORTED' && <p>Pagamento informado</p>}
    </div>
  );
}

export function ReconciliationQueue({
  rows,
  shell,
  pagination,
}: {
  rows: Target[];
  shell: string;
  pagination: DataTablePagination;
}) {
  const detail = (row: Target) => (
    <Button
      asChild
      variant="ghost"
      size="icon"
      aria-label={`Conferir pagamentos: ${row.description}`}
      title="Conferir pagamentos"
    >
      <PrivateLink href={targetHref(row.id, shell, pagination.page)}>
        <Icon name="arrow-right" />
      </PrivateLink>
    </Button>
  );
  return (
    <DataTable
      caption="Obrigações para conciliar"
      rows={rows}
      pagination={pagination}
      columns={[
        { accessorKey: 'description', header: 'Obrigação' },
        { id: 'due', header: 'Vencimento', cell: ({ row }) => formatCivil(row.original.dueDate) },
        {
          id: 'open',
          header: 'Saldo a conciliar',
          cell: ({ row }) => <MoneyValue cents={row.original.openCents} />,
        },
        { id: 'status', header: 'Situação', cell: ({ row }) => <State row={row.original} /> },
        { id: 'detail', header: 'Conferir', cell: ({ row }) => detail(row.original) },
      ]}
      card={(row) => (
        <article className="stack">
          <h3 className="break-words">{row.description}</h3>
          <dl>
            <div>
              <dt>Vencimento</dt>
              <dd>{formatCivil(row.dueDate)}</dd>
            </div>
            <div>
              <dt>Saldo a conciliar</dt>
              <dd>
                <MoneyValue cents={row.openCents} />
              </dd>
            </div>
          </dl>
          <State row={row} />
          {detail(row)}
        </article>
      )}
    />
  );
}
