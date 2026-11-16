import { ImportCollection } from './import-collection';
import { z } from 'zod';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { importBatchReadSchema } from '@/domain/imports';
import { shellQuery } from '@/domain/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { CollectionState } from '@/components/collection-state';

export default async function FileImports({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const shell = shellQuery(search);
  const href = (value: number) => `/app/importacoes?${shell}&pagina=${value}`;
  const [catalog, records] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    client
      .from('import_batches_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .order('created_at', { ascending: false })
      .order('id')
      .range((page - 1) * 20, page * 20 - 1),
  ]);
  const batches = z.array(importBatchReadSchema).safeParse(records.data);
  const last = Math.max(1, Math.ceil((records.count ?? 0) / 20));
  if (!records.error && records.count !== null && page > last) redirect(href(last));
  return (
    <section className="stack">
      <header className="page-title">
        <h2>Extratos importados de arquivos</h2>
      </header>
      <p>
        Use somente arquivos sintéticos. Importações não confirmam pagamentos nem alteram o saldo
        informado das contas.
      </p>
      <Link className="action-link" href={`/app/importacoes/nova?${shell}`}>
        Nova importação
      </Link>
      {records.error || records.count === null || !batches.success || !catalog ? (
        <CollectionState state="error" />
      ) : batches.data.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <ImportCollection
            rows={batches.data.map((batch) => ({
              ...batch,
              accountName:
                catalog.accounts.find((account) => account.id === batch.account_id)?.name ??
                'Conta indisponível',
            }))}
            shell={shell}
            pagination={{
              page,
              total: records.count,
              pageSize: 20,
              previousHref: page > 1 ? href(page - 1) : null,
              nextHref: page < last ? href(page + 1) : null,
            }}
          />
        </>
      )}
      <Link className="action-link" href={`/app/lancamentos?${shell}`}>
        Voltar aos lançamentos
      </Link>
    </section>
  );
}
