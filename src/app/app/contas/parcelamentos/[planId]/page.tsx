import { notFound } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readCardPurchasePlan, readCardPurchaseOccurrences } from '@/server/card-purchase-plans';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { formatCivil } from '@/domain/dates/civil';
import { installmentDates, TIME_ZONE } from '@/domain/dates/calendar';
import { OccurrenceList } from '../plan-lists';
import { planPage, planPagination } from '../pagination';

export default async function CardPurchasePlanDetail({
  params,
  searchParams,
}: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { planId } = await params;
  const { number, shell } = planPage(await searchParams);
  const family = membership.household_id;
  const plan = await readCardPurchasePlan(client, family, planId);
  if (!plan) notFound();
  const [parts, catalog] = await Promise.all([
    readCardPurchaseOccurrences(client, family, planId, number),
    readManualCatalog(client, family),
  ]);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE }).format(new Date());
  const upcoming = installmentDates(plan.first_due_date, plan.installment_count).filter(
    (date) => date >= today,
  ).length;
  return (
    <section className="stack">
      <PageHeader
        title={plan.description}
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/contas/parcelamentos?${shell}`}
            aria-label="Voltar às compras parceladas"
            title="Voltar às compras parceladas"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      <ContentPanel
        title={catalog?.accounts.find((a) => a.id === plan.account_id)?.name ?? 'Cartão'}
      >
        <dl className="summary-grid">
          <div>
            <dt>Total contratado · informativo</dt>
            <dd>
              <MoneyValue cents={plan.total_cents} />
            </dd>
          </div>
          <div>
            <dt>Data da compra</dt>
            <dd>{formatCivil(plan.contract_date)}</dd>
          </div>
          <div>
            <dt>Último vencimento previsto</dt>
            <dd>{formatCivil(plan.last_due_date)}</dd>
          </div>
          <div>
            <dt>Parcelas com vencimento a partir de hoje</dt>
            <dd>
              {upcoming} de {plan.installment_count}
            </dd>
          </div>
        </dl>
      </ContentPanel>
      <ContentPanel title="Parcelas" flush>
        {!parts ? (
          <CollectionState state="error" />
        ) : (
          <OccurrenceList
            planId={planId}
            rows={parts.rows}
            query={shell}
            pagination={planPagination(
              `/app/contas/parcelamentos/${planId}`,
              shell,
              number,
              parts.total,
            )}
          />
        )}
      </ContentPanel>
    </section>
  );
}
