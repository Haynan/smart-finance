'use client';

import { DataTable, type DataTablePagination } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink } from '@/components/private-link';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { recurrenceKinds, recurrenceRoute } from './recurrence-summary';

type RecurrenceRow = {
  id: string;
  description: string;
  kind: string;
  first_due_date: string;
  regular_cents: string | null;
  estimated_cents: string | null;
};
type ChargeRow = { id: string; period: string; cents: string };

export function RecurrenceCollection({
  rows,
  query,
  pagination,
}: {
  rows: RecurrenceRow[];
  query: string;
  pagination: DataTablePagination;
}) {
  const name = (row: RecurrenceRow) => (
    <PrivateLink
      className="action-link !inline-flex min-h-11 items-center break-words"
      href={`${recurrenceRoute}/${row.id}?${query}`}
    >
      {row.description}
    </PrivateLink>
  );
  const kind = (row: RecurrenceRow) => recurrenceKinds[row.kind as keyof typeof recurrenceKinds];
  const value = (row: RecurrenceRow) =>
    row.kind === 'VARIABLE' && row.estimated_cents === null ? (
      'Sem estimativa'
    ) : (
      <MoneyValue cents={row.kind === 'VARIABLE' ? row.estimated_cents : row.regular_cents} />
    );
  return (
    <DataTable
      rows={rows}
      caption="Recorrências cadastradas"
      pagination={pagination}
      columns={[
        { id: 'name', header: 'Nome', cell: ({ row }) => name(row.original) },
        { id: 'kind', header: 'Tipo', cell: ({ row }) => kind(row.original) },
        {
          id: 'due',
          header: 'Primeiro vencimento',
          cell: ({ row }) => formatCivil(row.original.first_due_date),
        },
        {
          id: 'value',
          header: 'Valor regular ou estimativa por ocorrência',
          cell: ({ row }) => value(row.original),
        },
      ]}
      card={(row) => (
        <article>
          <h3>{name(row)}</h3>
          <dl>
            <div>
              <dt>Tipo</dt>
              <dd>{kind(row)}</dd>
            </div>
            <div>
              <dt>Primeiro vencimento</dt>
              <dd>{formatCivil(row.first_due_date)}</dd>
            </div>
            <div>
              <dt>{row.kind === 'VARIABLE' ? 'Estimativa por ocorrência' : 'Valor regular'}</dt>
              <dd>{value(row)}</dd>
            </div>
          </dl>
        </article>
      )}
    />
  );
}

export function ChargeCollection({
  rows,
  pagination,
}: {
  rows: ChargeRow[];
  pagination: DataTablePagination;
}) {
  return (
    <DataTable
      rows={rows}
      caption="Cobranças por competência"
      pagination={pagination}
      columns={[
        {
          id: 'period',
          header: 'Competência',
          cell: ({ row }) => formatPeriod(row.original.period.slice(0, 7)),
        },
        {
          id: 'value',
          header: 'Valor da cobrança',
          cell: ({ row }) => <MoneyValue cents={row.original.cents} />,
        },
      ]}
      card={(row) => (
        <dl>
          <div>
            <dt>Competência</dt>
            <dd>{formatPeriod(row.period.slice(0, 7))}</dd>
          </div>
          <div>
            <dt>Valor da cobrança</dt>
            <dd>
              <MoneyValue cents={row.cents} />
            </dd>
          </div>
        </dl>
      )}
    />
  );
}
