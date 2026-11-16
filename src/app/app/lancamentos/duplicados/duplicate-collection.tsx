'use client';
import type { ComponentProps } from 'react';
import { DataTable } from '@/components/data-table';
import { PrivateLink as Link } from '@/components/private-link';
import { MoneyValue } from '@/components/financial-fields';
import { formatCivil } from '@/domain/dates/civil';
import { sourceLabels } from '../review-labels';
import { duplicateStateLabels } from '../duplicate-summary';
import type { DuplicateCandidate } from '@/domain/transaction-duplicates';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
type Evidence = Pick<
  DuplicateCandidate['first']['transaction'],
  'description' | 'date' | 'source' | 'cents'
>;
type Row = {
  id: string;
  effectiveState: DuplicateCandidate['effectiveState'];
  first: Evidence;
  second: Evidence;
};
export function DuplicateCollection({
  rows,
  query,
  pagination,
}: {
  rows: Row[];
  query: string;
  pagination: ComponentProps<typeof DataTable>['pagination'];
}) {
  const evidence = (side: Evidence) => (
    <div className="stack">
      <strong>{side.description}</strong>
      <p>
        {formatCivil(side.date)} · {sourceLabels[side.source]}
      </p>
      <div className="financial-value">
        <MoneyValue cents={side.cents} />
      </div>
    </div>
  );
  const detail = (row: Row) => (
    <Button
      asChild
      variant="ghost"
      size="icon"
      aria-label={`Comparar registros: ${row.first.description} / ${row.second.description}`}
      title={`Comparar registros: ${row.first.description} / ${row.second.description}`}
    >
      <Link href={`/app/lancamentos/duplicados/${row.id}?${query}`}>
        <Icon name="arrow-right" />
      </Link>
    </Button>
  );
  return (
    <DataTable
      rows={rows}
      caption="Possíveis duplicados"
      pagination={pagination}
      columns={[
        { id: 'first', header: 'Primeira origem', cell: ({ row }) => evidence(row.original.first) },
        {
          id: 'second',
          header: 'Segunda origem',
          cell: ({ row }) => evidence(row.original.second),
        },
        {
          id: 'state',
          header: 'Revisão de duplicidade',
          cell: ({ row }) => (
            <span className="status">{duplicateStateLabels[row.original.effectiveState]}</span>
          ),
        },
        { id: 'detail', header: 'Conferir', cell: ({ row }) => detail(row.original) },
      ]}
      card={(row) => (
        <div className="stack">
          <span className="status">{duplicateStateLabels[row.effectiveState]}</span>
          {evidence(row.first)}
          {evidence(row.second)}
          {detail(row)}
        </div>
      )}
    />
  );
}
