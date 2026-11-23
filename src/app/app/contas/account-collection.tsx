'use client';
import { DataTable } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { accountTypeLabels, categoryKindLabels } from '@/components/manual-summary';
import type { ManualCatalog } from '@/server/manual-catalog';
import { CategoryToggle } from './catalog-forms';
import { FormPanel } from '@/components/form-panel';
export function AccountCollection({ catalog }: { catalog: ManualCatalog }) {
  const owner = (row: ManualCatalog['accounts'][number]) =>
    row.ownership === 'JOINT'
      ? 'Conjunta'
      : (catalog.members.find((member) => member.id === row.ownerId)?.name ??
        'Titular não disponível');
  return (
    <DataTable
      rows={catalog.accounts}
      caption="Contas cadastradas"
      columns={[
        { accessorKey: 'name', header: 'Conta' },
        { id: 'type', header: 'Tipo', cell: ({ row }) => accountTypeLabels[row.original.type] },
        { id: 'owner', header: 'Titularidade', cell: ({ row }) => owner(row.original) },
        {
          id: 'balance',
          header: 'Saldo informado',
          cell: ({ row }) => (
            <div className="financial-value">
              <MoneyValue cents={row.original.balanceCents} />
            </div>
          ),
        },
      ]}
      card={(row) => (
        <>
          <h3>{row.name}</h3>
          <p>
            {accountTypeLabels[row.type]} · {owner(row)} · <MoneyValue cents={row.balanceCents} />
          </p>
        </>
      )}
    />
  );
}
export function CategoryCollection({ rows }: { rows: ManualCatalog['categories'] }) {
  return (
    <div className="stack">
      <DataTable
        rows={rows}
        caption="Categorias cadastradas"
        columns={[
          { accessorKey: 'name', header: 'Categoria' },
          {
            id: 'kind',
            header: 'Finalidade',
            cell: ({ row }) => categoryKindLabels[row.original.kind],
          },
          {
            id: 'state',
            header: 'Estado',
            cell: ({ row }) => (row.original.archived ? 'Arquivada' : 'Ativa'),
          },
        ]}
        card={(row) => (
          <>
            <h3>{row.name}</h3>
            <p>
              {categoryKindLabels[row.kind]} · {row.archived ? 'Arquivada' : 'Ativa'}
            </p>
          </>
        )}
      />
      <FormPanel className="disclosure" title="Arquivar ou reativar categorias">
        <div className="stack">
          {rows.map((row) => (
            <div key={`${row.id}:${row.version}`}>
              <CategoryToggle category={row} />
            </div>
          ))}
        </div>
      </FormPanel>
    </div>
  );
}
