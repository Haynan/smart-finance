import { RuleCollection } from './rule-collection';
import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readClassificationRules } from '@/server/classification-rules';
import { readManualCatalog } from '@/server/manual-catalog';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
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
    <section className="stack">
      <header className="page-title">
        <h2>Regras locais de classificação</h2>
      </header>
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
          <RuleCollection
            rows={rules.rows}
            shell={shell}
            pagination={{
              page,
              total: rules.count,
              pageSize: 50,
              previousHref: page > 1 ? href(page - 1) : null,
              nextHref: page < rules.lastPage ? href(page + 1) : null,
            }}
          />
        </>
      )}
      <Link className="action-link" href={`/app/configuracoes?${shell}`}>
        Voltar às configurações
      </Link>
    </section>
  );
}
