import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink as Link } from '@/components/private-link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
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
  const [catalog, source, contributions, allocations, identityDetail] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    client
      .from('review_transactions_history_read')
      .select('account_id')
      .eq('household_id', membership.household_id)
      .eq('id', payment.transaction_id)
      .maybeSingle(),
    client
      .from('payment_contributions_read')
      .select('member_id,cents')
      .eq('household_id', membership.household_id)
      .eq('payment_id', paymentId)
      .eq('payment_version', generation),
    client
      .from('payment_allocations_read')
      .select('obligation_id,cents,financed_a,financed_b')
      .eq('household_id', membership.household_id)
      .eq('payment_id', paymentId)
      .eq('payment_version', generation)
      .order('obligation_id'),
    readTransactionIdentity(client, membership.household_id, payment.transaction_id),
  ]);
  const labels = allocations.data?.length
    ? await client
        .from('obligations_history_read')
        .select('id,description,cancelled')
        .eq('household_id', membership.household_id)
        .in(
          'id',
          allocations.data.map((a) => a.obligation_id),
        )
    : null;
  let breakdown: PaymentBreakdown | null = null;
  try {
    if (!catalog || source.error || contributions.error || allocations.error || labels?.error)
      throw new Error('PAYMENT_UNAVAILABLE');
    breakdown = buildPaymentBreakdown({
      amount: payment.amount,
      date: payment.posting_date,
      paidOn: payment.paid_on,
      accountType: catalog.accounts.find((a) => a.id === source.data?.account_id)?.type,
      members: [payment.member_a, payment.member_b],
      contributions: [payment.member_a, payment.member_b].map(
        (id) => contributions.data?.find((c) => c.member_id === id)?.cents,
      ),
      allocations: allocations.data?.map((a) => ({
        obligationId: a.obligation_id,
        description: labels?.data?.find((o) => o.id === a.obligation_id)?.description,
        cents: a.cents,
        financed: [a.financed_a, a.financed_b],
      })),
    });
  } catch {
    breakdown = null;
  }
  const search = await searchParams;
  const shell = shellQuery(search);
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
          <PaymentSummary value={breakdown} status={status.data} names={names} />
          {labels?.data?.some((obligation) => obligation.cancelled) && (
            <p role="status">
              Este pagamento revertido conserva a memória de uma compra que ficou inativa após
              desfazer a classificação. Os valores históricos não representam novo consumo ou
              pagamento ativo.
            </p>
          )}
          {identityDetail &&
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
      <Link
        className="action-link icon-action"
        href={`/app/lancamentos/${payment.transaction_id}?${shell}`}
        aria-label="Ver movimento de caixa"
        title="Ver movimento de caixa"
      >
        <Icon name="eye" />
      </Link>
      <Link className="action-link" href={`/app/configuracoes?tipo=payment.record&${shell}`}>
        Histórico de pagamentos
      </Link>
    </section>
  );
}
