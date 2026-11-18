'use client';

import { DataTable, type DataTablePagination } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink } from '@/components/private-link';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { Database } from '@/server/db/database.types';

const payment = {
  PLANNED: 'Prevista',
  OPEN: 'Em aberto',
  PARTIAL: 'Parcialmente quitada',
  SETTLED: 'Quitada',
};
export const responsibilityStatusLabels = {
  AWAITING_CHARGE: 'Aguardando cobrança',
  UNAVAILABLE: 'Rateio indisponível',
  PROJECTED: 'Rateio projetado',
  APPROVED: 'Rateio confirmado',
};

type OccurrenceRow = Pick<
  Database['public']['Views']['recurrence_occurrences_read']['Row'],
  | 'id'
  | 'period'
  | 'due_date'
  | 'original_due_date'
  | 'original_amount_cents'
  | 'regular_cents'
  | 'estimated_cents'
  | 'charge_cents'
  | 'expected_cents'
  | 'paid_cents'
  | 'obligation_id'
  | 'payment_status'
  | 'overdue'
  | 'responsibility_status'
>;
const shownPeriod = (row: OccurrenceRow) => formatPeriod(row.period.slice(0, 7));

function Dates({ row }: { row: OccurrenceRow }) {
  return (
    <>
      <div>
        <dt>Vencimento</dt>
        <dd>{formatCivil(row.due_date)}</dd>
      </div>
      {row.original_due_date !== row.due_date && (
        <div>
          <dt>Vencimento original</dt>
          <dd>{formatCivil(row.original_due_date)}</dd>
        </div>
      )}
    </>
  );
}

function Amounts({ row }: { row: OccurrenceRow }) {
  const valueLabel = row.charge_cents !== null ? 'Cobrança confirmada' : 'Valor regular';
  const showOriginal = row.original_amount_cents !== (row.expected_cents ?? row.estimated_cents);
  return (
    <>
      {row.expected_cents !== null && (
        <div>
          <dt>{valueLabel}</dt>
          <dd>
            <MoneyValue cents={row.expected_cents} />
          </dd>
        </div>
      )}
      {showOriginal && (
        <div>
          <dt>Valor original</dt>
          <dd>
            <MoneyValue cents={row.original_amount_cents} />
          </dd>
        </div>
      )}
      {row.regular_cents === null && (
        <div>
          <dt>Estimativa por ocorrência</dt>
          <dd>
            <MoneyValue cents={row.estimated_cents} />
          </dd>
        </div>
      )}
      {row.paid_cents && row.paid_cents !== '0' && (
        <div>
          <dt>Valor pago</dt>
          <dd>
            <MoneyValue cents={row.paid_cents} />
          </dd>
        </div>
      )}
    </>
  );
}

function Status({ row, shell }: { row: OccurrenceRow; shell: string }) {
  const href = new URLSearchParams(shell);
  href.set('periodo', row.period.slice(0, 7));
  return (
    <div className="grid gap-1">
      <p>{payment[row.payment_status as keyof typeof payment] ?? 'Estado indisponível'}</p>
      {row.overdue && <p>Vencida</p>}
      <p>
        {responsibilityStatusLabels[
          row.responsibility_status as keyof typeof responsibilityStatusLabels
        ] ?? 'Rateio indisponível'}
      </p>
      {row.obligation_id && (
        <PrivateLink
          className="action-link !inline-flex min-h-11 items-center"
          href={`/app/compromissos/${row.obligation_id}?${href}`}
        >
          Ver compromisso
        </PrivateLink>
      )}
    </div>
  );
}

export function OccurrenceCollection({
  rows,
  pagination,
  shell,
}: {
  rows: OccurrenceRow[];
  pagination: DataTablePagination;
  shell: string;
}) {
  return (
    <DataTable
      rows={rows}
      caption="Ocorrências da recorrência"
      pagination={pagination}
      columns={[
        { id: 'period', header: 'Competência', cell: ({ row }) => shownPeriod(row.original) },
        {
          id: 'due',
          header: 'Datas',
          cell: ({ row }) => (
            <dl>
              <Dates row={row.original} />
            </dl>
          ),
        },
        {
          id: 'value',
          header: 'Valores',
          cell: ({ row }) => (
            <dl>
              <Amounts row={row.original} />
            </dl>
          ),
        },
        {
          id: 'status',
          header: 'Situação',
          cell: ({ row }) => <Status row={row.original} shell={shell} />,
        },
      ]}
      card={(row) => (
        <article className="stack">
          <h3>{shownPeriod(row)}</h3>
          <dl>
            <Dates row={row} />
            <Amounts row={row} />
          </dl>
          <Status row={row} shell={shell} />
        </article>
      )}
    />
  );
}
