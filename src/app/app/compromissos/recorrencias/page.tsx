import { redirect } from 'next/navigation';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { RecurrenceCollection } from './collections';
import { recurrenceRoute } from './recurrence-summary';

export default async function Recurrences({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const shell = shellQuery(search);
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const pageSize = 20;
  const href = (number: number) => `${recurrenceRoute}?${shell}&pagina=${number}`;
  const records = await client
    .from('recurrences_read')
    .select('id,description,kind,first_due_date,regular_cents,estimated_cents', { count: 'exact' })
    .eq('household_id', membership.household_id)
    .order('description')
    .order('id')
    .range((page - 1) * pageSize, page * pageSize - 1);
  const rows = records.data?.flatMap((row) =>
    row.id && row.description && row.kind && row.first_due_date
      ? [
          {
            ...row,
            id: row.id,
            description: row.description,
            kind: row.kind,
            first_due_date: row.first_due_date,
          },
        ]
      : [],
  );
  const last = Math.max(1, Math.ceil((records.count ?? 0) / pageSize));
  if (!records.error && records.count !== null && page > last) redirect(href(last));
  return (
    <section className="stack">
      <PageHeader
        title="Recorrências"
        actions={
          <>
            <Button
              asChild
              variant="outline"
              size="icon"
              aria-label="Voltar aos compromissos"
              title="Voltar aos compromissos"
            >
              <PrivateLink href={`/app/compromissos?${shell}`}>
                <Icon name="arrow-left" />
              </PrivateLink>
            </Button>
            <Button asChild variant="outline">
              <PrivateLink href={`/app/compromissos/calendario?${shell}`}>Calendário</PrivateLink>
            </Button>
            <Button asChild size="icon" aria-label="Nova recorrência" title="Nova recorrência">
              <PrivateLink href={`${recurrenceRoute}/nova?${shell}`}>
                <Icon name="plus" />
              </PrivateLink>
            </Button>
          </>
        }
      />
      <ContentPanel flush>
        {records.error || records.count === null || rows?.length !== records.data?.length ? (
          <CollectionState state="error" />
        ) : !rows?.length ? (
          <p className="collection-state" role="status">
            Nenhuma recorrência cadastrada.
          </p>
        ) : (
          <RecurrenceCollection
            rows={rows}
            query={`${shell}&pagina=${page}`}
            pagination={{
              page,
              pageSize,
              total: records.count,
              previousHref: page > 1 ? href(page - 1) : null,
              nextHref: page < last ? href(page + 1) : null,
            }}
          />
        )}
      </ContentPanel>
    </section>
  );
}
