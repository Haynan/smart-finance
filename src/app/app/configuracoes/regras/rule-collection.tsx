'use client';
import type { ComponentProps } from 'react';
import { DataTable } from '@/components/data-table';
import { PrivateLink as Link } from '@/components/private-link';
import type { RuleRecord } from '@/domain/classification-rules';
import { economicLabels } from '@/components/manual-summary';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
export function RuleCollection({
  rows,
  shell,
  pagination,
}: {
  rows: RuleRecord[];
  shell: string;
  pagination: ComponentProps<typeof DataTable>['pagination'];
}) {
  const mode = (row: RuleRecord) =>
    row.mode === 'AUTO' ? 'Automática, somente novos elegíveis' : 'Sugestão';
  const detail = (row: RuleRecord) => (
    <Button
      asChild
      variant="ghost"
      size="icon"
      aria-label={`Ver regra: ${row.name}`}
      title={`Ver regra: ${row.name}`}
    >
      <Link href={`/app/configuracoes/regras/${row.id}?${shell}`}>
        <Icon name="arrow-right" />
      </Link>
    </Button>
  );
  return (
    <DataTable
      rows={rows}
      caption="Regras locais de classificação"
      pagination={pagination}
      columns={[
        { accessorKey: 'name', header: 'Regra' },
        { accessorKey: 'priority', header: 'Prioridade' },
        { id: 'mode', header: 'Aplicação', cell: ({ row }) => mode(row.original) },
        {
          id: 'state',
          header: 'Estado',
          cell: ({ row }) => (
            <span className="status">{row.original.active ? 'Ativa' : 'Desligada'}</span>
          ),
        },
        {
          id: 'classification',
          header: 'Tipo proposto',
          cell: ({ row }) => economicLabels[row.original.classification.economicType],
        },
        { id: 'detail', header: 'Detalhe', cell: ({ row }) => detail(row.original) },
      ]}
      card={(row) => (
        <div className="stack">
          <div className="collection-toolbar">
            <h3>{row.name}</h3>
            <span className="status">{row.active ? 'Ativa' : 'Desligada'}</span>
          </div>
          <p>
            Prioridade {row.priority} · {mode(row)}
          </p>
          <p>
            {economicLabels[row.classification.economicType]} · Versão {row.version}
          </p>
          {detail(row)}
        </div>
      )}
    />
  );
}
