import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { createThirdPartyCard, previewThirdPartyCard } from '../actions';
import { thirdPartyCardRoute } from '../card-summary';
import { ThirdPartyCardEditor } from './card-editor';

export default async function NewThirdPartyCardPurchase({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const shell = shellQuery(await searchParams);
  const suffix = shell ? '?' + shell : '';
  const [creditors, catalog] = await Promise.all([
    client
      .from('third_parties_read')
      .select('id,name', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .order('name')
      .order('id'),
    readManualCatalog(client, membership.household_id),
  ]);
  const categories = catalog?.categories.filter(
    ({ archived, kind }) => !archived && kind === 'CONSUMPTION',
  );
  return (
    <section className="stack">
      <PageHeader
        title="Nova compra no cartão de terceiro"
        actions={
          <Button
            asChild
            size="icon"
            variant="outline"
            aria-label="Voltar aos cartões de terceiros"
            title="Voltar aos cartões de terceiros"
          >
            <PrivateLink href={thirdPartyCardRoute + suffix}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {creditors.error ||
      !creditors.data ||
      creditors.count !== creditors.data.length ||
      !catalog ||
      !categories ? (
        <CollectionState state="error" />
      ) : !categories.length ? (
        <ContentPanel>
          <p role="status">Cadastre uma categoria de consumo para registrar a compra.</p>
          <PrivateLink className="action-link" href={`/app/contas${suffix}`}>
            Ver contas e categorias
          </PrivateLink>
        </ContentPanel>
      ) : (
        <ThirdPartyCardEditor
          creditors={creditors.data}
          members={catalog.members}
          categories={categories}
          shell={shell}
          civilToday={new Intl.DateTimeFormat('sv-SE', {
            dateStyle: 'short',
            timeZone: TIME_ZONE,
          }).format(new Date())}
          createAction={createThirdPartyCard}
          previewAction={previewThirdPartyCard}
        />
      )}
    </section>
  );
}
