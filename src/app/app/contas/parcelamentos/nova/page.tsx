import { privatePage } from '@/server/auth/access';
import { readTransactionIdentity } from '@/server/transaction-duplicates';
import { readManualCatalog } from '@/server/manual-catalog';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { shellQuery } from '@/domain/navigation';
import { z } from 'zod';
import { CardPurchasePlanEditor } from '../plan-editor';
import { createCardPurchasePlan, previewCardPurchasePlan } from '../actions';

export default async function NewCardPurchasePlan({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const query = shellQuery(search);
  const origin = z.uuid().safeParse(search.origem);
  const [catalog, identity] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    origin.success ? readTransactionIdentity(client, membership.household_id, origin.data) : null,
  ]);
  const movement = identity?.transaction;
  const adoption =
    movement &&
    identity?.identity.canonicalId === movement.id &&
    movement.accountType === 'CREDIT_CARD' &&
    movement.direction === 'OUT' &&
    movement.reviewState === 'CONFIRMED' &&
    !movement.importUndoneAt &&
    (movement.economicType === 'EXPENSE' || movement.economicType === 'FEE') &&
    movement.cents &&
    movement.cents !== '0' &&
    movement.obligationId &&
    movement.obligationVersion
      ? {
          transactionId: movement.id,
          transactionVersion: movement.version,
          obligationId: movement.obligationId,
          obligationVersion: movement.obligationVersion,
          accountId: movement.accountId,
          description: movement.description,
          cents: movement.cents,
          period: movement.period,
        }
      : undefined;
  const planned = adoption
    ? await client
        .from('card_purchase_occurrences_read')
        .select('commitment_id')
        .eq('household_id', membership.household_id)
        .eq('effective_obligation_id', adoption.obligationId)
        .maybeSingle()
    : null;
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
      {!catalog || planned?.error ? (
        <CollectionState state="error" />
      ) : planned?.data?.commitment_id ? (
        <ContentPanel>
          <p>A compra já faz parte de um parcelamento.</p>
          <Link
            className="action-link"
            href={`/app/contas/parcelamentos/${planned.data.commitment_id}?${query}`}
          >
            Ver parcelamento
          </Link>
        </ContentPanel>
      ) : search.origem !== undefined && !adoption ? (
        <ContentPanel>
          <p>Esta compra não está disponível para adoção.</p>
        </ContentPanel>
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
          key={adoption?.transactionId ?? 'new'}
          catalog={catalog}
          query={query}
          adoption={adoption}
          previewAction={previewCardPurchasePlan}
          createAction={createCardPurchasePlan}
        />
      )}
    </section>
  );
}
