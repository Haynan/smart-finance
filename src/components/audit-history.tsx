'use client';
import Link from 'next/link';
import { DataTable } from './data-table';
import type { Tables } from '@/server/db/database.types';

type Event = Pick<Tables<'audit_events'>, 'id' | 'action' | 'reason' | 'created_at' | 'reverses'>;
export function auditLabel(action: string) {
  return action === 'household.rename'
    ? 'Nome da família'
    : action === 'sharing.accept'
      ? 'Aceite de compartilhamento'
      : action === 'income.confirm'
        ? 'Renda confirmada'
        : action === 'commitment.create'
          ? 'Compra registrada'
          : 'Alteração registrada';
}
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
    <Link
      className="action-link"
      href={`/app/configuracoes/historico/${row.id}?voltar=${encodeURIComponent(returnHref)}`}
    >
      Ver alteração<span className="sr-only"> de {when(row.created_at)}</span>
    </Link>
  );
  return (
    <DataTable
      key={returnHref}
      rows={rows}
      caption="Alterações registradas"
      page={page}
      total={total}
      pageSize={5}
      previousHref={previousHref}
      nextHref={nextHref}
      columns={[
        {
          accessorKey: 'created_at',
          header: 'Quando (Fortaleza)',
          cell: ({ row }) => (
            <time dateTime={row.original.created_at}>{when(row.original.created_at)}</time>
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
        { accessorKey: 'reason', header: 'Motivo' },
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
