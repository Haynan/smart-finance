import { redirect } from 'next/navigation';
import { CollectionReadError } from '@/components/collection-read-error';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { formatPeriod } from '@/domain/dates/civil';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { reconciliationTargetsSchema } from '@/domain/payment-match';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { queueHref, readPage, type Search } from './reconciliation-query';
import { ReconciliationQueue } from './reconciliation-queue';

export default async function Reconciliation({ searchParams }: { searchParams: Promise<Search> }) {
  const { client } = await privatePage();
  const search = await searchParams;
  const month =
    typeof search.periodo === 'string'
      ? search.periodo
      : new Intl.DateTimeFormat('sv-SE', {
          year: 'numeric',
          month: '2-digit',
          timeZone: TIME_ZONE,
        }).format(new Date());
  const period = incomePeriod.safeParse(`${month}-01`);
  if (!period.success)
    return (
      <section className="stack">
        <PageHeader title="Conciliação" />
        <p role="alert">Use o campo Período para selecionar um mês válido.</p>
      </section>
    );
  const shell = shellQuery({ ...search, periodo: month });
  const page = readPage(search.pagina);
  const read = await client.rpc('list_reconciliation_targets', {
    p_period: period.data,
    p_page: page,
  });
  const result = parseResult(read.error ? null : read.data, reconciliationTargetsSchema);
  const queue = result.ok && result.data.page === page ? result.data : null;
  const last = Math.max(1, Math.ceil((queue?.total ?? 0) / (queue?.pageSize ?? 20)));
  if (queue && page > last) redirect(queueHref(shell, last));
  return (
    <section className="stack">
      <PageHeader title="Conciliação" description={formatPeriod(month)} />
      <ContentPanel flush={!!queue}>
        {!queue ? (
          <CollectionReadError
            href={queueHref(shell, page)}
            message="Não foi possível consultar as obrigações para conferir."
          />
        ) : !queue.rows.length ? (
          <p role="status" className="collection-state">
            Nenhuma obrigação aberta para conferir nesta competência.
          </p>
        ) : (
          <ReconciliationQueue
            rows={queue.rows}
            shell={shell}
            pagination={{
              page,
              total: queue.total,
              pageSize: queue.pageSize,
              previousHref: page > 1 ? queueHref(shell, page - 1) : null,
              nextHref: page < last ? queueHref(shell, page + 1) : null,
            }}
          />
        )}
      </ContentPanel>
    </section>
  );
}
