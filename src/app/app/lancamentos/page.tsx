import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readTransactionReview } from '@/server/transaction-review';
import { parseReviewFilters, reviewQuery } from '@/domain/transaction-review';
import { formatPeriod } from '@/domain/dates/civil';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { ReviewFilterForm } from './review-filters';
import { ReviewQueue } from './review-queue';
import { z } from 'zod';
import { readClassificationRule, readRuleApplications } from '@/server/classification-rules';
import { readCurrentTransfers } from '@/server/transfers';

export default async function Transactions({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const today = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    timeZone: 'America/Fortaleza',
  }).format(new Date());
  const parsed = parseReviewFilters(search, today);
  if (!parsed.success)
    return (
      <section>
        <h2>Lançamentos por data de caixa</h2>
        <p role="alert">Filtros inválidos. Confira o período, a busca e os estados selecionados.</p>
        <Link className="action-link" href={`/app/lancamentos?${shellQuery(search)}`}>
          Limpar filtros de revisão
        </Link>
      </section>
    );
  const filters = parsed.data;
  const shell = shellQuery({ ...search, periodo: filters.period.slice(0, 7) });
  const query = (page: number) => {
    const params = new URLSearchParams(shell);
    if (typeof search.regra === 'string' && z.uuid().safeParse(search.regra).success)
      params.set('regra', search.regra);
    for (const [key, value] of new URLSearchParams(reviewQuery({ ...filters, page })))
      params.set(key, value);
    return params.toString();
  };
  const [catalog, records] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    readTransactionReview(client, membership.household_id, filters),
  ]);
  if (records && filters.page > records.lastPage)
    redirect(`/app/lancamentos?${query(records.lastPage)}`);
  const [applications, rule, transfers] = await Promise.all([
    records
      ? readRuleApplications(
          client,
          membership.household_id,
          records.rows.map((row) => row.id),
        )
      : null,
    typeof search.regra === 'string' && z.uuid().safeParse(search.regra).success
      ? readClassificationRule(client, membership.household_id, search.regra)
      : null,
    records
      ? readCurrentTransfers(
          client,
          membership.household_id,
          records.rows.map((row) => row.id),
        )
      : null,
  ]);
  return (
    <section className="stack">
      <header className="page-title">
        <div>
          <h2>Lançamentos por data de caixa</h2>
          <p>{formatPeriod(filters.period.slice(0, 7))} · Confira banco e revisão separadamente.</p>
        </div>
        <div className="page-actions">
          <Link className="action-link" href={`/app/lancamentos/novo?${shell}`}>
            Novo lançamento manual
          </Link>
          <details className="disclosure">
            <summary>Mais ações</summary>
            <nav className="page-actions" aria-label="Ações dos lançamentos">
              <Link
                className="action-link"
                href={`/app/lancamentos/duplicados?${query(filters.page)}`}
              >
                Revisar possíveis duplicados
              </Link>
              <Link className="action-link" href={`/app/configuracoes/regras?${shell}`}>
                Regras locais de classificação
              </Link>
              <Link className="action-link" href={`/app/contas?${shell}`}>
                Contas e categorias
              </Link>
              <Link className="action-link" href={`/app/configuracoes/conexoes?${shell}`}>
                Histórico das conexões
              </Link>
              <Link className="action-link" href={`/app/importacoes?${shell}`}>
                Importar extrato sintético
              </Link>
            </nav>
          </details>{' '}
        </div>
      </header>

      {!catalog || !records ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ReviewFilterForm
            filters={filters}
            catalog={catalog}
            perspective={typeof search.perspectiva === 'string' ? search.perspectiva : 'casal'}
            ruleId={rule?.id}
            clearHref={`/app/lancamentos?${shell}${rule ? `&regra=${rule.id}` : ''}`}
          />
          {applications === null && (
            <p role="alert">
              Não foi possível consultar sugestões e aplicações de regras. O histórico financeiro
              permanece preservado.
            </p>
          )}
          {transfers === null && (
            <p role="alert">
              Não foi possível consultar os vínculos entre movimentos. Os originais permanecem
              preservados.
            </p>
          )}
          {search.regra !== undefined && !rule && (
            <p role="alert">
              A regra selecionada não está disponível. Escolha uma regra válida antes de aplicar.
            </p>
          )}
          {rule && (
            <p>
              Aplicação explícita da regra {rule.name}, versão {rule.version}. Selecione somente os
              lançamentos que deseja revisar.
            </p>
          )}

          {records.rows.length ? (
            <ReviewQueue
              key={query(filters.page)}
              rows={records.rows}
              catalog={catalog}
              query={query(filters.page)}
              applications={applications ?? []}
              transfers={transfers ?? []}
              rule={rule}
            />
          ) : (
            <CollectionState state="empty" />
          )}
          <nav className="pagination" aria-label="Paginação dos lançamentos">
            <p>
              Página {filters.page} de {records.lastPage} · {records.count} registros · até 50 por
              página
            </p>
            {filters.page > 1 && (
              <Link className="action-link" href={`/app/lancamentos?${query(filters.page - 1)}`}>
                Página anterior
              </Link>
            )}
            {filters.page < records.lastPage && (
              <Link className="action-link" href={`/app/lancamentos?${query(filters.page + 1)}`}>
                Próxima página
              </Link>
            )}
          </nav>
          <details className="disclosure">
            <summary>Como interpretar os registros</summary>
            <p>
              Data do movimento não substitui competência do consumo. Estado bancário, classificação
              e pagamento são conferências separadas. A lista mostra apenas os registros desta
              página, sem total financeiro parcial.
            </p>
          </details>
        </>
      )}
    </section>
  );
}
