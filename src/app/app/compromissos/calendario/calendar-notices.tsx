'use client';

import { DataTable, type DataTablePagination } from '@/components/data-table';
import { PrivateLink } from '@/components/private-link';
import { formatCivil } from '@/domain/dates/civil';
import { calendarRoute } from './calendar-query';

const noticeKinds = {
  DUE: 'Vencimento',
  MISSING_PAYMENT: 'Pendência de pagamento',
  REVIEW: 'Reajuste a revisar',
  CONSENT: 'Consentimento a revisar',
};
export type CalendarNotice = {
  id: string;
  kind: string;
  entity_id: string;
  label: string;
  event_on: string;
};

export function CalendarNotices({
  notices,
  query,
  pagination,
}: {
  notices: CalendarNotice[];
  query: string;
  pagination: DataTablePagination;
}) {
  const kind = (row: CalendarNotice) =>
    noticeKinds[row.kind as keyof typeof noticeKinds] ?? 'Aviso';
  const link = (row: CalendarNotice) => {
    const route =
      row.kind === 'CONSENT'
        ? '/app/configuracoes/conexoes'
        : row.kind === 'REVIEW'
          ? '/app/compromissos/recorrencias'
          : calendarRoute;
    return (
      <PrivateLink
        className="action-link !inline-flex min-h-11 items-center break-words"
        href={`${route}/${row.entity_id}?${query}`}
      >
        {row.label}
      </PrivateLink>
    );
  };
  return (
    <DataTable
      rows={notices}
      caption="Avisos internos"
      pagination={pagination}
      columns={[
        { id: 'kind', header: 'Aviso', cell: ({ row }) => kind(row.original) },
        { id: 'item', header: 'Registro', cell: ({ row }) => link(row.original) },
        { id: 'date', header: 'Data', cell: ({ row }) => formatCivil(row.original.event_on) },
      ]}
      card={(row) => (
        <article>
          <p>{kind(row)}</p>
          <h3>{link(row)}</h3>
          <p>{formatCivil(row.event_on)}</p>
        </article>
      )}
    />
  );
}
