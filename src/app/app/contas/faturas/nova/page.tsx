import { notFound } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readCardBillCandidates, readCardBillSource } from '@/server/card-bills';
import { PageHeader } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { CardBillEditor } from '../bill-editor';
import { billPage, billQuery } from '../bill-navigation';
export default async function NewCardBill({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    search = await searchParams,
    query = billQuery(search),
    candidatePage = billPage(search.comprasPagina);
  const catalog = await readManualCatalog(client, membership.household_id);
  const account = catalog?.accounts.find((a) => a.id === search.conta && a.type === 'CREDIT_CARD');
  if (catalog && !account) notFound();
  const source =
    typeof search.fonte === 'string'
      ? await readCardBillSource(client, membership.household_id, search.fonte)
      : null;
  if (search.fonte && (!source || source.accountId !== account?.id)) notFound();
  const candidates = account
    ? await readCardBillCandidates(client, membership.household_id, {
        accountId: account.id,
        page: candidatePage,
      })
    : null;
  return (
    <section className="stack">
      <PageHeader
        title="Nova fatura"
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/contas/faturas?${query}`}
            aria-label="Voltar às faturas"
            title="Voltar às faturas"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      {!catalog || !account || !candidates ? (
        <CollectionState state="error" />
      ) : (
        <CardBillEditor
          key={`${account.id}:${source?.importedBillId ?? 'manual'}`}
          bill={null}
          source={source}
          account={account}
          catalog={catalog}
          items={{ rows: [], count: 0, lastPage: 1 }}
          candidates={candidates}
          itemPage={1}
          candidatePage={candidatePage}
          query={query.toString()}
        />
      )}
    </section>
  );
}
