import { notFound } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { bankReconciliationReversalSchema } from '@/domain/bank-reconciliation-reversal';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { BankReconciliationReversal } from './bank-reconciliation-reversal';

export default async function BankReconciliationReversalPage({
  params,
  searchParams,
}: {
  params: Promise<{ paymentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { paymentId } = await params;
  if (!z.uuid().safeParse(paymentId).success) notFound();
  const shell = shellQuery(await searchParams);
  const suffix = shell ? `?${shell}` : '';
  const paymentHref = `/app/acerto/pagamentos/${paymentId}${suffix}`;
  const [read, people, payment] = await Promise.all([
    client.rpc('read_bank_reconciliation_reversal', { p_payment_id: paymentId }),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true),
    client
      .from('payments_read')
      .select('transaction_id')
      .eq('household_id', membership.household_id)
      .eq('id', paymentId)
      .maybeSingle(),
  ]);
  const result = parseResult(read.error ? null : read.data, bankReconciliationReversalSchema);
  if (!result.ok && result.code === 'FORBIDDEN') notFound();
  const source = result.ok && result.data.paymentId === paymentId ? result.data : null;
  const names = source?.members.map(
    (id) => people.data?.find((member) => member.id === id)?.profiles.display_name,
  );
  const nameA = names?.[0];
  const nameB = names?.[1];
  const movementHref = payment.data?.transaction_id
    ? `/app/lancamentos/${payment.data.transaction_id}${suffix}`
    : null;
  return (
    <section className="stack">
      <PageHeader
        title="Reversão de conciliação"
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar ao pagamento"
            title="Voltar ao pagamento"
          >
            <PrivateLink href={paymentHref} prefetch={false}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {source && nameA && nameB && !people.error ? (
        <BankReconciliationReversal
          source={source}
          names={[nameA, nameB]}
          paymentHref={paymentHref}
          movementHref={movementHref}
        />
      ) : (
        <CollectionState state="error" />
      )}
    </section>
  );
}
