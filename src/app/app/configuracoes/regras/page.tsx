import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readClassificationRules } from '@/server/classification-rules';
import { readManualCatalog } from '@/server/manual-catalog';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { RuleSummary } from './rule-summary';
export default async function Rules({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    search = await searchParams;
  const page =
      typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
        ? Number(search.pagina)
        : 1,
    shell = shellQuery(search);
  const [catalog, rules] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    readClassificationRules(client, membership.household_id, page),
  ]);
  const href = (value: number) => `/app/configuracoes/regras?${shell}&pagina=${value}`;
  if (rules && page > rules.lastPage) redirect(href(rules.lastPage));
  return (
    <section>
      <h2>Regras locais de classificação</h2>
      <p>
        Reaproveite decisões por critérios claros. Sugestão é o padrão; automação é opcional e não
        confirma pagamentos.
      </p>
      <Link className="action-link" href={`/app/configuracoes/regras/nova?${shell}`}>
        Nova regra
      </Link>
      {!catalog || !rules ? (
        <CollectionState state="error" />
      ) : !rules.rows.length ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <ul className="purchase-list">
            {rules.rows.map((rule) => (
              <li key={rule.id}>
                <RuleSummary rule={rule} catalog={catalog} />
                <p>
                  {rule.active ? 'Ativa' : 'Desligada'} · Versão {rule.version}
                </p>
                <Link
                  className="action-link"
                  href={`/app/configuracoes/regras/${rule.id}?${shell}`}
                >
                  Ver regra<span className="sr-only">: {rule.name}</span>
                </Link>
              </li>
            ))}
          </ul>
          <nav aria-label="Paginação das regras">
            <p>
              Página {page} de {rules.lastPage} · {rules.count} regras
            </p>
            {page > 1 && (
              <Link className="action-link" href={href(page - 1)}>
                Página anterior
              </Link>
            )}
            {page < rules.lastPage && (
              <Link className="action-link" href={href(page + 1)}>
                Próxima página
              </Link>
            )}
          </nav>
        </>
      )}
      <Link className="action-link" href={`/app/configuracoes?${shell}`}>
        Voltar às configurações
      </Link>
    </section>
  );
}
