'use client';

import { DataTable, type DataTablePagination } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink } from '@/components/private-link';
import { formatCivil } from '@/domain/dates/civil';
import { calendarMonth, calendarRoute, calendarStatuses } from './calendar-query';

export type CalendarRow = {
  id: string;
  description: string;
  due_date: string;
  expected_cents: string | null;
  adjusted_due_cents?: string | null;
  estimated_cents: string | null;
  calendar_payment_status: string | null;
  reported_version?: number | null;
  reported_payment_id?: string | null;
};

export function CalendarPaymentStatus({ row }: { row: CalendarRow }) {
  const status =
    calendarStatuses[row.calendar_payment_status as keyof typeof calendarStatuses] ??
    'Situação indisponível';
  if (
    !row.reported_version ||
    (!row.reported_payment_id && row.calendar_payment_status === 'REPORTED')
  )
    return status;
  return (
    <span className="grid gap-1">
      <span>{status}</span>
      <span className="text-sm text-muted-foreground">
        {row.reported_payment_id ? 'Informe conciliado' : 'Informe aguardando conciliação'}
      </span>
    </span>
  );
}

export function CalendarAmount({ row }: { row: CalendarRow }) {
  return (
    <>
      <div>
        <dt>{row.expected_cents !== null ? 'Valor previsto' : 'Estimativa por ocorrência'}</dt>
        <dd>
          <MoneyValue cents={row.expected_cents ?? row.estimated_cents} />
        </dd>
      </div>
      {row.adjusted_due_cents && row.adjusted_due_cents !== row.expected_cents && (
        <div>
          <dt>Devido ajustado</dt>
          <dd>
            <MoneyValue cents={row.adjusted_due_cents} />
          </dd>
        </div>
      )}
    </>
  );
}

const weekDays = [
  ['Dom', 'Domingo'],
  ['Seg', 'Segunda-feira'],
  ['Ter', 'Terça-feira'],
  ['Qua', 'Quarta-feira'],
  ['Qui', 'Quinta-feira'],
  ['Sex', 'Sexta-feira'],
  ['Sáb', 'Sábado'],
];

function CalendarGrid({
  dayCounts,
  month,
  date,
  query,
}: Pick<Results, 'dayCounts' | 'month' | 'date' | 'query'>) {
  const { startDay, days } = calendarMonth(month);
  const counts = new Map(dayCounts?.map(({ due_date, total }) => [due_date, total]));
  return (
    <table className="w-full table-fixed border-collapse text-center text-sm">
      <caption className="sr-only">Dias do mês</caption>
      <thead>
        <tr>
          {weekDays.map(([short, name]) => (
            <th key={name} scope="col" className="py-2 font-normal text-muted-foreground">
              <span aria-hidden="true">{short}</span>
              <span className="sr-only">{name}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: Math.ceil((startDay + days) / 7) }, (_, week) => (
          <tr key={week}>
            {weekDays.map(([, name], index) => {
              const day = week * 7 + index - startDay + 1;
              if (day < 1 || day > days) return <td key={name} />;
              const iso = `${month}-${String(day).padStart(2, '0')}`;
              const params = new URLSearchParams(query);
              params.delete('pagina');
              params.set('dia', iso);
              const count = counts.get(iso);
              return (
                <td key={name} className="p-0">
                  <PrivateLink
                    href={`${calendarRoute}?${params}`}
                    aria-current={date === iso ? 'date' : undefined}
                    aria-label={
                      count
                        ? `${formatCivil(iso)} · ${count} ${count === 1 ? 'compromisso' : 'compromissos'}`
                        : formatCivil(iso)
                    }
                    className="grid min-h-11 content-center rounded-sm border border-transparent text-foreground hover:border-input aria-[current=date]:border-primary aria-[current=date]:bg-accent"
                  >
                    {day}
                    {count && (
                      <span className="mx-auto min-w-5 rounded-full bg-accent px-1 font-bold text-accent-foreground">
                        {count}
                      </span>
                    )}
                  </PrivateLink>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type Results = {
  rows: CalendarRow[];
  dayCounts: { due_date: string; total: number }[] | null;
  month: string;
  mode: 'list' | 'calendar';
  date: string | null;
  query: string;
  pagination: DataTablePagination;
};
export function CalendarResults({
  rows,
  dayCounts,
  month,
  mode,
  date,
  query,
  pagination,
}: Results) {
  const title = (row: CalendarRow) => (
    <PrivateLink
      className="action-link !inline-flex min-h-11 items-center break-words"
      href={`${calendarRoute}/${row.id}?${query}`}
    >
      {row.description}
    </PrivateLink>
  );
  return (
    <>
      {mode === 'calendar' && (
        <>
          {dayCounts === null && <p role="alert">Não foi possível consultar os totais por dia.</p>}
          <CalendarGrid dayCounts={dayCounts} month={month} date={date} query={query} />
        </>
      )}
      <DataTable
        rows={rows}
        caption="Vencimentos no período"
        pagination={pagination}
        columns={[
          { id: 'name', header: 'Compromisso', cell: ({ row }) => title(row.original) },
          {
            id: 'due',
            header: 'Vencimento',
            cell: ({ row }) => formatCivil(row.original.due_date),
          },
          {
            id: 'amount',
            header: 'Valor',
            cell: ({ row }) => (
              <dl>
                <CalendarAmount row={row.original} />
              </dl>
            ),
          },
          {
            id: 'status',
            header: 'Situação',
            cell: ({ row }) => <CalendarPaymentStatus row={row.original} />,
          },
        ]}
        card={(row) => (
          <article className="grid gap-2">
            <h3>{title(row)}</h3>
            <p>Vencimento {formatCivil(row.due_date)}</p>
            <dl>
              <CalendarAmount row={row} />
            </dl>
            <p>
              <CalendarPaymentStatus row={row} />
            </p>
          </article>
        )}
      />
    </>
  );
}
