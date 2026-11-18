import { PurchaseCollection } from './purchase-collection';
import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { incomePeriod } from '@/domain/money/income';
import { formatPeriod } from '@/domain/dates/civil';
import { CollectionState } from '@/components/collection-state';
import { shellQuery } from '@/domain/navigation';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';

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
  const href = (number: number) => {
    const query = new URLSearchParams(filters);
    query.set('pagina', String(number));
    return `/app/compromissos?${query}`;
  };
  const records = await client
    .from('obligations_read')
    .select('id,description,due_date,total', { count: 'exact' })
    .eq('household_id', membership.household_id)
    .eq('period', period.data)
    .neq('commitment_kind', 'THIRD_PARTY_ACQUISITION')
    .order('due_date')
    .order('id')
    .range((page - 1) * 20, page * 20 - 1);
  const last = Math.max(1, Math.ceil((records.count ?? 0) / 20));
  if (!records.error && records.count !== null && page > last) redirect(href(last));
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
