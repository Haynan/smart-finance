import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readDuplicateCandidates } from '@/server/transaction-duplicates';
import { duplicateFiltersSchema } from '@/domain/transaction-duplicates';
import { shellQuery } from '@/domain/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { MoneyValue } from '@/components/financial-fields';
import { VisibilityField } from '@/components/privacy';
import { CollectionState } from '@/components/collection-state';
import { duplicateStateLabels } from '../duplicate-summary';
import { formatCivil } from '@/domain/dates/civil';
import { sourceLabels } from '../review-labels';

export default async function DuplicateList({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams,
    rawPage = search.duplicadosPagina ?? '1';
  const filters = duplicateFiltersSchema.safeParse({
    page: typeof rawPage === 'string' && /^[1-9]\d{0,5}$/.test(rawPage) ? Number(rawPage) : rawPage,
    state: search.estado === undefined ? 'OPEN' : search.estado || undefined,
    accountId: search.conta || undefined,
    transactionId: search.lancamento || undefined,
  });
  const query = new URLSearchParams(shellQuery(search));
  for (const key of [
    'pagina',
    'busca',
    'conta',
    'origem',
    'bancario',
    'revisao',
    'responsabilidade',
    'regra',
    'estado',
    'lancamento',
  ])
    if (typeof search[key] === 'string') query.set(key, search[key]);
  const href = (page: number) => {
    const params = new URLSearchParams(query);
    params.set('duplicadosPagina', String(page));
    return `/app/lancamentos/duplicados?${params}`;
  };
  if (!filters.success)
    return (
      <section>
        <h2>Revisar possíveis duplicados</h2>
        <p role="alert">Filtros inválidos. Confira conta, estado e página da revisão.</p>
        <Link className="action-link" href={`/app/lancamentos/duplicados?${shellQuery(search)}`}>
          Limpar filtros de duplicidade
        </Link>
      </section>
    );
  const [records, catalog] = await Promise.all([
    readDuplicateCandidates(client, membership.household_id, filters.data),
    readManualCatalog(client, membership.household_id),
  ]);
  if (records && filters.data.page > records.lastPage) redirect(href(records.lastPage));
  return (
    <section>
      <h2>Revisar possíveis duplicados</h2>
      <p>
        Coincidência de data, valor ou descrição não prova que é a mesma operação. Compare origens e
        vínculos antes de decidir.
      </p>
      {!records || !catalog ? (
        <CollectionState state="error" />
      ) : (
        <>
          <form method="get" aria-label="Filtrar possíveis duplicados" className="history-filters">
            {[...query]
              .filter(([key]) => !['estado', 'conta', 'ocultar'].includes(key))
              .map(([key, value]) => (
                <input key={key} type="hidden" name={key} value={value} />
              ))}
            <VisibilityField />
            <label>
              Estado da revisão de duplicidade
              <select name="estado" defaultValue={filters.data.state ?? ''}>
                <option value="">Todos os estados</option>
                {Object.entries(duplicateStateLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Conta da coincidência
              <select name="conta" defaultValue={filters.data.accountId ?? ''}>
                <option value="">Todas as contas</option>
                {catalog.accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">Aplicar filtros de duplicidade</button>
          </form>
          {!records.rows.length ? (
            <CollectionState state="empty" />
          ) : (
            <ul className="purchase-list">
              {records.rows.map((candidate) => (
                <li key={candidate.id}>
                  <h3>{duplicateStateLabels[candidate.effectiveState]}</h3>
                  {[candidate.first, candidate.second].map((side) => (
                    <p key={side.transaction.id}>
                      {side.transaction.description} · {formatCivil(side.transaction.date)} ·{' '}
                      {sourceLabels[side.transaction.source]} ·{' '}
                      <MoneyValue cents={side.transaction.cents} />
                    </p>
                  ))}
                  <Link
                    className="action-link"
                    href={`/app/lancamentos/duplicados/${candidate.id}?${new URLSearchParams(href(filters.data.page).split('?')[1])}`}
                  >
                    Comparar registros
                    <span className="sr-only">
                      : {candidate.first.transaction.description} /{' '}
                      {candidate.second.transaction.description}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <nav aria-label="Paginação de possíveis duplicados">
            <p>
              Página {filters.data.page} de {records.lastPage} · {records.count} coincidências · até
              50 por página
            </p>
            {filters.data.page > 1 && (
              <Link className="action-link" href={href(filters.data.page - 1)}>
                Coincidências anteriores
              </Link>
            )}
            {filters.data.page < records.lastPage && (
              <Link className="action-link" href={href(filters.data.page + 1)}>
                Próximas coincidências
              </Link>
            )}
          </nav>
        </>
      )}
      <Link className="action-link" href={`/app/lancamentos?${query}`}>
        Voltar aos lançamentos filtrados
      </Link>
    </section>
  );
}
