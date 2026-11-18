import { notFound } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readCardBills, readCardBillSources } from '@/server/card-bills';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { PrivateLink as Link } from '@/components/private-link';
import { VisibilityField } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { BillCollection, BillSources } from './bill-collection';
import { billPage, billQuery } from './bill-navigation';
export default async function CardBills({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    search = await searchParams,
    query = billQuery(search);
  for (const key of ['fonte', 'itensPagina', 'comprasPagina']) query.delete(key);
  const catalog = await readManualCatalog(client, membership.household_id),
    accounts = catalog?.accounts.filter((a) => a.type === 'CREDIT_CARD') ?? [];
  const account = search.conta ? accounts.find((a) => a.id === search.conta) : accounts[0];
  if (catalog && search.conta && !account) notFound();
  const page = billPage(search.pagina),
    sourcePage = billPage(search.fontesPagina);
  if (account) query.set('conta', account.id);
  const [bills, sources] = account
    ? await Promise.all([
        readCardBills(client, membership.household_id, { accountId: account.id, page }),
        readCardBillSources(client, membership.household_id, {
          accountId: account.id,
          page: sourcePage,
        }),
      ])
    : [null, null];
  const href = (key: string, value: number) => {
    const next = new URLSearchParams(query);
    next.set(key, String(value));
    return `/app/contas/faturas?${next}`;
  };
  const pagination = (key: string, current: number, count: number, last: number) => ({
    page: current,
    total: count,
    pageSize: 50,
    previousHref: current > 1 ? href(key, current - 1) : null,
    nextHref: current < last ? href(key, current + 1) : null,
  });
  return (
    <section className="stack">
      <PageHeader
        title="Faturas dos cartões"
        actions={
          <>
            <Link
              className="action-link icon-action"
              href={`/app/contas?${query}`}
              aria-label="Voltar às contas"
              title="Voltar às contas"
            >
              <Icon name="arrow-left" />
            </Link>
            {account && (
              <Button
                asChild
                size="icon"
                aria-label="Nova fatura manual"
                title="Nova fatura manual"
              >
                <Link href={`/app/contas/faturas/nova?${query}`}>
                  <Icon name="plus" />
                </Link>
              </Button>
            )}
          </>
        }
      />
      {!catalog ? (
        <CollectionState state="error" />
      ) : !accounts.length ? (
        <ContentPanel>
          <p>Cadastre um cartão para conferir faturas.</p>
          <Link className="action-link" href={`/app/contas?${query}`}>
            Ver contas
          </Link>
        </ContentPanel>
      ) : (
        <>
          <form
            className="collection-toolbar"
            aria-label="Escolher cartão"
            action="/app/contas/faturas"
          >
            <label>
              Cartão
              <select name="conta" defaultValue={account?.id}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            {['periodo', 'perspectiva'].map(
              (k) => query.has(k) && <input key={k} type="hidden" name={k} value={query.get(k)!} />,
            )}
            <VisibilityField />
            <Button
              type="submit"
              variant="outline"
              size="icon"
              aria-label="Mostrar faturas do cartão"
              title="Mostrar faturas do cartão"
            >
              <Icon name="filter" />
            </Button>
          </form>
          {!bills || !sources ? (
            <CollectionState state="error" />
          ) : (
            <>
              <ContentPanel title="Faturas conferidas" flush>
                <BillCollection
                  rows={bills.rows}
                  query={query.toString()}
                  pagination={pagination('pagina', page, bills.count, bills.lastPage)}
                />
              </ContentPanel>
              <ContentPanel
                title="Fontes importadas"
                description="A integração informa dados; a conferência é manual."
                flush
              >
                <BillSources
                  rows={sources.rows}
                  query={query.toString()}
                  pagination={pagination(
                    'fontesPagina',
                    sourcePage,
                    sources.count,
                    sources.lastPage,
                  )}
                />
              </ContentPanel>
            </>
          )}
        </>
      )}
    </section>
  );
}
