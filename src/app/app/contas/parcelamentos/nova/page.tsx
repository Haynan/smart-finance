import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { shellQuery } from '@/domain/navigation';
import { CardPurchasePlanEditor } from '../plan-editor';
import { createCardPurchasePlan, previewCardPurchasePlan } from '../actions';

export default async function NewCardPurchasePlan({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const query = shellQuery(await searchParams);
  const catalog = await readManualCatalog(client, membership.household_id);
  return (
    <section className="stack">
      <PageHeader
        title="Nova compra parcelada"
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/contas/parcelamentos?${query}`}
            aria-label="Voltar às compras parceladas"
            title="Voltar às compras parceladas"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      {!catalog ? (
        <CollectionState state="error" />
      ) : !catalog.accounts.some((a) => a.type === 'CREDIT_CARD') ||
        !catalog.categories.some((c) => c.kind === 'CONSUMPTION' && !c.archived) ? (
        <ContentPanel>
          <p>Cadastre um cartão e uma categoria de consumo para criar o parcelamento.</p>
          <Link className="action-link" href={`/app/contas?${query}`}>
            Ver contas e categorias
          </Link>
        </ContentPanel>
      ) : (
        <CardPurchasePlanEditor
          catalog={catalog}
          query={query}
          previewAction={previewCardPurchasePlan}
          createAction={createCardPurchasePlan}
        />
      )}
    </section>
  );
}
