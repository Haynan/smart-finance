import { PurchaseCollection } from './purchase-collection';
import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { incomePeriod } from '@/domain/money/income';
import { MoneyValue } from '@/components/financial-fields';
import { purchaseFundingPendingSchema } from '@/domain/purchase-funding';
import { parseResult } from '@/server/commands/result';
import { formatPeriod } from '@/domain/dates/civil';
import { CollectionState } from '@/components/collection-state';
import { shellQuery } from '@/domain/navigation';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { fundingBlockedLabels } from './[obligationId]/purchase-funding-summary';
import { LoanPagination, readLoanPage } from './terceiros/loan-pagination';

export default async function Purchases({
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
  const raw = typeof search.periodo === 'string' ? search.periodo : today;
  const period = incomePeriod.safeParse(`${raw}-01`);
  if (!period.success)
    return (
      <section>
        <PageHeader title="Compromissos" />
        <p role="alert">Competência inválida. Use o campo Período no formato MM/aaaa.</p>
      </section>
    );
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const filters = new URLSearchParams(shellQuery({ ...search, periodo: raw }));
  const originsPage = readLoanPage(search.origensPagina);
  const href = (number: number) => {
    const query = new URLSearchParams(filters);
    query.set('pagina', String(number));
    if (originsPage > 1) query.set('origensPagina', String(originsPage));
    return `/app/compromissos?${query}`;
  };
  const originHref = (number: number) => {
    const query = new URLSearchParams(filters);
    if (page > 1) query.set('pagina', String(page));
    if (number > 1) query.set('origensPagina', String(number));
    return `/app/compromissos?${query}`;
  };
  const [records, pendingResponse] = await Promise.all([
    client
      .from('obligations_read')
      .select('id,description,due_date,total', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('period', period.data)
      .neq('commitment_kind', 'THIRD_PARTY_ACQUISITION')
      .order('due_date')
      .order('id')
      .range((page - 1) * 20, page * 20 - 1),
    client.rpc('list_purchase_funding_pending', { p_period: period.data, p_page: originsPage }),
  ]);
  const pending = parseResult(
    pendingResponse.error ? null : pendingResponse.data,
    purchaseFundingPendingSchema,
  );
  const originsLast = pending.ok
    ? Math.max(1, Math.ceil(pending.data.total / pending.data.pageSize))
    : 1;
  const last = Math.max(1, Math.ceil((records.count ?? 0) / 20));
  if (!records.error && records.count !== null && page > last) redirect(href(last));
  if (pending.ok && originsPage > originsLast) redirect(originHref(originsLast));
  return (
    <section className="stack">
      <PageHeader
        title="Compromissos"
        description={formatPeriod(raw)}
        actions={
          <>
            <Button asChild variant="outline">
              <Link href={`/app/compromissos/recorrencias?${filters}`}>Recorrências</Link>
            </Button>
            <Button asChild variant="outline">
              <Link
                href={`/app/compromissos/terceiros?${filters}`}
                aria-label="Empréstimos e cartões de terceiros"
              >
                Terceiros
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={`/app/compromissos/calendario?${filters}`}>Calendário</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={`/app/compromissos/orcamento?${filters}`}>Orçamento</Link>
            </Button>
            <Button asChild size="icon" aria-label="Nova compra" title="Nova compra">
              <Link href={`/app/compromissos/nova?${filters}`}>
                <Icon name="plus" />
              </Link>
            </Button>
          </>
        }
      />
      {pending.ok && pending.data.page === originsPage && pending.data.rows.length > 0 && (
        <ContentPanel title="Origens pendentes de revisão">
          <div className="stack">
            <ul className="stack" aria-label="Compras com origem pendente">
              {pending.data.rows.map((row) => (
                <li className="stack min-w-0 border-b pb-2 last:border-0" key={row.id}>
                  <Link
                    className="action-link wrap-anywhere"
                    href={`/app/compromissos/${row.id}?${filters}&pagina=${page}`}
                  >
                    {row.description}
                  </Link>
                  <MoneyValue cents={row.totalCents} />
                  {row.blockedReason && <p>{fundingBlockedLabels[row.blockedReason]}</p>}
                </li>
              ))}
            </ul>
            <LoanPagination
              label="Páginas de origens pendentes"
              page={originsPage}
              last={originsLast}
              href={originHref}
            />
          </div>
        </ContentPanel>
      )}
      {!pending.ok && (
        <ContentPanel title="Origens pendentes de revisão">
          <CollectionState state="error" />
        </ContentPanel>
      )}
      <ContentPanel title="Compromissos registrados" flush>
        {records.error || records.count === null ? (
          <CollectionState state="error" />
        ) : !records.data?.length ? (
          <CollectionState state="empty" />
        ) : (
          <>
            <PurchaseCollection
              rows={records.data}
              query={`${filters}&pagina=${page}`}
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
      </ContentPanel>
    </section>
  );
}
