import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { manualTransaction } from '@/server/manual-transaction';
import { ManualSummary } from '@/components/manual-summary';
import { PurchaseSummary } from '@/components/purchase-summary';
import { CollectionState } from '@/components/collection-state';
import { shellQuery } from '@/domain/navigation';
import { approvalSchema } from '@/domain/money/responsibility';

export default async function ManualDetail({
  params,
  searchParams,
}: {
  params: Promise<{ transactionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { transactionId } = await params;
  if (!z.uuid().safeParse(transactionId).success) notFound();
  const [row, links, catalog] = await Promise.all([
    client
      .from('transactions_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', transactionId)
      .maybeSingle(),
    client
      .from('transaction_obligation_links_read')
      .select('obligation_id,cents')
      .eq('household_id', membership.household_id)
      .eq('transaction_id', transactionId),
    readManualCatalog(client, membership.household_id),
  ]);
  if (!row.error && !row.data) notFound();
  const link = links.data?.[0];
  const record = row.data ? manualTransaction(row.data, link?.obligation_id ?? null) : null;
  const obligation = link?.obligation_id
    ? await client
        .from('obligations_read')
        .select('snapshot')
        .eq('household_id', membership.household_id)
        .eq('id', link.obligation_id)
        .maybeSingle()
    : null;
  const approval = approvalSchema.safeParse(obligation?.data?.snapshot);
  const search = await searchParams;
  const shell = shellQuery(search);
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina) ? search.pagina : '1';
  return (
    <section>
      <h2>Detalhe do movimento</h2>
      {!catalog ||
      row.error ||
      links.error ||
      !record?.success ||
      (link && (obligation?.error || !approval.success)) ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ManualSummary entry={record.data} catalog={catalog} status={record.data.status} />
          {approval.success && (
            <>
              <h3>Responsabilidade financeira da compra vinculada</h3>
              <PurchaseSummary
                approval={approval.data}
                names={
                  approval.data.members.map(
                    (id) =>
                      catalog.members.find((m) => m.id === id)?.name ?? 'Integrante não disponível',
                  ) as [string, string]
                }
              />
            </>
          )}
        </>
      )}
      <Link className="action-link" href={`/app/lancamentos?${shell}&pagina=${page}`}>
        Voltar aos lançamentos
      </Link>
      <Link className="action-link" href={`/app/configuracoes?tipo=transaction.manual&${shell}`}>
        Histórico de lançamentos
      </Link>
    </section>
  );
}
