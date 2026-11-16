import { z } from 'zod';
import { notFound } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import {
  readCardBill,
  readCardBillItems,
  readCardBillCandidates,
  readCardBillSource,
} from '@/server/card-bills';
import { PageHeader } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { CardBillEditor } from '../bill-editor';
import { billPage, billQuery } from '../bill-navigation';
export default async function CardBillDetail({
  params,
  searchParams,
}: {
  params: Promise<{ billId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    { billId } = await params;
  if (!z.uuid().safeParse(billId).success) notFound();
  const search = await searchParams,
    query = billQuery(search),
    itemPage = billPage(search.itensPagina),
    candidatePage = billPage(search.comprasPagina);
  const [bill, catalog] = await Promise.all([
    readCardBill(client, membership.household_id, billId),
    readManualCatalog(client, membership.household_id),
  ]);
  if (!bill) notFound();
  query.set('conta', bill.accountId);
  const [items, candidates, source] = await Promise.all([
    readCardBillItems(client, membership.household_id, { billId, page: itemPage }),
    readCardBillCandidates(client, membership.household_id, {
      accountId: bill.accountId,
      page: candidatePage,
    }),
    bill.importedBillId
      ? readCardBillSource(client, membership.household_id, bill.importedBillId)
      : null,
  ]);
  const account = catalog?.accounts.find(
    (a) => a.id === bill.accountId && a.type === 'CREDIT_CARD',
  );
  return (
    <section className="stack">
      <PageHeader
        title="Detalhe da fatura"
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
      {!catalog || !account || !items || !candidates || (bill.importedBillId && !source) ? (
        <CollectionState state="error" />
      ) : (
        <CardBillEditor
          key={billId}
          bill={bill}
          source={source}
          account={account}
          catalog={catalog}
          items={items}
          candidates={candidates}
          itemPage={itemPage}
          candidatePage={candidatePage}
          query={query.toString()}
        />
      )}
    </section>
  );
}
