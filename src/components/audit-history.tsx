'use client';
import { PrivateLink as Link } from '@/components/private-link';
import { DataTable } from './data-table';
import type { Tables } from '@/server/db/database.types';
import { auditLabel } from '@/domain/audit';
import { Button } from './ui/button';
import { Icon } from './ui/icon';

type Event = Pick<Tables<'audit_events'>, 'id' | 'action' | 'reason' | 'created_at' | 'reverses'>;
function when(date: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Fortaleza',
  }).format(new Date(date));
}
export function AuditHistory({
  rows,
  page,
  total,
  previousHref,
  nextHref,
  returnHref,
}: {
  rows: Event[];
  page: number;
  total: number;
  previousHref: string | null;
  nextHref: string | null;
  returnHref: string;
}) {
  const detail = (row: Event) => (
    <Button
      asChild
      variant="ghost"
      size="icon"
      aria-label={`Ver alteração de ${when(row.created_at)}`}
      title={`Ver alteração de ${when(row.created_at)}`}
    >
      <Link
        href={`/app/configuracoes/historico/${row.id}?voltar=${encodeURIComponent(returnHref)}`}
      >
        <Icon name="arrow-right" />
      </Link>
    </Button>
  );
  return (
    <DataTable
      rows={rows}
      caption="Alterações registradas"
      pagination={{ page, total, pageSize: 5, previousHref, nextHref }}
      columns={[
        {
          accessorKey: 'created_at',
          header: 'Quando (Fortaleza)',
          cell: ({ row }) => (
            <time className="whitespace-nowrap" dateTime={row.original.created_at}>
              {when(row.original.created_at)}
            </time>
          ),
        },
        {
          accessorKey: 'action',
          header: 'Alteração',
          cell: ({ row }) => (
            <>
              {auditLabel(row.original.action)}
              {row.original.reverses && ' · Reversão'}
            </>
          ),
        },
        {
          accessorKey: 'reason',
          header: 'Motivo',
          cell: ({ row }) => <p>{row.original.reason}</p>,
        },
        { id: 'detail', header: 'Detalhe', cell: ({ row }) => detail(row.original) },
      ]}
      card={(row) => (
        <>
          <h3>
            {auditLabel(row.action)}
            {row.reverses && ' · Reversão'}
          </h3>
          <p>
            <time dateTime={row.created_at}>{when(row.created_at)}</time>
          </p>
          <p>Motivo: {row.reason}</p>
          {detail(row)}
        </>
      )}
    />
  );
}
