'use client';
import { useState, type ReactNode } from 'react';
import { PrivateLink as Link } from '@/components/private-link';
import { tableFeatures, useTable, type ColumnDef } from '@tanstack/react-table';
import { CollectionState } from './collection-state';

const features = tableFeatures({});
export function DataTable<T extends { id: string }>({
  rows,
  columns,
  card,
  caption,
  page,
  total,
  pageSize,
  previousHref,
  nextHref,
}: {
  rows: T[];
  columns: ColumnDef<typeof features, T>[];
  card: (row: T) => ReactNode;
  caption: string;
  page: number;
  total: number;
  pageSize: number;
  previousHref: string | null;
  nextHref: string | null;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const table = useTable({ features, columns, data: rows, getRowId: (row) => row.id });
  const toggle = (id: string) =>
    setSelected((old) => (old.includes(id) ? old.filter((value) => value !== id) : [...old, id]));
  const check = (id: string) => (
    <label className="row-selection">
      <input type="checkbox" checked={selected.includes(id)} onChange={() => toggle(id)} />
      <span className="sr-only">Selecionar registro {id}</span>
    </label>
  );
  return (
    <div className="data-collection">
      <p>
        Seleção para conferência somente nesta página. Ao mudar os filtros ou a página, a seleção é
        limpa.
      </p>
      {rows.length > 0 && (
        <label className="page-selection">
          <input
            type="checkbox"
            checked={selected.length === rows.length}
            onChange={(event) => setSelected(event.target.checked ? rows.map((row) => row.id) : [])}
          />
          Selecionar esta página ({rows.length} {rows.length === 1 ? 'registro' : 'registros'})
        </label>
      )}
      <p role="status">
        {selected.length} {selected.length === 1 ? 'selecionado' : 'selecionados'} nesta página
      </p>
      {selected.length > 0 && (
        <button type="button" onClick={() => setSelected([])}>
          Limpar seleção
        </button>
      )}
      {rows.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <table className="records-table">
            <caption>{caption}</caption>
            <thead>
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id}>
                  <th scope="col">
                    <span className="sr-only">Conferência</span>
                  </th>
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
                <tr key={row.id}>
                  <td>{check(row.id)}</td>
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
              <li key={row.id}>
                {check(row.id)}
                {card(row)}
              </li>
            ))}
          </ul>
        </>
      )}
      <nav className="pagination" aria-label="Paginação dos registros">
        {previousHref ? (
          <Link className="action-link" href={previousHref}>
            Página anterior
          </Link>
        ) : (
          <span aria-disabled="true">Página anterior</span>
        )}
        <span>
          Página {page} de {Math.max(1, Math.ceil(total / pageSize))} · {total} registros no filtro
        </span>
        {nextHref ? (
          <Link className="action-link" href={nextHref}>
            Próxima página
          </Link>
        ) : (
          <span aria-disabled="true">Próxima página</span>
        )}
      </nav>
    </div>
  );
}
