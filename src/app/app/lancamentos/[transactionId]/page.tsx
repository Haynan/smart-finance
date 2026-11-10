import { PrivateLink as Link } from '@/components/private-link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { manualTransaction } from '@/server/manual-transaction';
import { ManualSummary } from '@/components/manual-summary';
import { PurchaseSummary } from '@/components/purchase-summary';
import { CollectionState } from '@/components/collection-state';
import { shellQuery } from '@/domain/navigation';
import { approvalSchema } from '@/domain/money/responsibility';
import { paymentPayloadSchema, paymentStatusSchema } from '@/domain/money/payments';
import { PaymentEditor } from '../../acerto/payment-editor';

export default async function ManualDetail({
  params,
  searchParams,
}: {
  params: Promise<{ transactionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { transactionId } = await params;
  if (!z.uuid().safeParse(transactionId).success) notFound();
  const [row, links, catalog, payment] = await Promise.all([
    client
      .from('transactions_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', transactionId)
      .eq('source', 'MANUAL')
      .maybeSingle(),
    client
      .from('transaction_obligation_links_read')
      .select('obligation_id,cents')
      .eq('household_id', membership.household_id)
      .eq('transaction_id', transactionId),
    readManualCatalog(client, membership.household_id),
    client
      .from('payments_read')
      .select('id,status,version,posting_date')
      .eq('household_id', membership.household_id)
      .eq('transaction_id', transactionId)
      .maybeSingle(),
  ]);
  if (!row.error && !row.data) notFound();
  const link = links.data?.[0];
  const record = row.data ? manualTransaction(row.data, link?.obligation_id ?? null) : null;
  const obligation = link?.obligation_id
    ? await client
        .from('obligations_read')
        .select('snapshot')
        .eq('household_id', membership.household_id)
        .eq('id', link.obligation_id)
        .maybeSingle()
    : null;
  const approval = approvalSchema.safeParse(obligation?.data?.snapshot);
  const search = await searchParams;
  const shell = shellQuery(search);
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina) ? search.pagina : '1';
  const status = payment.data ? paymentStatusSchema.safeParse(payment.data.status) : null;
  const contributions = payment.data
    ? await client
        .from('payment_contributions_read')
        .select('member_id,cents')
        .eq('household_id', membership.household_id)
        .eq('payment_id', payment.data.id)
        .eq(
          'payment_version',
          payment.data.status === 'REVERSED' ? payment.data.version - 1 : payment.data.version,
        )
    : null;
  const account = catalog?.accounts.find((a) => a.id === row.data?.account_id);
  const initial = paymentPayloadSchema.shape.contributions.safeParse(
    payment.data
      ? catalog?.members.map((m) => contributions?.data?.find((c) => c.member_id === m.id)?.cents)
      : catalog?.members.map((m) => (m.id === record?.data?.payerId ? record.data.cents : '0')),
  );
  return (
    <section>
      <h2>Detalhe do movimento</h2>
      {!catalog ||
      row.error ||
      links.error ||
      !record?.success ||
      (link && (obligation?.error || !approval.success)) ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ManualSummary entry={record.data} catalog={catalog} status={record.data.status} />
          {approval.success && (
            <>
              <h3>Responsabilidade financeira da compra vinculada</h3>
              <PurchaseSummary
                approval={approval.data}
                names={
                  approval.data.members.map(
                    (id) =>
                      catalog.members.find((m) => m.id === id)?.name ?? 'Integrante não disponível',
                  ) as [string, string]
                }
              />
            </>
          )}
          {payment.error ||
          (payment.data && (!status?.success || contributions?.error || !initial.success)) ? (
            <CollectionState state="error" />
          ) : (
            <>
              {payment.data && status?.success && (
                <section>
                  <h3>
                    {status.data === 'REVERSED'
                      ? 'Pagamento revertido'
                      : status.data === 'CONFIRMED'
                        ? 'Pagamento confirmado'
                        : 'Pagamento provisório'}
                  </h3>
                  <Link
                    className="action-link"
                    href={`/app/acerto/pagamentos/${payment.data.id}?${shell}`}
                  >
                    Ver pagamento
                  </Link>
                </section>
              )}
              {account &&
                account.type !== 'CREDIT_CARD' &&
                record.data.direction === 'OUT' &&
                ['EXPENSE', 'FEE'].includes(record.data.economicType) &&
                link &&
                initial.success &&
                status?.data !== 'CONFIRMED' && (
                  <PaymentEditor
                    key={`${transactionId}:${payment.data?.version ?? 0}`}
                    transactionId={transactionId}
                    amount={record.data.cents}
                    date={payment.data?.posting_date ?? record.data.date}
                    accountType={account.type}
                    initial={initial.data}
                    names={[catalog.members[0].name, catalog.members[1].name]}
                    shell={shell}
                  />
                )}
            </>
          )}
        </>
      )}
      <Link className="action-link" href={`/app/lancamentos?${shell}&pagina=${page}`}>
        Voltar aos lançamentos
      </Link>
      <Link className="action-link" href={`/app/configuracoes?tipo=transaction.manual&${shell}`}>
        Histórico de lançamentos
      </Link>
    </section>
  );
}
