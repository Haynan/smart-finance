'use client';

import { DataTable, type DataTablePagination } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil } from '@/domain/dates/civil';
import type { MonthlyPlan } from '@/domain/monthly-plan';
import type { ExpectedIncome } from './monthly-plan-form';
import { budgetHref } from './monthly-plan-query';

type Category = MonthlyPlan['categories']['rows'][number];
const limit = (category: Category) =>
  category.limitCents === null ? (
    'Sem limite cadastrado'
  ) : (
    <MoneyValue cents={category.limitCents} />
  );

export function MonthlyCategories({
  rows,
  pagination,
}: {
  rows: Category[];
  pagination: DataTablePagination;
}) {
  return (
    <DataTable
      rows={rows.map((row) => ({ ...row, id: row.id ?? 'sem-categoria' }))}
      caption="Consumo por competência"
      pagination={pagination}
      columns={[
        { accessorKey: 'name', header: 'Categoria' },
        { id: 'limit', header: 'Limite do mês', cell: ({ row }) => limit(row.original) },
        {
          id: 'known',
          header: 'Consumo conhecido',
          cell: ({ row }) => <MoneyValue cents={row.original.knownCents} />,
        },
        {
          id: 'estimated',
          header: 'Consumo estimado',
          cell: ({ row }) => <MoneyValue cents={row.original.estimatedCents} />,
        },
        { accessorKey: 'unknownCount', header: 'Valores a confirmar' },
      ]}
      card={(row) => (
        <article className="grid gap-2">
          <h3 className="break-words">{row.name}</h3>
          <dl>
            <div>
              <dt>Limite do mês</dt>
              <dd>{limit(row)}</dd>
            </div>
            <div>
              <dt>Consumo conhecido</dt>
              <dd>
                <MoneyValue cents={row.knownCents} />
              </dd>
            </div>
            <div>
              <dt>Consumo estimado</dt>
              <dd>
                <MoneyValue cents={row.estimatedCents} />
              </dd>
            </div>
            {row.unknownCount > 0 && (
              <div>
                <dt>Valores a confirmar</dt>
                <dd>{row.unknownCount}</dd>
              </div>
            )}
          </dl>
        </article>
      )}
    />
  );
}

export function ExpectedIncomes({
  rows,
  pagination,
  shell,
  categoryPage,
  editable,
}: {
  rows: ExpectedIncome[];
  pagination: DataTablePagination;
  shell: string;
  categoryPage: number;
  editable: boolean;
}) {
  const edit = (row: ExpectedIncome) =>
    editable && (
      <Button
        asChild
        variant="ghost"
        size="icon"
        aria-label={`Editar receita: ${row.description}`}
        title={`Editar receita: ${row.description}`}
      >
        <PrivateLink href={budgetHref(shell, categoryPage, pagination.page, row.id)}>
          <Icon name="edit" />
        </PrivateLink>
      </Button>
    );
  return (
    <DataTable
      rows={rows}
      caption="Receitas previstas"
      pagination={pagination}
      columns={[
        { accessorKey: 'description', header: 'Descrição' },
        {
          id: 'date',
          header: 'Data prevista',
          cell: ({ row }) => formatCivil(row.original.expectedOn),
        },
        {
          id: 'value',
          header: 'Valor previsto',
          cell: ({ row }) => <MoneyValue cents={row.original.cents} />,
        },
        ...(editable
          ? [
              {
                id: 'edit',
                header: 'Editar',
                cell: ({ row }: { row: { original: ExpectedIncome } }) => edit(row.original),
              },
            ]
          : []),
      ]}
      card={(row) => (
        <article className="grid gap-2">
          <h3 className="break-words">{row.description}</h3>
          <p>{formatCivil(row.expectedOn)}</p>
          <MoneyValue cents={row.cents} />
          {edit(row)}
        </article>
      )}
    />
  );
}
