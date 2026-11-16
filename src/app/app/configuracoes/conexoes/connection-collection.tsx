'use client';
import type { ReactNode } from 'react';
import { DataTable } from '@/components/data-table';
import { PrivateLink as Link } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
type Row = {
  id: string;
  name: string;
  owner: string;
  mode: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  lastSuccess: string | null;
  statusDetails: ReactNode;
};
const states = { ACTIVE: 'Ativa', PAUSED: 'Pausada', ARCHIVED: 'Arquivada' };
function when(value: string | null) {
  return value
    ? new Intl.DateTimeFormat('pt-BR', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'America/Fortaleza',
      }).format(new Date(value))
    : 'Nenhuma importação concluída';
}
export function ConnectionCollection({ rows }: { rows: Row[] }) {
  const detail = (row: Row) => (
    <Button
      asChild
      variant="ghost"
      size="icon"
      aria-label={`Histórico importado: ${row.name}`}
      title={`Histórico importado: ${row.name}`}
    >
      <Link href={`/app/configuracoes/conexoes/${row.id}`}>
        <Icon name="arrow-right" />
      </Link>
    </Button>
  );
  const status = (row: Row) => (
    <div className="status-list">
      <span className="status">{states[row.status]}</span>
      {row.statusDetails}
    </div>
  );
  return (
    <DataTable
      rows={rows}
      caption="Conexões cadastradas"
      columns={[
        { accessorKey: 'name', header: 'Integração' },
        { accessorKey: 'owner', header: 'Titular' },
        { accessorKey: 'mode', header: 'Ambiente' },
        { id: 'state', header: 'Estado', cell: ({ row }) => status(row.original) },
        {
          id: 'date',
          header: 'Última importação (Fortaleza)',
          cell: ({ row }) => when(row.original.lastSuccess),
        },
        { id: 'detail', header: 'Histórico', cell: ({ row }) => detail(row.original) },
      ]}
      card={(row) => (
        <div className="stack">
          <div className="collection-toolbar">
            <h3>{row.name}</h3>
            {status(row)}
          </div>
          <p>
            {row.owner} · {row.mode}
          </p>
          <p>{when(row.lastSuccess)}</p>
          {detail(row)}
        </div>
      )}
    />
  );
}
