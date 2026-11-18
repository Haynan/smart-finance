import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import {
  financialEvidencePage,
  FinancialEvidenceSection,
} from '@/components/financial-evidence/financial-evidence-section';
import { PrivateLink as Link } from '@/components/private-link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readCardBillPaymentDetail } from '@/server/card-bill-payments';
import { readProvisionalPaymentCredit } from '@/server/payment-projection';
import {
  buildPaymentBreakdown,
  paymentStatusSchema,
  type PaymentBreakdown,
} from '@/domain/money/payments';
import { shellQuery } from '@/domain/navigation';
import { PaymentSummary } from '@/components/payment-summary';
import { CollectionState } from '@/components/collection-state';
import { ReversalEditor } from '../../reversal-editor';
import { readTransactionIdentity } from '@/server/transaction-duplicates';
import { DuplicateIdentityNotice } from '../../../lancamentos/duplicate-summary';

export default async function PaymentDetail({
  params,
  searchParams,
}: {
  params: Promise<{ paymentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { paymentId } = await params;
  if (!z.uuid().safeParse(paymentId).success) notFound();
  const record = await client
    .from('payments_read')
    .select('*')
    .eq('household_id', membership.household_id)
    .eq('id', paymentId)
    .maybeSingle();
  if (record.error)
    return (
      <section className="section-group stack">
        <PageHeader title="Detalhe do pagamento" />
        <CollectionState state="error" />
      </section>
    );
  if (!record.data) notFound();
  const payment = record.data;
  const status = paymentStatusSchema.safeParse(payment.status);
  const generation = payment.status === 'REVERSED' ? payment.version - 1 : payment.version;
  const cardPayment = payment.card_bill_id !== null;
  const [
    catalog,
    source,
    contributions,
    allocations,
    identityDetail,
    card,
    funding,
    latestReversal,
    projection,
  ] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    cardPayment
      ? null
      : client
          .from('review_transactions_history_read')
          .select('account_id')
          .eq('household_id', membership.household_id)
          .eq('id', payment.transaction_id)
          .maybeSingle(),
    cardPayment
      ? null
      : client
          .from('payment_contributions_read')
          .select('member_id,cents,pending_cents')
          .eq('household_id', membership.household_id)
          .eq('payment_id', paymentId)
          .eq('payment_version', generation),
    cardPayment
      ? null
      : client
          .from('payment_allocations_read')
          .select('obligation_id,cents,financed_a,financed_b,basis,projected_cents')
          .eq('household_id', membership.household_id)
          .eq('payment_id', paymentId)
          .eq('payment_version', generation)
          .order('obligation_id'),
    readTransactionIdentity(client, membership.household_id, payment.transaction_id),
    cardPayment && status.success && payment.amount !== null
      ? readCardBillPaymentDetail(client, membership.household_id, {
          ...payment,
          amount: payment.amount,
          status: status.data,
        })
      : null,
    cardPayment
      ? null
      : client
          .from('payment_funding_read')
          .select('basis')
          .eq('household_id', membership.household_id)
          .eq('payment_id', paymentId)
          .eq('payment_version', generation)
          .maybeSingle(),
    payment.bank_reversal_version !== null
      ? client
          .from('audit_events')
          .select('id')
          .eq('household_id', membership.household_id)
          .eq('entity_id', paymentId)
          .in('action', ['reconciliation.reverse', 'reconciliation.cash_reverse'])
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(1)
          .maybeSingle()
      : null,
    !cardPayment && payment.status === 'PROVISIONAL'
      ? readProvisionalPaymentCredit(client, membership.household_id, paymentId, generation)
      : null,
  ]);
  const reconciliation =
    allocations?.data?.some(({ basis }) => basis === 'BANK_RECONCILIATION') ?? false;
  const accountType = catalog?.accounts.find((a) => a.id === source?.data?.account_id)?.type;
  const cashReconciliation = reconciliation && accountType === 'CASH';
  const historyAction = cardPayment
    ? 'card_bill_payment.record'
    : cashReconciliation
      ? 'reconciliation.cash_record'
      : reconciliation
        ? 'reconciliation.record'
        : 'payment.record';
  const reversalAction = cashReconciliation
    ? 'reconciliation.cash_reverse'
    : 'reconciliation.reverse';
  const labels = allocations?.data?.length
    ? await client
        .from('obligations_history_read')
        .select('id,description,cancelled,commitment_kind')
        .eq('household_id', membership.household_id)
        .in(
          'id',
          allocations.data.map((a) => a.obligation_id),
        )
    : null;
  const explainableObligations =
    labels?.data?.flatMap(({ id, commitment_kind }) =>
      id && (commitment_kind === 'ONE_OFF' || commitment_kind === 'RECURRENCE') ? [id] : [],
    ) ?? [];
  let breakdown: PaymentBreakdown | null = card?.breakdown ?? null;
  if (!cardPayment)
    try {
      if (
        !catalog ||
        !source ||
        !contributions ||
        !allocations ||
        (payment.status === 'PROVISIONAL' && !projection) ||
        source.error ||
        contributions.error ||
        allocations.error ||
        funding?.error ||
        labels?.error
      )
        throw new Error('PAYMENT_UNAVAILABLE');
      breakdown = buildPaymentBreakdown({
        amount: payment.amount,
        date: payment.posting_date,
        paidOn: payment.bank_paid_on ?? payment.paid_on,
        accountType,
        funding: projection ? (projection.funding ?? undefined) : funding?.data?.basis,
        reconciliation,
        members: [payment.member_a, payment.member_b],
        contributions: [payment.member_a, payment.member_b].map(
          (id) => contributions.data?.find((c) => c.member_id === id)?.cents,
        ),
        pendingContributions:
          projection?.pending_contributions ??
          (reconciliation
            ? [payment.member_a, payment.member_b].map(
                (id) => contributions.data?.find((c) => c.member_id === id)?.pending_cents,
              )
            : undefined),
        allocations: allocations.data?.flatMap((a) => {
          const cents = projection ? a.projected_cents : a.cents;
          return cents === '0'
            ? []
            : [
                {
                  obligationId: a.obligation_id,
                  description: labels?.data?.find((o) => o.id === a.obligation_id)?.description,
                  cents,
                  financed: [a.financed_a, a.financed_b],
                },
              ];
        }),
      });
    } catch {
      breakdown = null;
    }
  const search = await searchParams;
  const shell = shellQuery(search);
  const reversalHistory = `/app/configuracoes?tipo=${reversalAction}&${shell}`;
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina) ? search.pagina : '1';
  const names = [payment.member_a, payment.member_b].map(
    (id) => catalog?.members.find((m) => m.id === id)?.name ?? 'Integrante não disponível',
  ) as [string, string];
  return (
    <section className="section-group stack">
      <PageHeader
        title="Detalhe do pagamento"
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/acerto?${shell}&pagina=${page}`}
            aria-label="Ver acerto do casal"
            title="Ver acerto do casal"
          >
            <Icon name="eye" />
          </Link>
        }
      />
      {identityDetail && (
        <DuplicateIdentityNotice identity={identityDetail.identity} query={shell} />
      )}
      {!breakdown || !status.success ? (
        <CollectionState state="error" />
      ) : (
        <>
          <PaymentSummary
            value={breakdown}
            status={status.data}
            names={names}
            cardPending={card?.pendingContributions}
            bankDifference={
              reconciliation && !cashReconciliation && status.data === 'CONFIRMED'
                ? { paymentId, query: shell, obligationIds: explainableObligations }
                : undefined
            }
          />
          {card && (
            <>
              <Link
                className="action-link"
                href={`/app/contas/faturas/${card.snapshot.billId}?${shell}`}
              >
                Ver fatura
              </Link>
              {card.events.length > 1 && (
                <details className="disclosure">
                  <summary>Histórico de aplicações</summary>
                  <ul className="purchase-list">
                    {card.events.map((event) => (
                      <li key={event.payment_version}>
                        <span>
                          {event.kind === 'REVERSE' ? 'Reversão' : 'Aplicação'} · Versão{' '}
                          {event.payment_version}
                        </span>{' '}
                        <Link
                          className="action-link"
                          href={`/app/contas/faturas/${event.card_bill_id}?${shell}`}
                        >
                          Ver fatura desta aplicação
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
          {labels?.data?.some((obligation) => obligation.cancelled) && (
            <p role="status">
              Este pagamento revertido conserva a memória de uma compra que ficou inativa após
              desfazer a classificação. Os valores históricos não representam novo consumo ou
              pagamento ativo.
            </p>
          )}
          {reconciliation && status.data === 'CONFIRMED' && (
            <Link className="action-link" href={`/app/conciliacao/reversoes/${paymentId}?${shell}`}>
              <Icon name="undo" />
              Revisar conciliação
            </Link>
          )}
          {!reconciliation &&
            identityDetail &&
            identityDetail.identity.transactionId === identityDetail.identity.canonicalId &&
            status.data !== 'REVERSED' && (
              <ReversalEditor
                key={`${paymentId}:${payment.version}`}
                id={paymentId}
                version={payment.version}
                transactionId={payment.transaction_id}
                value={breakdown}
                names={names}
                shell={shell}
                provisional={status.data === 'PROVISIONAL'}
              />
            )}
        </>
      )}
      <FinancialEvidenceSection
        client={client}
        target={{ kind: 'PAYMENT', id: paymentId }}
        pathname={'/app/acerto/pagamentos/' + paymentId}
        query={`${shell}&pagina=${page}`}
        page={financialEvidencePage(search.comprovantesPagina)}
      />
      <Link
        className="action-link icon-action"
        href={`/app/lancamentos/${payment.transaction_id}?${shell}`}
        aria-label="Ver movimento de caixa"
        title="Ver movimento de caixa"
      >
        <Icon name="eye" />
      </Link>
      {payment.bank_reversal_version !== null && (
        <Link
          className="action-link"
          href={
            latestReversal?.data
              ? `/app/configuracoes/historico/${latestReversal.data.id}?${shell}&voltar=${encodeURIComponent(reversalHistory)}`
              : reversalHistory
          }
        >
          Ver reversão de conciliação
        </Link>
      )}
      <Link className="action-link" href={`/app/configuracoes?tipo=${historyAction}&${shell}`}>
        Histórico de pagamentos
      </Link>
    </section>
  );
}
