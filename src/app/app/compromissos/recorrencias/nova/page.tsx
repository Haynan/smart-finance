import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { recurrenceRoute } from '../recurrence-summary';
import { RecurrenceWizard } from './wizard';

export default async function NewRecurrence({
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
  const raw = typeof search.periodo === 'string' ? search.periodo : '';
  const period = incomePeriod.safeParse(`${raw}-01`).success ? raw : today;
  const shell = shellQuery({ ...search, periodo: period });
  const catalog = await readManualCatalog(client, membership.household_id);
  const categories = catalog?.categories.filter(
    ({ archived, kind }) => !archived && kind !== 'INCOME',
  );
  return (
    <section className="stack">
      <PageHeader
        title="Nova recorrência"
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar às recorrências"
            title="Voltar às recorrências"
          >
            <PrivateLink href={`${recurrenceRoute}?${shell}`}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {!catalog || !categories ? (
        <CollectionState state="error" />
      ) : !categories.length ? (
        <ContentPanel>
          <p role="status">Cadastre uma categoria de despesa para criar uma recorrência.</p>
          <PrivateLink className="action-link" href={`/app/contas?${shell}`}>
            Ver contas e categorias
          </PrivateLink>
        </ContentPanel>
      ) : (
        <RecurrenceWizard
          catalog={{
            categories,
            accounts: catalog.accounts.filter(
              ({ ownerId }) => !ownerId || catalog.members.some(({ id }) => id === ownerId),
            ),
            members: catalog.members,
          }}
          period={period}
          shell={shell}
        />
      )}
    </section>
  );
}
