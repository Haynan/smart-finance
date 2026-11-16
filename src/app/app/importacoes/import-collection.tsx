'use client';
import type { ComponentProps } from 'react';
import { DataTable } from '@/components/data-table';
import { PrivateLink as Link } from '@/components/private-link';
import type { ImportBatchRecord } from '@/domain/imports';
type Row = ImportBatchRecord & { accountName: string };
const states = { APPLYING: 'Em andamento', COMPLETE: 'Concluída', UNDONE: 'Desfeita' };
function when(value: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Fortaleza',
  }).format(new Date(value));
}
export function ImportCollection({
  rows,
  shell,
  pagination,
}: {
  rows: Row[];
  shell: string;
  pagination: ComponentProps<typeof DataTable>['pagination'];
}) {
  const progress = (row: Row) => (
    <div>
      <p>
        {Math.min(row.next_ordinal - 1, row.total_rows)} de {row.total_rows} registros processados
      </p>
      <small>
        {row.inserted} novos · {row.unchanged} já conhecidos · {row.review} em revisão ·{' '}
        {row.candidates} possíveis coincidências
      </small>
    </div>
  );
  const actions = (row: Row) => (
    <div className="page-actions">
      <Link href={`/app/importacoes/${row.id}?${shell}`}>Ver resumo da importação</Link>
      {row.state === 'APPLYING' && (
        <Link href={`/app/importacoes/nova?${shell}&retomar=${row.id}`}>
          Continuar com o mesmo arquivo
        </Link>
      )}
    </div>
  );
  return (
    <DataTable
      rows={rows}
      caption="Extratos importados de arquivos"
      pagination={pagination}
      columns={[
        {
          id: 'source',
          header: 'Conta e formato',
          cell: ({ row }) => `${row.original.accountName} · ${row.original.format}`,
        },
        {
          id: 'date',
          header: 'Criada em (Fortaleza)',
          cell: ({ row }) => (
            <time dateTime={row.original.created_at}>{when(row.original.created_at)}</time>
          ),
        },
        {
          id: 'state',
          header: 'Situação',
          cell: ({ row }) => <span className="status">{states[row.original.state]}</span>,
        },
        { id: 'progress', header: 'Processamento', cell: ({ row }) => progress(row.original) },
        { id: 'detail', header: 'Ações', cell: ({ row }) => actions(row.original) },
      ]}
      card={(row) => (
        <div className="stack" data-testid={`file-import-${row.id}`}>
          <div className="collection-toolbar">
            <h3>
              {row.accountName} · {row.format}
            </h3>
            <span className="status">{states[row.state]}</span>
          </div>
          <time dateTime={row.created_at}>{when(row.created_at)} (Fortaleza)</time>
          {progress(row)}
          {actions(row)}
        </div>
      )}
    />
  );
}
