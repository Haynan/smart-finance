import { notFound } from 'next/navigation';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { MoneyValue } from '@/components/financial-fields';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import {
  readActivePurchaseMatch,
  readCardPurchaseCandidates,
  readCardPurchaseOccurrence,
  readCardPurchasePlan,
} from '@/server/card-purchase-plans';
import { CardPurchaseMatchEditor } from '../../match-editor';
import {
  previewCardPurchaseMatch,
  previewReleaseCardPurchaseMatch,
  releaseCardPurchaseMatch,
  saveCardPurchaseMatch,
} from '../../actions';
import { planPage, planPagination } from '../../pagination';

export default async function MatchCardPurchase({
  params,
  searchParams,
}: {
  params: Promise<{ planId: string; occurrenceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { planId, occurrenceId } = await params;
  const { number, shell } = planPage(await searchParams);
  const family = membership.household_id;
  const [plan, part, catalog, active] = await Promise.all([
    readCardPurchasePlan(client, family, planId),
    readCardPurchaseOccurrence(client, family, planId, occurrenceId),
    readManualCatalog(client, family),
    readActivePurchaseMatch(client, family, occurrenceId),
  ]);
  if (!plan || !part) notFound();
  const candidates = await readCardPurchaseCandidates(client, family, {
    accountId: plan.account_id,
    occurrenceId,
    page: number,
  });
  const path = `/app/contas/parcelamentos/${planId}`;
  const pagination = candidates
    ? planPagination(`${path}/${occurrenceId}`, shell, number, candidates.total)
    : null;
  return (
    <section className="stack">
      <PageHeader
        title={`Conferir parcela ${part.sequence} de ${plan.installment_count}`}
        actions={
          <Link
            className="action-link icon-action"
            href={`${path}?${shell}`}
            aria-label="Voltar ao parcelamento"
            title="Voltar ao parcelamento"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      <ContentPanel title={plan.description}>
        <dl className="summary-grid">
          <div>
            <dt>Competência</dt>
            <dd>{formatPeriod(part.period.slice(0, 7))}</dd>
          </div>
          <div>
            <dt>Vencimento</dt>
            <dd>{formatCivil(part.due_date)}</dd>
          </div>
          <div>
            <dt>Parcela</dt>
            <dd>
              <MoneyValue cents={part.total_cents} />
            </dd>
          </div>
        </dl>
      </ContentPanel>
      {!catalog || !active || !candidates ? (
        <CollectionState state="error" />
      ) : (
        <CardPurchaseMatchEditor
          key={occurrenceId}
          planId={planId}
          occurrenceId={occurrenceId}
          candidates={candidates.rows}
          activeMatch={active.match}
          names={[catalog.members[0].name, catalog.members[1].name]}
          query={shell}
          previewAction={previewCardPurchaseMatch}
          saveAction={saveCardPurchaseMatch}
          releasePreviewAction={previewReleaseCardPurchaseMatch}
          releaseAction={releaseCardPurchaseMatch}
        />
      )}
      {pagination && (pagination.previousHref || pagination.nextHref) && (
        <nav className="collection-toolbar" aria-label="Paginação de compras candidatas">
          {pagination.previousHref && (
            <Link
              className="action-link icon-action"
              href={pagination.previousHref}
              aria-label="Compras anteriores"
              title="Compras anteriores"
            >
              <Icon name="arrow-left" />
            </Link>
          )}
          <span>
            Página {number} de {Math.ceil(pagination.total / 50)}
          </span>
          {pagination.nextHref && (
            <Link
              className="action-link icon-action"
              href={pagination.nextHref}
              aria-label="Próximas compras"
              title="Próximas compras"
            >
              <Icon name="arrow-right" />
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
