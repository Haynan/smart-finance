import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readCardPurchasePlans } from '@/server/card-purchase-plans';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { PrivateLink as Link } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { PlanList } from './plan-lists';
import { planPage, planPagination } from './pagination';

export default async function CardPurchasePlans({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { number, shell } = planPage(await searchParams);
  const family = membership.household_id;
  const [plans, catalog] = await Promise.all([
    readCardPurchasePlans(client, family, number),
    readManualCatalog(client, family),
  ]);
  return (
    <section className="stack">
      <PageHeader
        title="Compras parceladas"
        actions={
          <>
            <Link
              className="action-link icon-action"
              href={`/app/contas?${shell}`}
              aria-label="Voltar às contas"
              title="Voltar às contas"
            >
              <Icon name="arrow-left" />
            </Link>
            <Button
              asChild
              size="icon"
              aria-label="Nova compra parcelada"
              title="Nova compra parcelada"
            >
              <Link href={`/app/contas/parcelamentos/nova?${shell}`}>
                <Icon name="plus" />
              </Link>
            </Button>
          </>
        }
      />
      <ContentPanel flush>
        {!plans || !catalog ? (
          <CollectionState state="error" />
        ) : (
          <PlanList
            rows={plans.rows.map((p) => ({
              ...p,
              cardName: catalog.accounts.find((a) => a.id === p.account_id)?.name ?? 'Cartão',
            }))}
            query={shell}
            pagination={planPagination('/app/contas/parcelamentos', shell, number, plans.total)}
          />
        )}
      </ContentPanel>
    </section>
  );
}
