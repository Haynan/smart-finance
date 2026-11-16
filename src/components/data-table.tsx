'use client';
import { type ReactNode } from 'react';
import { PrivateLink as Link } from '@/components/private-link';
import { tableFeatures, useTable, type ColumnDef } from '@tanstack/react-table';
import { CollectionState } from './collection-state';

const features = tableFeatures({});
export type DataTablePagination = {
  page: number;
  total: number;
  pageSize: number;
  previousHref: string | null;
  nextHref: string | null;
};
export type DataTableSelection<T> = {
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  isRowSelectable?: (row: T) => boolean;
  getRowLabel: (row: T) => string;
};
export function DataTable<T extends { id: string }>({
  rows,
  columns,
  card,
  caption,
  selection,
  pagination,
}: {
  rows: T[];
  columns: ColumnDef<typeof features, T>[];
  card: (row: T) => ReactNode;
  caption: string;
  selection?: DataTableSelection<T>;
  pagination?: DataTablePagination;
}) {
  const table = useTable({ features, columns, data: rows, getRowId: (row) => row.id });
  const eligible = rows.filter((row) => selection?.isRowSelectable?.(row) ?? true);
  const selected = eligible
    .filter((row) => selection?.selectedIds.includes(row.id))
    .map((row) => row.id);
  const check = (row: T) =>
    selection && (
      <label className="row-selection">
        <input
          type="checkbox"
          checked={selected.includes(row.id)}
          disabled={!eligible.includes(row)}
          onChange={() =>
            selection.onChange(
              selected.includes(row.id)
                ? selected.filter((id) => id !== row.id)
                : [...selected, row.id],
            )
          }
        />
        <span className="sr-only">Selecionar {selection.getRowLabel(row)}</span>
      </label>
    );
  return (
    <div className="data-collection">
      {selection && (
        <div className="selection-toolbar">
          {eligible.length > 0 && (
            <label className="page-selection">
              <input
                type="checkbox"
                checked={selected.length === eligible.length}
                ref={(node) => {
                  if (node)
                    node.indeterminate = selected.length > 0 && selected.length < eligible.length;
                }}
                onChange={(event) =>
                  selection.onChange(event.target.checked ? eligible.map((row) => row.id) : [])
                }
              />
              Selecionar esta página ({eligible.length}{' '}
              {eligible.length === 1 ? 'registro' : 'registros'})
            </label>
          )}
          <p role="status">
            {selected.length} {selected.length === 1 ? 'selecionado' : 'selecionados'} nesta página
          </p>
          {selected.length > 0 && (
            <button
              type="button"
              className="secondary-action"
              onClick={() => selection.onChange([])}
            >
              Limpar seleção
            </button>
          )}
          <p className="selection-scope">A seleção vale somente para esta página.</p>
        </div>
      )}
      {rows.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <table className="records-table" data-selectable={!!selection}>
            <caption>{caption}</caption>
            <thead>
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id}>
                  {selection && (
                    <th scope="col" className="selection-cell">
                      <span className="sr-only">Conferência</span>
                    </th>
                  )}
                  {group.headers.map((header) => (
                    <th scope="col" key={header.id}>
                      <table.FlexRender header={header} />
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <tr key={row.id} data-selected={selected.includes(row.id)}>
                  {selection && <td className="selection-cell">{check(row.original)}</td>}
                  {row.getAllCells().map((cell) => (
                    <td key={cell.id}>
                      <table.FlexRender cell={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="records-cards" aria-label={caption}>
            {rows.map((row) => (
              <li key={row.id} data-selected={selected.includes(row.id)}>
                {check(row)}
                {card(row)}
              </li>
            ))}
          </ul>
        </>
      )}
      {pagination && (
        <nav className="pagination" aria-label="Paginação dos registros">
          {pagination.previousHref ? (
            <Link className="action-link" href={pagination.previousHref}>
              Página anterior
            </Link>
          ) : (
            <span aria-disabled="true">Página anterior</span>
          )}
          <span>
            Página {pagination.page} de{' '}
            {Math.max(1, Math.ceil(pagination.total / pagination.pageSize))} · {pagination.total}{' '}
            registros no filtro
          </span>
          {pagination.nextHref ? (
            <Link className="action-link" href={pagination.nextHref}>
              Próxima página
            </Link>
          ) : (
            <span aria-disabled="true">Próxima página</span>
          )}
        </nav>
      )}
    </div>
  );
}
