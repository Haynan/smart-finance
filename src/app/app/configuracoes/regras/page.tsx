import { RuleCollection } from './rule-collection';
import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readClassificationRules } from '@/server/classification-rules';
import { readManualCatalog } from '@/server/manual-catalog';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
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
      <PageHeader
        title="Regras de classificação"
        actions={
          <Button asChild size="icon" aria-label="Nova regra" title="Nova regra">
            <Link href={`/app/configuracoes/regras/nova?${shell}`}>
              <Icon name="plus" />
            </Link>
          </Button>
        }
      />
      <ContentPanel title="Regras cadastradas" flush>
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
      </ContentPanel>
      <Button
        asChild
        variant="outline"
        size="icon"
        aria-label="Voltar às configurações"
        title="Voltar às configurações"
      >
        <Link href={`/app/configuracoes?${shell}`}>
          <Icon name="arrow-left" />
        </Link>
      </Button>
    </section>
  );
}
