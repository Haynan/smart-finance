import { z } from 'zod';
import { notFound } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readCardBillPaymentInputs } from '@/server/card-bill-payments';
import { readCardBillAdjustments } from '@/server/card-bill-adjustments';
import {
  readCardBill,
  readCardBillItems,
  readCardBillCandidates,
  readCardBillSource,
} from '@/server/card-bills';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { formatCivil } from '@/domain/dates/civil';
import { PrivateLink as Link } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { CardBillEditor } from '../bill-editor';
import { billPage, billQuery } from '../bill-navigation';
import {
  previewCardBillPayment,
  recordCardBillPayment,
  previewCardBillAdjustment,
  recordCardBillAdjustment,
} from '../actions';
import { CardBillPaymentEditor } from './card-bill-payment-editor';
import { CardBillAdjustmentEditor } from './card-bill-adjustment-editor';
import { PaymentCollection } from '../../../acerto/payment-collection';

const adjustmentLabel = { REFUND: 'Estorno', FEE: 'Encargo', CARRY: 'Saldo anterior' };
const reviewLabel = {
  SOURCE_CHANGED: 'Origem alterada. Revise a evidência.',
  CREDIT_PENDING: 'Crédito no cartão pendente de conciliação.',
  TARGET_CHANGED: 'Saldo de origem alterado. Confira o vínculo.',
};
export default async function CardBillDetail({
  params,
  searchParams,
}: {
  params: Promise<{ billId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    { billId } = await params;
  if (!z.uuid().safeParse(billId).success) notFound();
  const search = await searchParams,
    query = billQuery(search),
    itemPage = billPage(search.itensPagina),
    candidatePage = billPage(search.comprasPagina);
  const [bill, catalog] = await Promise.all([
    readCardBill(client, membership.household_id, billId),
    readManualCatalog(client, membership.household_id),
  ]);
  if (!bill) notFound();
  query.set('conta', bill.accountId);
  const [items, candidates, source, payments, adjustments] = await Promise.all([
    readCardBillItems(client, membership.household_id, { billId, page: itemPage }),
    readCardBillCandidates(client, membership.household_id, {
      accountId: bill.accountId,
      page: candidatePage,
    }),
    bill.importedBillId
      ? readCardBillSource(client, membership.household_id, bill.importedBillId)
      : null,
    readCardBillPaymentInputs(client, membership.household_id, bill),
    readCardBillAdjustments(client, membership.household_id, bill),
  ]);
  const account = catalog?.accounts.find(
    (a) => a.id === bill.accountId && a.type === 'CREDIT_CARD',
  );
  return (
    <section className="stack">
      <PageHeader
        title="Detalhe da fatura"
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/contas/faturas?${query}`}
            aria-label="Voltar às faturas"
            title="Voltar às faturas"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      {!catalog || !account || !items || !candidates || (bill.importedBillId && !source) ? (
        <CollectionState state="error" />
      ) : (
        <CardBillEditor
          key={billId}
          bill={bill}
          source={source}
          account={account}
          catalog={catalog}
          items={items}
          candidates={candidates}
          itemPage={itemPage}
          candidatePage={candidatePage}
          query={query.toString()}
        />
      )}
      {!payments || !catalog ? (
        <ContentPanel title="Quitação da fatura">
          <CollectionState state="error" />
        </ContentPanel>
      ) : (
        <>
          <ContentPanel title="Quitação da fatura">
            <dl className="summary-grid">
              <div>
                <dt>Pago</dt>
                <dd>
                  <MoneyValue cents={payments.state.paid_cents} />
                </dd>
              </div>
              <div>
                <dt>Em aberto</dt>
                <dd>
                  <MoneyValue cents={payments.state.open_cents} />
                </dd>
              </div>
              {payments.state.reserved_cents !== '0' && (
                <div>
                  <dt>Reservado em relatos provisórios</dt>
                  <dd>
                    <MoneyValue cents={payments.state.reserved_cents} />
                  </dd>
                </div>
              )}
              {payments.state.pending_cents !== '0' && (
                <div>
                  <dt>Pendente de acerto</dt>
                  <dd>
                    <MoneyValue cents={payments.state.pending_cents} />
                  </dd>
                </div>
              )}
            </dl>
            {payments.history.length > 0 && (
              <PaymentCollection rows={payments.history} shell={query.toString()} />
            )}
            {payments.origins.length === 0 && payments.pendingPayments.length === 0 && (
              <p>Vincule um lançamento de saída como pagamento de fatura em Lançamentos.</p>
            )}
          </ContentPanel>
          <CardBillPaymentEditor
            key={billId}
            bill={{
              id: bill.id,
              version: bill.version,
              openCents: payments.state.open_cents,
              proportionalAvailable:
                payments.state.open_cents !== null &&
                payments.targets.every((target) => target.openCents !== null),
            }}
            origins={payments.origins}
            targets={payments.targets}
            pendingPayments={payments.pendingPayments}
            names={[catalog.members[0].name, catalog.members[1].name]}
            query={query.toString()}
            previewAction={previewCardBillPayment}
            saveAction={recordCardBillPayment}
          />
        </>
      )}
      {adjustments && catalog ? (
        <>
          <details className="disclosure">
            <summary>Estornos, encargos e saldo anterior</summary>
            <CardBillAdjustmentEditor
              key={billId}
              bill={{ id: bill.id, version: bill.version }}
              refundSources={adjustments.refundSources}
              originals={adjustments.originals}
              adjustmentItems={adjustments.adjustmentItems}
              feeItems={adjustments.feeItems}
              priorBills={adjustments.priorBills}
              carrySources={adjustments.carrySources}
              categories={catalog.categories.filter(
                (category) => category.kind === 'CONSUMPTION' && !category.archived,
              )}
              names={[catalog.members[0].name, catalog.members[1].name]}
              query={query.toString()}
              previewAction={previewCardBillAdjustment}
              saveAction={recordCardBillAdjustment}
            />
          </details>
          {adjustments.events.length > 0 && (
            <ContentPanel title="Ajustes registrados">
              <ul className="purchase-list">
                {adjustments.events.map((event) => (
                  <li id={`ajuste-${event.id}`} key={event.id} className="stack">
                    <h3>
                      {adjustmentLabel[event.kind]} · {formatCivil(event.posting_date)}
                    </h3>
                    <MoneyValue cents={event.cents} />
                    {event.review_reason && <p role="status">{reviewLabel[event.review_reason]}</p>}
                    {event.pending_cents !== '0' && (
                      <p>
                        Crédito em revisão <MoneyValue cents={event.pending_cents} />
                      </p>
                    )}
                    {event.snapshot.kind === 'REFUND' &&
                      event.snapshot.effect.originals.map((original) => (
                        <Link
                          key={original.itemId}
                          className="action-link"
                          href={`/app/compromissos/${original.obligationId}?${query}`}
                        >
                          Ver compra original
                        </Link>
                      ))}
                    {event.snapshot.kind === 'CARRY' && (
                      <Link
                        className="action-link"
                        href={`/app/contas/faturas/${event.snapshot.priorBillId}?${query}`}
                      >
                        Ver fatura de origem
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </ContentPanel>
          )}
        </>
      ) : (
        <ContentPanel title="Ajustes da fatura">
          <CollectionState state="error" />
        </ContentPanel>
      )}
    </section>
  );
}
