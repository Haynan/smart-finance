'use client';
import { useState } from 'react';
import type { ReviewTransaction } from '@/domain/transaction-review';
import type { ManualCatalog } from '@/server/manual-catalog';
import { formatCivil } from '@/domain/dates/civil';
import { MoneyValue } from '@/components/financial-fields';
import { economicLabels } from '@/components/manual-summary';
import { PrivateLink as Link } from '@/components/private-link';
import { ReviewEditor } from './review-editor';
import { sourceLabels, reviewLabels, responsibilityNames } from './review-labels';
export function ReviewQueue({
  rows,
  catalog,
  query,
}: {
  rows: ReviewTransaction[];
  catalog: ManualCatalog;
  query: string;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const selection = rows.filter((row) => selected.includes(row.id));
  return (
    <>
      <p>
        {selection.length} {selection.length === 1 ? 'selecionado' : 'selecionados'} nesta página.
      </p>
      <p>A seleção vale somente para esta página; mudar filtros ou página inicia outra seleção.</p>
      <ul className="purchase-list">
        {rows.map((row) => (
          <li key={row.id}>
            <label className="flex min-h-12 items-center gap-2">
              <input
                type="checkbox"
                aria-label={`Selecionar ${row.description}`}
                disabled={row.importUndoneAt !== null || row.cents === null}
                checked={selected.includes(row.id)}
                onChange={(event) =>
                  setSelected((current) =>
                    event.target.checked
                      ? [...current, row.id]
                      : current.filter((id) => id !== row.id),
                  )
                }
              />
              Selecionar
            </label>
            <h3>{row.description}</h3>
            <p>
              {formatCivil(row.date)} · {row.direction === 'OUT' ? 'Saída' : 'Entrada'} ·{' '}
              {row.accountName}
            </p>
            <MoneyValue cents={row.cents} />
            <dl>
              <dt>Estado bancário</dt>
              <dd>{row.status === 'POSTED' ? 'Processado' : 'Pendente'}</dd>
              <dt>Revisão</dt>
              <dd>
                {reviewLabels[row.reviewState]}
                {row.needsReview ? ' · Alteração da origem a revisar' : ''}
              </dd>
              <dt>Origem</dt>
              <dd>{sourceLabels[row.source]}</dd>
              <dt>Tipo econômico</dt>
              <dd>{economicLabels[row.economicType]}</dd>
              <dt>Categoria</dt>
              <dd>
                {catalog.categories.find((category) => category.id === row.categoryId)?.name ??
                  'Sem categoria / revisar'}
              </dd>
              <dt>Responsabilidade financeira</dt>
              <dd>{responsibilityNames[row.responsibility]}</dd>
            </dl>
            {row.importUndoneAt && (
              <p>Importação desfeita. Origem preservada; classificação indisponível.</p>
            )}
            {row.cents === null && <p>Conversão em BRL pendente; classificação indisponível.</p>}
            <Link className="action-link" href={`/app/lancamentos/${row.id}?${query}`}>
              Ver movimento<span className="sr-only">: {row.description}</span>
            </Link>
          </li>
        ))}
      </ul>
      {selection.length > 0 && (
        <ReviewEditor
          key={selection.map((row) => `${row.id}:${row.version}`).join(',')}
          rows={selection}
          catalog={catalog}
        />
      )}
    </>
  );
}
